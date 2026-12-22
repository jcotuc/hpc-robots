/**
 * Robot de garantías manuales (NDC) → CSHP.
 * Toma de garantias_manuales (Supabase kkzo) las NDC con sync_status = 'pending',
 * crea la llamada en CSHP (Logística, Cliente SAP, HPCS016, Garantía Herr Manual)
 * y la pasa a "TLS - NC Autorizada". Se corre A MANO (no tiene tarea programada).
 *
 * Flujo en CSHP = grabación manual de Joshua (5-dic-2026): menú → Nueva → Centro → Cliente SAP → cliente →
 * SKU → cantidad → tipología 102 → comentario → Llamada Logística (al final) → Aceptar → Cambiar Status 110
 * con Observaciones "Solicitud #N".
 *
 * Uso:   correr.cmd                       (producción, todas las NDC pendientes)
 *        correr.cmd 16845,13456           (producción, SOLO esas solicitudes)
 *        npm.cmd run qa                   (QA, navegador visible)
 *        node --env-file=.env sync-garantias.mjs --prod --solo 16845,13456 [--visible] [--solo-listar]
 *
 * Protecciones (dic-2026, tras números de llamada repetidos/ajenos en la app):
 *   1. Candado .sync.lock: nunca dos corridas a la vez en la misma PC.
 *   2. --solo / SOLO_GARANTIAS: solo esas solicitudes; aborta si llega otra.
 *   3. Antes de guardar, el Número es nuevo (distinto al de antes de guardar),
 *      la pantalla muestra el MISMO cliente y SKU del ticket, y ningún otro
 *      ticket de la app tiene ese número. Si algo no cuadra → needs_review, nunca se guarda.
 *   4. CSHP llena el campo Número aunque NO guarde la llamada (dic-2026: así salían números
 *      repetidos y ajenos). Por eso el número solo se guarda en la app DESPUÉS de que el cambio
 *      de status a 110 funcionó sobre la misma pantalla (como en la grabación). Si la ventana de
 *      status no aparece → needs_review, sin número, y SE DETIENE la corrida.
 *   5. Sesión nueva de CSHP por ticket y espera a que terminen los postbacks de ASP.NET.
 */
import { chromium } from 'playwright'
import { createClient } from '@supabase/supabase-js'
import { crearMonitor } from '../shared/monitor.mjs'
import { loginCSHP, abrirLlamadaCSHP } from '../shared/cshp-llamada.mjs'
import { mkdirSync, openSync, writeSync, closeSync, readFileSync, unlinkSync, statSync, writeFileSync, existsSync, utimesSync } from 'node:fs'

// ─── Configuración ───────────────────────────────────────────────────────────
const arg = (nombre) => { const i = process.argv.indexOf(nombre); return i > -1 ? process.argv[i + 1] : undefined }
const PROD = process.argv.includes('--prod') || (!process.argv.includes('--qa') && /^prod/i.test(process.env.AMBIENTE || ''))
const env = (...nombres) => nombres.map((n) => process.env[n]).find((v) => v && String(v).trim()) || ''
// Nombres estándar (CSHP_*, SUPABASE_*) con respaldo a los del .env.local de la app (SYNC_*, NEXT_PUBLIC_*)
const BASE = (PROD ? env('CSHP_PROD_URL', 'SYNC_PROD_URL') || 'https://taller.hpc.com.gt/CSHP'
                   : env('CSHP_QA_URL', 'SYNC_QA_URL') || 'https://tallerqa.hpc.com.gt/CSHP').replace(/\/(Login\.aspx)?$/i, '')
const USUARIO = (PROD && env('CSHP_PROD_USUARIO')) || env('CSHP_USUARIO', 'SYNC_USERNAME')
const PASSWORD = (PROD && env('CSHP_PROD_PASSWORD')) || env('CSHP_PASSWORD', 'SYNC_PASSWORD')
const SUPA_URL = env('SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL') || 'https://kkzovradqpptmsaakqlb.supabase.co'
const SUPA_KEY = env('SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_ANON_KEY')
const CENTRO = (process.env.CSHP_CENTRO || 'HPCS016').trim()          // único centro permitido (Z6)
const VISIBLE = process.argv.includes('--visible')   // por defecto en segundo plano, como los demás robots (SYNC_HEADLESS ya no se usa)
const SOLO_LISTAR = process.argv.includes('--solo-listar')
// Clientes usados para probar la app (sin movimiento real). CLIENTES_PRUEBA en .env para agregar más (separados por coma).
const CLIENTES_PRUEBA = ['HPC000978', ...String(process.env.CLIENTES_PRUEBA || '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean)]
const PROGRAMADO = process.argv.includes('--programado')   // lo corre la tarea "HPC Garantias" (oculto)
const MAX = Number(process.env.MAX_GARANTIAS) || Infinity   // sin límite: todas las pendientes (MAX_GARANTIAS solo si se quiere limitar)
const SOLO = String(arg('--solo') || process.env.SOLO_GARANTIAS || process.env.SYNC_ONLY || '')
  .split(/[,\s]+/).map((x) => x.trim()).filter(Boolean).map(Number)
const ES_PROD = !/tallerqa/i.test(BASE)

if (SOLO.some((n) => !Number.isInteger(n) || n <= 0)) { console.error(`❌ --solo inválido: "${SOLO.join(',')}"`); process.exit(1) }
if (!USUARIO || !PASSWORD || !SUPA_KEY) { console.error('❌ Faltan datos en .env (CSHP_USUARIO, CSHP_PASSWORD, SUPABASE_*_KEY). Corre setup.cmd'); process.exit(1) }

const supabase = createClient(SUPA_URL, SUPA_KEY, { auth: { persistSession: false } })
// Espejo de CSHP (ConsumosCS): confirma por SQL que la llamada existe con el mismo cliente y SKU.
// Opcional: sin CONSUMOSCS_KEY el robot sigue, y el dashboard la valida después.
const ESPEJO_KEY = env('CONSUMOSCS_KEY', 'CONSUMOSCS_SERVICE_KEY')
const espejo = ESPEJO_KEY ? createClient(env('CONSUMOSCS_URL') || 'https://buzvogvkfdrlhboyndzy.supabase.co', ESPEJO_KEY, { auth: { persistSession: false } }) : null
const ESPEJO_ESPERA_SEG = Number(process.env.ESPEJO_ESPERA_SEG || 60)
const mon = crearMonitor('garantias', { intervaloSeg: PROGRAMADO ? Number(process.env.INTERVALO_MIN || 10) * 60 : 1800, activo: ES_PROD })
mkdirSync('capturas', { recursive: true })
const ahora = () => new Date().toISOString()

// ─── Candado: una sola corrida a la vez ──────────────────────────────────────
const CANDADO = '.sync.lock'
function tomarCandado() {
  try {
    const fd = openSync(CANDADO, 'wx'); writeSync(fd, String(process.pid)); closeSync(fd); return true
  } catch {
    try {
      const edad = Date.now() - statSync(CANDADO).mtimeMs
      if (edad > 60 * 60_000) { unlinkSync(CANDADO); return tomarCandado() }   // >1 h = corrida muerta
      console.log(`🔒 Ya hay una corrida (PID ${readFileSync(CANDADO, 'utf8')}, hace ${Math.round(edad / 60_000)} min). Si no es así, borra garantias\\.sync.lock`)
    } catch {}
    return false
  }
}
const soltarCandado = () => { try { unlinkSync(CANDADO) } catch {} }

// ─── Parar a pedido: termina el ticket que está haciendo y se detiene (nunca deja uno a medias) ───
// Formas: Ctrl+C una vez (dos veces = forzar), o parar.cmd (crea garantias\.parar; sirve también con la tarea oculta).
const PARAR = '.parar'
let pidioParar = false
process.on('SIGINT', () => {
  if (pidioParar) { console.log('\n⛔ Ctrl+C otra vez: se fuerza la salida (el ticket actual puede quedar a medias)'); process.exit(130) }
  pidioParar = true
  console.log('\n⏸ Pausa pedida: termino el ticket actual y me detengo. (Ctrl+C otra vez = forzar)')
})
const debeParar = () => pidioParar || existsSync(PARAR)

// ─── Pausa: si una corrida se detuvo, la tarea programada NO vuelve a correr hasta que un humano revise ───
// (evita que un problema de CSHP mande un ticket a "Revisar" cada 10 minutos).
// Se quita corriendo correr.cmd a mano (alguien ya revisó) o borrando garantias\.pausa-garantias
const PAUSA = '.pausa-garantias'
function pausar(motivo) { try { writeFileSync(PAUSA, `${ahora()} ${motivo}\n`) } catch {} }
function revisarPausa() {
  if (!existsSync(PAUSA)) return true
  const motivo = readFileSync(PAUSA, 'utf8').trim()
  if (PROGRAMADO) {
    console.log(`⏸ Robot en pausa desde la última corrida detenida: ${motivo}`)
    console.log('   Revisa los tickets en "Revisar" del dashboard y luego corre correr.cmd a mano (eso quita la pausa).')
    return false
  }
  console.log(`▶ Se quita la pausa (corrida manual). Motivo que tenía: ${motivo}`)
  try { unlinkSync(PAUSA) } catch {}
  return true
}

// ─── Supabase ────────────────────────────────────────────────────────────────
async function actualizar(id, campos) {
  if ('sync_error' in campos && campos.sync_error) campos.sync_error = String(campos.sync_error).split('\nCall log:')[0].slice(0, 500)
  let { error } = await supabase.from('garantias_manuales').update({ ...campos, last_sync_attempt_at: ahora() }).eq('id', id)
  if (error && /sync_error/i.test(error.message)) {   // la columna aún no existe (sql/02_sync_error.sql)
    const { sync_error, ...resto } = campos; campos = resto
    ;({ error } = await supabase.from('garantias_manuales').update({ ...campos, last_sync_attempt_at: ahora() }).eq('id', id))
  }
  if (error && campos.sync_status && campos.sync_status !== 'pending') {
    // por si la base aún no tiene ese valor en sync_status_enum (needs_review / cancelled)
    const r = await supabase.from('garantias_manuales').update({ ...campos, sync_status: 'duplicated', last_sync_attempt_at: ahora() }).eq('id', id)
    return r.error
  }
  return error
}

async function numeroYaUsado(numero, idPropio) {
  const { data, error } = await supabase.from('garantias_manuales')
    .select('correlativo').eq('external_id', numero).neq('id', idPropio).limit(3)
  if (error) throw new Error(`No se pudo verificar el número en Supabase: ${error.message}`)
  return data?.map((r) => r.correlativo) || []
}

/** Pide al espejo traer la llamada (cshp_refrescar, 1–3 s) y la compara con el ticket:
 *  mismo cliente, mismo SKU y status 110 (TLS - NC Autorizada).
 *  → { estado: 'ok' | 'distinta' | 'sin_nc' | 'sin_respuesta' | 'sin_espejo', detalle } */
async function confirmarEnEspejo(numero, t) {
  if (!espejo || !ES_PROD) return { estado: 'sin_espejo', detalle: 'espejo no configurado' }
  const { data: pedido } = await espejo.from('cshp_refrescar').insert({ llamada: numero }).select('id').maybeSingle()
    .then((r) => r, () => ({ data: null }))
  const hasta = Date.now() + ESPEJO_ESPERA_SEG * 1000
  let ultimo = null, atendido = false
  while (Date.now() < hasta) {
    if (pedido?.id && !atendido) {
      const { data: r } = await espejo.from('cshp_refrescar').select('atendido').eq('id', pedido.id).maybeSingle()
      atendido = !!r?.atendido
    }
    const { data } = await espejo.from('cshp_llamadas').select('num_documento, cod_cliente, sku, cod_status').eq('num_documento', numero).maybeSingle()
    if (data) {
      ultimo = data
      const cli = String(data.cod_cliente ?? '').toUpperCase(), sku = String(data.sku ?? '')
      if (cli !== String(t.codigo_cliente).toUpperCase() || sku !== String(t.sku_reportado))
        return { estado: 'distinta', detalle: `en CSHP ${numero} es de ${cli || '?'} / SKU ${sku || '?'}` }
      if (String(data.cod_status) === '110') return { estado: 'ok', detalle: 'cliente, SKU y status 110 correctos' }
      // El espejo ya releyó la llamada (pedido atendido) y sigue sin 110: CSHP no guardó el cambio
      if (atendido) return { estado: 'sin_nc', detalle: `CSHP la tiene en status ${data.cod_status}, no en 110` }
    }
    await new Promise((r) => setTimeout(r, 3000))
  }
  if (ultimo) return { estado: 'sin_nc', detalle: `después de ${ESPEJO_ESPERA_SEG} s el espejo la muestra en status ${ultimo.cod_status}, no en 110` }
  return { estado: 'sin_respuesta', detalle: `el espejo no la trajo en ${ESPEJO_ESPERA_SEG} s` }
}

// ─── CSHP ────────────────────────────────────────────────────────────────────
// Espera a que terminen los postbacks (UpdatePanel de ASP.NET), igual que shared/cshp-llamada.mjs
// Cronómetro por paso (se imprime junto al ⏱ de cada solicitud) para saber dónde se va el tiempo
let _crono = []
const crono = { inicio() { _crono = [['inicio', Date.now()]] }, marca(n) { _crono.push([n, Date.now()]) },
  texto() { return _crono.slice(1).map(([n, t], i) => `${n} ${Math.round((t - _crono[i][1]) / 100) / 10}`).join(' · ') } }

async function esperar(page, ms = 200) {
  await page.waitForLoadState('domcontentloaded').catch(() => {})
  await page.waitForLoadState('networkidle', { timeout: 500 }).catch(() => {})
  await page.waitForFunction(() => {
    const prm = window.Sys?.WebForms?.PageRequestManager?.getInstance?.()
    return !prm || !prm.get_isInAsyncPostBack()
  }, null, { timeout: 20_000 }).catch(() => {})
  await page.waitForTimeout(ms)
}

async function clic(page, selector) {
  try { await page.locator(selector).click({ timeout: 2_000 }) }
  catch { await page.evaluate((sel) => document.querySelector(sel)?.click(), selector) }
}
// Renglones del log de la llamada (mismo selector que Digitadores)
const filasLog = (page) => page.locator('tr').filter({ hasNot: page.locator('tr') }).filter({ hasText: 'Cambio Status' })
const vecesEnLog = (page, statusTexto) => filasLog(page).filter({ hasText: statusTexto }).count().catch(() => -1)

// Lee al instante (sin esperar a que el campo exista). Antes usaba locator.evaluate, que espera hasta 30 s
// si el elemento no está: el aviso LblError solo existe cuando hay mensaje → 2 × 30 s perdidos por solicitud.
const leer = (page, sel) => page.evaluate((s) => {
  const e = document.querySelector(s)
  if (!e) return ''
  return String((('value' in e && e.tagName !== 'SPAN') ? e.value : e.textContent) ?? '').trim()
}, sel).catch(() => '')

// Entrar a Llamadas de Servicio por el MENÚ, como un usuario (grabación de Joshua, 5-dic-2026).
// Si el menú no aparece, entra por la dirección directa.
async function irALlamadas(page) {
  if (await page.locator('#FrmLLamadasServ_CmdNueva').isVisible().catch(() => false)) return   // ya estamos ahí
  const menu = page.getByRole('link', { name: /Operaciones Taller/ }).first()
  const llamadas = page.getByRole('link', { name: /Llamadas de Servicio/ }).first()
  if (await menu.isVisible().catch(() => false)) {
    await menu.click(); await esperar(page)
    if (await llamadas.isVisible().catch(() => false)) { await llamadas.click(); await esperar(page); return }
  }
  await page.goto(`${BASE}/LLamadasServ.aspx`, { waitUntil: 'domcontentloaded' })
  await esperar(page)
}

/** Llena y guarda la llamada en el MISMO ORDEN que la grabación manual (5-dic-2026):
 *  Nueva → Centro → Cliente SAP → cliente → SKU → cantidad → tipología 102 → comentario → Llamada Logística (al final) → Aceptar.
 *  Devuelve { numero } o lanza Error con .despuesDeAceptar = true si falló tras guardar. */
async function crearLlamada(page, t) {
  crono.marca('previa')
  await irALlamadas(page)
  await page.locator('#FrmLLamadasServ_CmdNueva').click()
  await esperar(page)
  await page.waitForSelector('#FrmLLamadasServ_TxtCliente', { state: 'visible', timeout: 15_000 })

  // Número antes de guardar: en una llamada nueva debe estar vacío.
  // Si quedó el de la llamada anterior (atajo sin pasar por el menú), se entra por el menú y se repite Nueva.
  let numeroAntes = await leer(page, '#FrmLLamadasServ_TxtCodigo')
  if (numeroAntes) {
    await page.goto(`${BASE}/LLamadasServ.aspx`, { waitUntil: 'domcontentloaded' }); await esperar(page)
    await page.locator('#FrmLLamadasServ_CmdNueva').click(); await esperar(page)
    await page.waitForSelector('#FrmLLamadasServ_TxtCliente', { state: 'visible', timeout: 15_000 })
    numeroAntes = await leer(page, '#FrmLLamadasServ_TxtCodigo')
  }
  if (numeroAntes) throw new Error(`El formulario nuevo ya trae el Número "${numeroAntes}" — no se guarda nada`)
  crono.marca('nueva')

  // 1. Centro primero
  await page.locator('#FrmLLamadasServ_CmbCentro').selectOption(CENTRO); await esperar(page)

  // 2. Cliente SAP
  await page.getByRole('radio', { name: 'Cliente SAP' }).check(); await esperar(page)

  // 3. Cliente (al salir del campo CSHP busca al cliente)
  const cliente = page.locator('#FrmLLamadasServ_TxtCliente')
  await cliente.click(); await cliente.fill(String(t.codigo_cliente)); await cliente.press('Tab')
  await esperar(page, 400)

  // 4. SKU (al salir del campo CSHP valida el artículo; aquí sale el aviso "Permiso válido")
  const sku = page.locator('#FrmLLamadasServ_TxtSKU')
  await sku.click(); await sku.fill(String(t.sku_reportado)); await sku.press('Tab')
  await esperar(page, 400)

  // 5. Cantidad: el campo a veces conserva su "1" y queda "11" → verificar y reintentar
  const cant = String(t.cantidad_sku), txt = page.locator('#FrmLLamadasServ_TxtCantidad')
  let quedo = ''
  for (let i = 1; i <= 3; i++) {
    await txt.click(); await txt.press('Control+A'); await txt.press('Delete'); await txt.fill(cant)
    quedo = await txt.inputValue()
    if (quedo === cant) break
  }
  if (quedo !== cant) throw new Error(`Cantidad incorrecta: esperado ${cant}, quedó ${quedo}`)

  // 6. Tipología 102 = Garantía Herr Manual
  crono.marca('cliente+sku+cant')
  await page.locator('#FrmLLamadasServ_CmbTipologia').selectOption('102'); await esperar(page)

  // 7. Comentario (estado en que ingresa la máquina)
  const com = page.locator('#FrmLLamadasServ_TxtComentario')
  await com.fill([t.descripcion_problema, t.descripcion_sku].filter(Boolean).join('\n'))
  await com.press('Tab').catch(() => {})   // salir del cuadro: si no, el postback del texto "se come" el Aceptar
  await esperar(page, 500)

  // 8. Llamada Logística AL FINAL (si va primero, su recarga deja el formulario sin guardar)
  await page.getByRole('radio', { name: 'Llamada Logística' }).check(); await esperar(page, 400)

  // Revisión final antes de Aceptar: lo que quedó en el formulario es lo del ticket
  const centro = await page.locator('#FrmLLamadasServ_CmbCentro').inputValue()
  if (centro !== CENTRO) throw new Error(`Centro incorrecto antes de Aceptar: esperado ${CENTRO}, quedó ${centro}`)
  const cliForm = (await leer(page, '#FrmLLamadasServ_TxtCliente')).toUpperCase()
  if (!cliForm) throw Object.assign(new Error(`CSHP no reconoce el cliente ${t.codigo_cliente} (borró el campo)`), { datos: true })
  if (cliForm !== String(t.codigo_cliente).toUpperCase()) throw new Error(`Cliente en el formulario ${cliForm}, ticket ${t.codigo_cliente}`)
  const skuForm = await leer(page, '#FrmLLamadasServ_TxtSKU')
  if (!skuForm) throw Object.assign(new Error(`CSHP no reconoce el SKU ${t.sku_reportado} (borró el campo)`), { datos: true })
  if (skuForm !== String(t.sku_reportado)) throw new Error(`SKU en el formulario ${skuForm}, ticket ${t.sku_reportado}`)
  const cantForm = await page.locator('#FrmLLamadasServ_TxtCantidad').inputValue()
  if (cantForm !== cant) throw new Error(`Cantidad en el formulario ${cantForm}, ticket ${cant}`)

  crono.marca('resto')
  // ── Guardar ── (desde aquí la llamada pudo haberse creado: no reintentar sin confirmar en el espejo)
  await esperar(page, 500)
  const aceptoEn = Date.now()
  await page.locator('#FrmLLamadasServ_CmdAceptar').click()   // igual que la grabación
  await esperar(page, 700)

  const falla = (msg) => Object.assign(new Error(msg), { despuesDeAceptar: true })
  try {
    await page.waitForFunction(() => {
      const el = document.querySelector('#FrmLLamadasServ_TxtCodigo')
      return el && ((el.value ?? el.textContent) || '').trim().length > 0
    }, null, { timeout: 15_000 })
  } catch {
    const err = await leer(page, '#FrmLLamadasServ_LblError')
    if (/duplicat|ya existe|already/i.test(err)) throw Object.assign(new Error(`CSHP: ${err}`), { duplicado: true })
    throw falla(`No apareció el Número después de guardar${err ? ` — ${err}` : ''}`)
  }
  const numero = await leer(page, '#FrmLLamadasServ_TxtCodigo')
  const fallaN = (msg) => Object.assign(falla(msg), { numero })
  const avisoPantalla = await leer(page, '#FrmLLamadasServ_LblError')
  if (avisoPantalla) console.log(`   ℹ️ Aviso de CSHP: ${avisoPantalla}`)   // p. ej. "Permiso válido" (no es error)
  if (/duplicat|ya existe|already/i.test(avisoPantalla)) throw Object.assign(new Error(`CSHP: ${avisoPantalla}`), { duplicado: true })
  if (!/^LL[A-Z]?\d+-\d+$/i.test(numero)) throw fallaN(`Número con formato raro: "${numero}"`)
  if (numero === numeroAntes) throw fallaN(`El Número no cambió al guardar (${numero})`)

  // ¿Quedó guardada? Si sí, CSHP muestra "Cambiar Status". Si no (el clic se perdió), el Número que se ve es
  // el último que creó cualquier usuario. Solo se vuelve a dar Aceptar UNA vez, y solo si el espejo confirma
  // que no existe ninguna llamada nueva de este cliente y SKU (así nunca se duplica).
  // (#17384, 9-dic: CSHP sí guardó pero tardó más de 10 s en mostrar el botón → se espera hasta 25 s)
  const guardada = await page.locator('#FrmLLamadasServ_CmdCambiarStatus').waitFor({ state: 'visible', timeout: 25_000 }).then(() => true, () => false)
  crono.marca('aceptar')
  if (guardada) return { numero }
  console.log(`   ⚠ CSHP no muestra Cambiar Status (en pantalla ${numero}). Confirmando en el espejo si se creó…`)
  const existe = await llamadaNuevaEnEspejo(t, aceptoEn)
  if (existe === null) throw Object.assign(fallaN(`CSHP no guardó la llamada y el espejo no pudo confirmar si existe`), { incierta: true, aceptoEn })
  if (existe) return { numero: existe, abrir: true }   // sí se creó: se abre y se completa el 110
  console.log('   ↻ El espejo confirma que no se creó: Aceptar otra vez (una sola vez)')
  await esperar(page, 500)
  await clic(page, '#FrmLLamadasServ_CmdAceptar')
  await esperar(page, 700)
  const ok2 = await page.locator('#FrmLLamadasServ_CmdCambiarStatus').waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false)
  const numero2 = await leer(page, '#FrmLLamadasServ_TxtCodigo')
  if (!ok2) throw Object.assign(falla(`CSHP tampoco guardó al segundo Aceptar${numero2 ? ` (en pantalla ${numero2})` : ''}`), { numero: numero2 || numero, incierta: true, aceptoEn })
  if (!/^LL[A-Z]?\d+-\d+$/i.test(numero2)) throw Object.assign(falla(`Número con formato raro: "${numero2}"`), { numero: numero2 })
  return { numero: numero2 }
}

/** Cliente y SKU contra SAP (ConsumosCS: clientedescuento y cotizador) ANTES de abrir CSHP.
 *  → texto del problema, o null si están bien / no se puede consultar (entonces decide CSHP) */
async function datosInvalidos(t) {
  if (!espejo) return null
  const cli = String(t.codigo_cliente ?? '').trim().toUpperCase(), sku = String(t.sku_reportado ?? '').trim()
  const [c, k] = await Promise.all([
    espejo.from('clientedescuento').select('cod_cliente').eq('cod_cliente', cli).limit(1),
    espejo.from('cotizador').select('sku').eq('sku', sku).limit(1),
  ])
  const malos = []
  if (!c.error && !c.data?.length) malos.push(`el cliente ${cli} no existe en SAP`)
  if (!k.error && !k.data?.length) malos.push(`el SKU ${sku} no existe en el catálogo`)
  return malos.length ? `Datos incorrectos: ${malos.join(' y ')}. Corregir en la solicitud (o marcarla como Info incompleta).` : null
}

/** Llamada ya creada para este ticket en una corrida anterior que se cortó (ver procesar). → número o null */
async function llamadaPreviaEnEspejo(t) {
  if (!espejo) return null
  const { data, error } = await espejo.from('cshp_llamadas').select('num_documento, fecha')
    .eq('cod_cliente', String(t.codigo_cliente).toUpperCase()).eq('sku', String(t.sku_reportado)).eq('cod_centro', CENTRO)
    .gte('fecha', new Date(new Date(t.created_at).getTime() - 60 * 60_000).toISOString()).order('fecha').limit(10)
  if (error || !data?.length) return null
  for (const d of data) {
    const usado = await numeroYaUsado(d.num_documento, t.id)
    if (!usado.length) return d.num_documento
  }
  return null
}

/** Status actual de una llamada en el espejo (pide refrescarla). → '110', otro código, o null si no se sabe */
async function statusEnEspejo(numero) {
  if (!espejo) return null
  await espejo.from('cshp_refrescar').insert({ llamada: numero }).then(() => {}, () => {})
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 3_000))
    const { data } = await espejo.from('cshp_llamadas').select('cod_status').eq('num_documento', numero).maybeSingle()
    if (String(data?.cod_status) === '110') return '110'
  }
  const { data } = await espejo.from('cshp_llamadas').select('cod_status').eq('num_documento', numero).maybeSingle()
  return data ? String(data.cod_status) : null
}

/** Confirma TODAS las llamadas creadas en la corrida con una sola espera:
 *  cliente + SKU + status 110 en el espejo. → Map(numero → { estado: ok|distinta|sin_nc|sin_respuesta, detalle }) */
async function confirmarLote(creadas) {
  const res = new Map()
  if (!espejo || !ES_PROD) return res
  const nums = creadas.map((c) => c.numero)
  await espejo.from('cshp_refrescar').insert(nums.map((llamada) => ({ llamada }))).then(() => {}, () => {})
  const hasta = Date.now() + Math.max(ESPEJO_ESPERA_SEG, 30 + nums.length * 3) * 1000
  while (Date.now() < hasta) {
    const { data } = await espejo.from('cshp_llamadas').select('num_documento, cod_cliente, sku, cod_status').in('num_documento', nums)
    for (const c of creadas) {
      const d = (data ?? []).find((x) => x.num_documento === c.numero)
      if (!d) continue
      const cli = String(d.cod_cliente ?? '').toUpperCase(), sku = String(d.sku ?? '')
      if (cli !== String(c.t.codigo_cliente).toUpperCase() || sku !== String(c.t.sku_reportado))
        res.set(c.numero, { estado: 'distinta', detalle: `en CSHP ${c.numero} es de ${cli || '?'} / SKU ${sku || '?'}` })
      else if (String(d.cod_status) === '110') res.set(c.numero, { estado: 'ok', detalle: 'cliente, SKU y 110' })
      else res.set(c.numero, { estado: 'sin_nc', detalle: `status ${d.cod_status}` })
    }
    if (creadas.every((c) => ['ok', 'distinta'].includes(res.get(c.numero)?.estado))) break
    await new Promise((r) => setTimeout(r, 4_000))
  }
  return res
}

/** ¿Existe en el espejo una llamada de este cliente y SKU en el centro, creada desde `desdeMs`?
 *  Espera a que el espejo se actualice después de ese momento. → número | '' (no existe) | null (no se puede saber) */
async function llamadaNuevaEnEspejo(t, desdeMs) {
  if (!espejo) return null
  const hasta = Date.now() + 60_000
  while (Date.now() < hasta) {
    const { data: est } = await espejo.from('cshp_sync_estado').select('ultima_sync').eq('id', 1).maybeSingle()
    if (est?.ultima_sync && new Date(est.ultima_sync).getTime() > desdeMs + 5_000) {
      const { data, error } = await espejo.from('cshp_llamadas').select('num_documento, fecha')
        .eq('cod_cliente', String(t.codigo_cliente).toUpperCase()).eq('sku', String(t.sku_reportado)).eq('cod_centro', CENTRO)
        .gte('fecha', new Date(desdeMs - 5 * 60_000).toISOString()).limit(5)
      if (error) return null
      return data?.[0]?.num_documento ?? ''
    }
    await new Promise((r) => setTimeout(r, 4_000))
  }
  return null   // el espejo no se actualizó a tiempo
}

/** Igual que la grabación: sobre la MISMA pantalla, justo después de Aceptar.
 *  Cambiar Status → 110 (TLS - NC Autorizada) → Observaciones "Solicitud #N" → Aceptar */
async function cambiarANC(page, t) {
  const fin110 = () => crono.marca('110')
  // Mismo método que Digitadores (probado en producción). Dos detalles que hacían fallar el 110:
  //  1) Después de escribir Observaciones hay que SALIR del cuadro (Tab) y esperar: CSHP hace un
  //     postback por el cambio de texto y ese postback "se come" el clic de Aceptar.
  //  2) No basta con dar clic: se confirma que la ventana cerró o que el log tiene un renglón nuevo.
  const btn = page.locator('#FrmLLamadasServ_CmdCambiarStatus')
  await btn.waitFor({ state: 'visible', timeout: 20_000 })
    .catch(() => { throw new Error('CSHP no muestra el botón Cambiar Status (la llamada no quedó guardada)') })
  await clic(page, '#FrmLLamadasServ_CmdCambiarStatus')
  await esperar(page)
  const combo = page.locator('#FrmLLamadasServ_CmbStatusN')
  await combo.waitFor({ state: 'visible', timeout: 15_000 })
    .catch(() => { throw new Error('No abrió la ventana Cambio de Status') })
  const ops = await combo.locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value, t: (o.textContent || '').trim() })))
  const op = ops.find((o) => o.v === '110')
  if (!op) throw new Error(`No aparece el status 110 en Nuevo Status. Opciones: ${ops.map((o) => `${o.v}=${o.t}`).join(' | ')}`)
  const antes = await vecesEnLog(page, op.t)
  await combo.selectOption('110')
  await esperar(page)

  const obs = page.locator('#FrmLLamadasServ_TxtObservaciones')
  const texto = `Solicitud #${t.correlativo}`
  await obs.click()
  await obs.fill(texto)
  await obs.press('Tab').catch(() => {})       // salir del cuadro ANTES de Aceptar
  await esperar(page, 500)
  if ((await obs.inputValue().catch(() => texto)) !== texto) { await obs.fill(texto); await obs.press('Tab').catch(() => {}); await esperar(page, 500) }

  // Aceptar; solo se presiona otra vez si el log confirma que NO se registró (nunca duplica)
  for (let intento = 1; intento <= 2; intento++) {
    await clic(page, '#FrmLLamadasServ_CmdAceptarCambio')
    await esperar(page)
    // Listo en cuanto el log tenga el renglón nuevo o la ventana se cierre (máx. 20 s)
    let cerro = false, despues = antes
    for (const limite = Date.now() + 20_000; Date.now() < limite;) {
      cerro = !(await combo.isVisible().catch(() => false))
      despues = await vecesEnLog(page, op.t)
      if ((antes >= 0 && despues > antes) || cerro) break
      await page.waitForTimeout(500)
    }
    if (cerro && !(antes >= 0 && despues > antes)) { await esperar(page); despues = await vecesEnLog(page, op.t) }
    const err = await leer(page, '#FrmLLamadasServ_LblError')
    if (err && /error|no se|inv[aá]lid|no permit|requer|obligat|debe/i.test(err)) throw new Error(`CSHP al cambiar status: ${err}`)
    const registrado = antes >= 0 && despues > antes
    if (registrado || (cerro && antes < 0)) {
      if (!cerro) { await page.locator('[id*="CancelarCambio"], [id*="CmdCancelarC"]').first().click({ timeout: 3_000 }).catch(() => {}); await esperar(page) }
      fin110()
      return
    }
    if (cerro) throw new Error(`la ventana de status cerró pero el log no muestra "${op.t}" nuevo`)
    if (antes < 0) break   // no se puede leer el log: no se arriesga a duplicar
    console.log(`   ↻ CSHP no registró el 110 (intento ${intento}); ${intento < 2 ? 'Aceptar otra vez' : 'se detiene'}`)
  }
  throw new Error('CSHP no registró el cambio a 110 y la ventana sigue abierta')
}

// ─── Principal ───────────────────────────────────────────────────────────────
async function main() {
  console.log(`\n🚀 Garantías NDC → CSHP · ${PROD ? 'PRODUCCIÓN' : 'QA'} · ${BASE} · centro ${CENTRO}`)
  if (SOLO.length) console.log(`🎯 Solo solicitudes: ${SOLO.join(', ')}`)
  mon.trabajando(null, 'Buscando NDC pendientes')

  // Reserva atómica: marca last_sync_attempt_at en la misma instrucción que selecciona (salta las reservadas <10 min)
  const corte = new Date(Date.now() - 10 * 60_000).toISOString()
  let q = supabase.from('garantias_manuales')
    .update({ last_sync_attempt_at: ahora() })
    .eq('sync_status', 'pending').eq('record_status', 'NDC').eq('deleted', false)
    .or(`last_sync_attempt_at.is.null,last_sync_attempt_at.lt.${corte}`)
  if (SOLO.length) q = q.in('correlativo', SOLO)
  if (SOLO_LISTAR) q = supabase.from('garantias_manuales').select('*')
    .eq('sync_status', 'pending').eq('record_status', 'NDC').eq('deleted', false)
  if (SOLO_LISTAR && SOLO.length) q = q.in('correlativo', SOLO)

  const { data, error } = await (SOLO_LISTAR ? q : q.select('*')).order('created_at', { ascending: true })
  if (error) throw new Error(`Supabase: ${error.message}`)
  // Tickets de prueba (es_prueba, solo para que los asesores vean la app): nunca se tocan en CSHP
  const pruebas = (data || []).filter((t) => t.es_prueba)
  if (pruebas.length && !SOLO_LISTAR) await supabase.from('garantias_manuales').update({ last_sync_attempt_at: null }).in('id', pruebas.map((t) => t.id)).then(() => {}, () => {})
  const tickets = (data || []).filter((t) => !t.es_prueba).slice(0, MAX)
  if (!tickets.length) { console.log('✅ Sin NDC pendientes'); mon.fin('Sin NDC pendientes'); return }
  if (SOLO.length && tickets.some((t) => !SOLO.includes(t.correlativo))) throw new Error('Llegó una solicitud fuera de --solo. No se toca CSHP.')

  console.log(`📋 ${tickets.length} NDC pendiente(s): ${tickets.map((t) => `#${t.correlativo}`).join(', ')}`)
  if (SOLO_LISTAR) { tickets.forEach((t) => console.log(`   #${t.correlativo} ${t.codigo_cliente} SKU ${t.sku_reportado} x${t.cantidad_sku} · ${String(t.descripcion_problema).slice(0, 50)}`)); return }

  const tocados = new Set()
  // Si falla antes de procesar un ticket, se libera la reserva (si no, queda bloqueado 10 min)
  const liberar = async () => {
    const libres = tickets.filter((t) => !tocados.has(t.id)).map((t) => t.id)
    if (libres.length) await supabase.from('garantias_manuales').update({ last_sync_attempt_at: null })
      .in('id', libres).eq('sync_status', 'pending')
  }
  let browser
  try { browser = await chromium.launch({ headless: !VISIBLE, slowMo: VISIBLE ? 200 : 0 }) }
  catch (e) {
    await liberar()
    if (/Executable doesn't exist/i.test(e.message)) throw new Error('Falta el navegador de Playwright. Corre: npx.cmd playwright install chromium')
    throw e
  }
  let ok = 0, revisar = 0, detener = null, ctx = null, page = null, seguidos = 0, enSesion = 0
  const creadas = []          // { t, numero } con 110 registrado: se confirman todas juntas en el espejo al final
  const inciertas = []        // Aceptar sin confirmar: se revisan al final, cuando el espejo ya se actualizó

  // Una sola sesión de CSHP para toda la corrida (antes: login por ticket). Se renueva tras un error o cada 25.
  async function nuevaSesion() {
    await ctx?.close().catch(() => {})
    ctx = await browser.newContext()
    page = await ctx.newPage()
    // Ventanas de JavaScript (alert/confirm) de CSHP: se anotan; DIALOGOS_ACEPTAR=1 en .env las acepta.
    page.on('dialog', async (d) => {
      console.log(`   💬 Ventana de CSHP (${d.type()}): "${d.message()}" → ${process.env.DIALOGOS_ACEPTAR === '1' ? 'ACEPTADA' : 'cancelada'}`)
      await (process.env.DIALOGOS_ACEPTAR === '1' ? d.accept() : d.dismiss()).catch(() => {})
    })
    await loginCSHP(page, BASE, USUARIO, PASSWORD)
    enSesion = 0
  }

  // Pasa a 110 una llamada que ya existe. Si falla, la vuelve a abrir (sesión nueva) y reintenta una vez;
  // antes de reintentar pregunta al espejo si el 110 ya quedó (para no registrarlo dos veces).
  async function completarNC(t, numero, enPantalla) {
    for (let intento = 1; intento <= 2; intento++) {
      try {
        if (!enPantalla || intento > 1) await abrirLlamadaCSHP(page, BASE, numero)
        await cambiarANC(page, t)
        return
      } catch (e) {
        const st = await statusEnEspejo(numero)
        if (st === '110') { console.log(`   ✅ El espejo ya muestra ${numero} en 110`); return }
        if (intento === 2) throw e
        console.log(`   ↻ No quedó el 110 (${e.message}). Se abre ${numero} y se reintenta`)
        await nuevaSesion()
      }
    }
  }

  // Guarda en la app una llamada creada con el 110 registrado (se confirma en el espejo al final)
  async function guardarCreada(t, numero, tag) {
    // CSHP ya registró el 110 en el log de la llamada → Completa de una vez (el espejo la revisa al final y solo la regresa a Revisar si no cuadra)
    const e1 = await actualizar(t.id, { sync_status: 'status_updated', synced_at: ahora(), external_id: numero, sync_error: null })
    if (e1) throw Object.assign(new Error(`${numero} creada y en NC en CSHP, pero no se guardó en la app: ${e1.message}`), { critico: true, numero })
    creadas.push({ t, numero, tag })
    console.log(`✅ ${tag} → ${numero}`)
  }

  async function procesar(t, tag) {
    // Tickets de prueba visibles (cliente de prueba o "PRUEBA" en la descripción): nunca se crea llamada real
    if (CLIENTES_PRUEBA.includes(String(t.codigo_cliente ?? '').trim().toUpperCase()) || /\bprueba\b/i.test(t.descripcion_problema ?? ''))
      throw Object.assign(new Error('Ticket de PRUEBA: no se crea llamada en CSHP'), { datos: true })
    const malo = await datosInvalidos(t)
    if (malo) throw Object.assign(new Error(malo), { datos: true })
    // Antes de crear: ¿ya existe en CSHP una llamada de este ticket (corrida cortada a la mitad)?
    // Si el espejo tiene una del mismo cliente+SKU en HPCS016 desde que se subió el ticket y ninguna otra
    // solicitud la tiene, se completa esa en vez de crear otra (nunca se duplica).
    // Regresó a la cola desde el panel con su llamada: se usa esa (nunca se crea otra)
    const previa = t.external_id || await llamadaPreviaEnEspejo(t)
    if (previa) {
      console.log(`   ♻ Ya existe ${previa} en CSHP para este ticket → solo falta el 110`)
      await completarNC(t, previa, false)
      console.log(`   ✅ CSHP registró TLS - NC Autorizada (Solicitud #${t.correlativo})`)
      await guardarCreada(t, previa, tag)
      return 'ok'
    }
    let r
    try { r = await crearLlamada(page, t) }
    catch (e) {
      if (e.incierta) {
        // Se marca en Revisar YA (si la corrida se cae, nunca vuelve sola a la cola y no se duplica)
        await actualizar(t.id, { sync_status: 'needs_review', sync_error: `${new Date().toLocaleString('es-GT')} · Verificando en el espejo: ${e.message}`, ...(e.numero ? { external_id_anterior: e.numero } : {}) })
        inciertas.push({ t, tag, aceptoEn: e.aceptoEn, numeroPantalla: e.numero })
        console.log(`   ⏳ Se revisa al final contra el espejo: ${e.message}`)
        return 'incierta'
      }
      throw e
    }
    const numero = r.numero
    const usado = await numeroYaUsado(numero, t.id)
    if (usado.length) throw Object.assign(new Error(`${numero} ya lo tiene la solicitud #${usado.join(', #')}`), { despuesDeAceptar: true, numero })
    console.log(`   📝 Llamada ${numero}${r.abrir ? ' (confirmada en el espejo)' : ''}`)
    try { await completarNC(t, numero, !r.abrir) }
    catch (e) {
      // La llamada SÍ existe y es de este ticket: se guarda con su número y queda "falta NC" (Revisar en el dashboard)
      await actualizar(t.id, { sync_status: 'synced', synced_at: ahora(), external_id: numero, sync_error: `${numero} creada, pero no se pudo pasar a NC Autorizada (110): ${e.message}` })
      throw Object.assign(new Error(`${numero} creada, falta el 110: ${e.message}`), { yaGuardado: true, numero })
    }
    console.log(`   ✅ CSHP registró TLS - NC Autorizada (Solicitud #${t.correlativo})`)
    await guardarCreada(t, numero, tag)
    return 'ok'
  }

  try {
    try { await nuevaSesion() }
    catch (e) { tickets.forEach((t) => tocados.delete(t.id)); throw new Error(`No se pudo iniciar sesión en CSHP: ${e.message}`) }

    for (const t of tickets) {
      if (detener) break
      if (debeParar()) { console.log('\n⏸ Corrida pausada a pedido: las que faltan siguen en la cola, sin tocar.'); break }
      const tag = `#${t.correlativo} ${t.codigo_cliente} SKU ${t.sku_reportado}`
      // Corridas largas: mantener vivos el candado y la reserva de los que faltan (otra corrida no los toma)
      try { utimesSync(CANDADO, new Date(), new Date()) } catch {}
      const faltan = tickets.filter((x) => !tocados.has(x.id) && x.id !== t.id).map((x) => x.id)
      if (faltan.length) await supabase.from('garantias_manuales').update({ last_sync_attempt_at: ahora() })
        .in('id', faltan).eq('sync_status', 'pending').then(() => {}, () => {})
      // Confirmar que sigue pendiente justo antes de tocar CSHP
      const { data: sigue } = await supabase.from('garantias_manuales').update({ last_sync_attempt_at: ahora() })
        .eq('id', t.id).eq('sync_status', 'pending').eq('record_status', 'NDC').eq('deleted', false).select('id')
      tocados.add(t.id)
      if (!sigue?.length) { console.log(`\n⏭ ${tag}: ya no está pendiente (lo cambiaron en la app); se salta`); continue }
      console.log(`\n⏳ ${tag}`)
      mon.trabajando(null, `NDC ${tag}`)
      const t0 = Date.now(); crono.inicio()
      if (++enSesion > 25) await nuevaSesion().catch(() => {})

      try {
        const res = await procesar(t, tag)
        if (res === 'ok') { ok++; mon.ok(null, `garantia_ndc · ${tag} · NC autorizada`) }
        crono.marca('guardar')
        console.log(`   ⏱ ${Math.round((Date.now() - t0) / 1000)} s  (${crono.texto()})`)
        seguidos = 0
      } catch (e) {
        if (e.datos) {
          await actualizar(t.id, { sync_status: 'needs_review', sync_error: e.message })
          console.error(`📝 ${tag}: ${e.message} → Revisar (no se tocó CSHP)`)
          revisar++; mon.revisar(null, `garantia_ndc · ${tag} · ${e.message}`)
          if (e.message.startsWith('CSHP no reconoce')) await nuevaSesion().catch(() => {})   // el formulario quedó a medias
          continue
        }
        seguidos++
        await page?.screenshot({ path: `capturas/error-${t.correlativo}.png` }).catch(() => {})
        revisar++
        if (e.critico) {
          await actualizar(t.id, { sync_status: 'needs_review', external_id_anterior: e.numero, sync_error: e.message })
          console.error(`⚠️ ${tag}: ${e.message}`)
          detener = `${tag}: ${e.message}`
        } else if (e.yaGuardado) {
          console.error(`🟧 ${tag}: ${e.message} → queda en Revisar con su llamada`)
        } else if (e.duplicado) {
          await actualizar(t.id, { sync_status: 'duplicated', sync_error: e.message })
          console.error(`❌ ${tag}: CSHP dice que ya existe — ${e.message}`)
        } else if (e.despuesDeAceptar) {
          await actualizar(t.id, { sync_status: 'needs_review', sync_error: `${new Date().toLocaleString('es-GT')} · ${e.message}`, ...(e.numero ? { external_id_anterior: e.numero } : {}) })
          console.error(`🛑 ${tag}: revisar en CSHP — ${e.message}`)
        } else {
          // Antes de Aceptar: nada se guardó en CSHP → vuelve a la cola (3 intentos en total)
          const intentos = (t.sync_retries ?? 0) + 1
          await actualizar(t.id, { sync_status: intentos >= 3 ? 'cancelled' : 'pending', sync_retries: intentos, sync_error: `Intento ${intentos}/3 (no se guardó nada en CSHP): ${e.message}` })
          console.error(`❌ ${tag}: intento ${intentos}/3, sin cambios en CSHP — ${e.message}`)
          if (intentos < 3) revisar--
        }
        mon.revisar(e.numero ?? null, `garantia_ndc · ${tag} · ${e.message}`)
        if (seguidos >= 3) detener = `3 solicitudes seguidas con error (la última: ${tag}: ${e.message})`
        else await nuevaSesion().catch((x) => { detener = `No se pudo iniciar sesión en CSHP: ${x.message}` })
      }
    }

    // ── Al final: las que quedaron inciertas (Aceptar sin confirmar), ya con el espejo actualizado ──
    if (inciertas.length) {
      console.log(`\n🔁 Revisando ${inciertas.length} solicitud(es) que quedaron incompletas…`)
      for (const x of [...inciertas]) {   // aunque se pida pausa: estas se cierran para no dejarlas a medias
        const existe = await llamadaNuevaEnEspejo(x.t, x.aceptoEn)
        try {
          if (existe) {
            console.log(`\n⏳ ${x.tag}: el espejo muestra la llamada ${existe} → completar el 110`)
            await completarNC(x.t, existe, false)
            await guardarCreada(x.t, existe, x.tag); ok++
          } else if (existe === '') {
            console.log(`\n⏳ ${x.tag}: no se creó → se intenta de nuevo`)
            await nuevaSesion()
            const res = await procesar(x.t, x.tag)
            if (res === 'ok') ok++
            else throw new Error('CSHP volvió a no guardar la llamada')
          } else {
            throw new Error('el espejo no responde: no se puede confirmar si la llamada existe')
          }
        } catch (e) {
          revisar++
          await actualizar(x.t.id, { sync_status: 'needs_review', sync_error: `${new Date().toLocaleString('es-GT')} · ${e.message}`, ...(x.numeroPantalla ? { external_id_anterior: x.numeroPantalla } : {}) })
          console.error(`🛑 ${x.tag}: revisar en CSHP — ${e.message}`)
          mon.revisar(null, `garantia_ndc · ${x.tag} · ${e.message}`)
        }
      }
    }
  } finally {
    await liberar().catch(() => {})
    await browser.close()
  }

  // ── Confirmación en lote contra el espejo (fuente de la verdad): una sola espera para todas ──
  if (creadas.length) {
    const res = await confirmarLote(creadas)
    for (const c of creadas) {
      const r = res.get(c.numero)
      if (r?.estado === 'ok') { /* ya está en Completas */ }
      else if (r?.estado === 'distinta') {
        ok--; revisar++
        await actualizar(c.t.id, { sync_status: 'needs_review', external_id: null, external_id_anterior: c.numero, sync_error: `El espejo de CSHP no coincide: ${r.detalle}` })
        console.error(`🛑 ${c.tag}: el espejo no coincide (${r.detalle}) → Revisar`)
      } else if (r?.estado === 'sin_nc') {
        ok--; revisar++
        await actualizar(c.t.id, { sync_status: 'synced', sync_error: `${c.numero} existe pero el espejo no la muestra en 110 (${r.detalle})` })
        console.error(`🟧 ${c.tag}: ${c.numero} sin 110 en el espejo → queda en Revisar (falta NC)`)
      } else {
        /* el espejo no la trajo a tiempo: queda en Completas; el dashboard la vuelve a validar contra CSHP */
      }
    }
    const conf = [...res.values()].filter((r) => r.estado === 'ok').length
    console.log(`\n🔎 Espejo de CSHP: ${conf} de ${creadas.length} confirmadas (cliente, SKU y 110)`)
  }

  if (detener) {
    console.error(`\n⛔ CORRIDA DETENIDA — ${detener}`)
    console.error('   Las que faltaban siguen en la cola sin tocar.')
    mon.revisar(null, `garantia_ndc · corrida detenida: ${detener}`)
    pausar(detener)
    console.error('   ⏸ La tarea programada queda en pausa hasta que alguien corra correr.cmd a mano.')
  }
  console.log(`\n🏁 Listo: ${ok} NC autorizada(s)${revisar ? ` · ${revisar} a revisar` : ''}`)
  mon.fin(`${ok} NDC sincronizada(s)${revisar ? ` · ${revisar} a revisar` : ''}`)
}

try { unlinkSync(PARAR) } catch {}   // un .parar viejo no detiene la corrida nueva
if (!revisarPausa()) { await mon.flush().catch(() => {}); process.exit(0) }
if (!tomarCandado()) process.exit(0)
try { await main() }
catch (e) { console.error('❌', e?.message || e); mon.error(e); process.exitCode = 1 }
finally { soltarCandado(); await mon.flush() }
