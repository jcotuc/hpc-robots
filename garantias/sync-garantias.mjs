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
import { loginCSHP } from '../shared/cshp-llamada.mjs'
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
async function esperar(page, ms = 300) {
  await page.waitForLoadState('domcontentloaded').catch(() => {})
  await page.waitForLoadState('networkidle', { timeout: 1_500 }).catch(() => {})
  await page.waitForFunction(() => {
    const prm = window.Sys?.WebForms?.PageRequestManager?.getInstance?.()
    return !prm || !prm.get_isInAsyncPostBack()
  }, null, { timeout: 20_000 }).catch(() => {})
  await page.waitForTimeout(ms)
}

async function clic(page, selector) {
  try { await page.locator(selector).click({ timeout: 5_000 }) }
  catch { await page.evaluate((sel) => document.querySelector(sel)?.click(), selector) }
}
// Renglones del log de la llamada (mismo selector que Digitadores)
const filasLog = (page) => page.locator('tr').filter({ hasNot: page.locator('tr') }).filter({ hasText: 'Cambio Status' })
const vecesEnLog = (page, statusTexto) => filasLog(page).filter({ hasText: statusTexto }).count().catch(() => -1)

const leer = (page, sel) => page.locator(sel).first()
  .evaluate((e) => (('value' in e && e.tagName !== 'SPAN') ? e.value : e.textContent) ?? '')
  .then((v) => String(v).trim()).catch(() => '')

// Entrar a Llamadas de Servicio por el MENÚ, como un usuario (grabación de Joshua, 5-dic-2026).
// Si el menú no aparece, entra por la dirección directa.
async function irALlamadas(page) {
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
  await irALlamadas(page)
  await page.locator('#FrmLLamadasServ_CmdNueva').click()
  await esperar(page)
  await page.waitForSelector('#FrmLLamadasServ_TxtCliente', { state: 'visible', timeout: 15_000 })

  // Número antes de guardar: en una llamada nueva debe estar vacío
  const numeroAntes = await leer(page, '#FrmLLamadasServ_TxtCodigo')
  if (numeroAntes) throw new Error(`El formulario nuevo ya trae el Número "${numeroAntes}" — no se guarda nada`)

  // 1. Centro primero
  await page.locator('#FrmLLamadasServ_CmbCentro').selectOption(CENTRO); await esperar(page)

  // 2. Cliente SAP
  await page.getByRole('radio', { name: 'Cliente SAP' }).check(); await esperar(page)

  // 3. Cliente (al salir del campo CSHP busca al cliente)
  const cliente = page.locator('#FrmLLamadasServ_TxtCliente')
  await cliente.click(); await cliente.fill(String(t.codigo_cliente)); await cliente.press('Tab')
  await esperar(page, 800)

  // 4. SKU (al salir del campo CSHP valida el artículo; aquí sale el aviso "Permiso válido")
  const sku = page.locator('#FrmLLamadasServ_TxtSKU')
  await sku.click(); await sku.fill(String(t.sku_reportado)); await sku.press('Tab')
  await esperar(page, 800)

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
  await page.locator('#FrmLLamadasServ_CmbTipologia').selectOption('102'); await esperar(page)

  // 7. Comentario (estado en que ingresa la máquina)
  await page.locator('#FrmLLamadasServ_TxtComentario').fill([t.descripcion_problema, t.descripcion_sku].filter(Boolean).join('\n'))

  // 8. Llamada Logística AL FINAL (si va primero, su recarga deja el formulario sin guardar)
  await page.getByRole('radio', { name: 'Llamada Logística' }).check(); await esperar(page, 800)

  // Revisión final antes de Aceptar: lo que quedó en el formulario es lo del ticket
  const centro = await page.locator('#FrmLLamadasServ_CmbCentro').inputValue()
  if (centro !== CENTRO) throw new Error(`Centro incorrecto antes de Aceptar: esperado ${CENTRO}, quedó ${centro}`)
  const cliForm = (await leer(page, '#FrmLLamadasServ_TxtCliente')).toUpperCase()
  if (cliForm !== String(t.codigo_cliente).toUpperCase()) throw new Error(`Cliente en el formulario ${cliForm}, ticket ${t.codigo_cliente}`)
  const skuForm = await leer(page, '#FrmLLamadasServ_TxtSKU')
  if (skuForm !== String(t.sku_reportado)) throw new Error(`SKU en el formulario ${skuForm}, ticket ${t.sku_reportado}`)
  const cantForm = await page.locator('#FrmLLamadasServ_TxtCantidad').inputValue()
  if (cantForm !== cant) throw new Error(`Cantidad en el formulario ${cantForm}, ticket ${cant}`)

  // ── Guardar ── (desde aquí la llamada pudo haberse creado: no reintentar solo)
  await esperar(page)
  await page.locator('#FrmLLamadasServ_CmdAceptar').click()   // igual que la grabación
  await esperar(page, 1_500)

  const falla = (msg) => Object.assign(new Error(msg), { despuesDeAceptar: true })
  try {
    await page.waitForFunction(() => {
      const el = document.querySelector('#FrmLLamadasServ_TxtCodigo')
      return el && ((el.value ?? el.textContent) || '').trim().length > 0
    }, null, { timeout: 15_000 })
  } catch {
    const err = await page.locator('#FrmLLamadasServ_LblError').innerText().catch(() => '')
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
  return { numero }
}

/** Igual que la grabación: sobre la MISMA pantalla, justo después de Aceptar.
 *  Cambiar Status → 110 (TLS - NC Autorizada) → Observaciones "Solicitud #N" → Aceptar */
async function cambiarANC(page, t) {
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
  await esperar(page, 1_000)
  if ((await obs.inputValue().catch(() => texto)) !== texto) { await obs.fill(texto); await obs.press('Tab').catch(() => {}); await esperar(page, 1_000) }

  // Aceptar; solo se presiona otra vez si el log confirma que NO se registró (nunca duplica)
  for (let intento = 1; intento <= 2; intento++) {
    await clic(page, '#FrmLLamadasServ_CmdAceptarCambio')
    await esperar(page)
    const cerro = await combo.waitFor({ state: 'hidden', timeout: 30_000 }).then(() => true).catch(() => false)
    const err = await leer(page, '#FrmLLamadasServ_LblError')
    if (err && /error|no se|inv[aá]lid|no permit|requer|obligat|debe/i.test(err)) throw new Error(`CSHP al cambiar status: ${err}`)
    const despues = await vecesEnLog(page, op.t)
    const registrado = antes >= 0 && despues > antes
    if (registrado || (cerro && antes < 0)) {
      if (!cerro) { await page.locator('[id*="CancelarCambio"], [id*="CmdCancelarC"]').first().click({ timeout: 3_000 }).catch(() => {}); await esperar(page) }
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
  const tickets = (data || []).slice(0, MAX)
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
  let ok = 0, revisar = 0, detener = null, ctx = null, page = null
  try {
    for (const t of tickets) {
      if (detener) break
      const tag = `#${t.correlativo} ${t.codigo_cliente} SKU ${t.sku_reportado}`
      // Corridas largas (todas las pendientes): mantener vivos el candado (<1 h = corrida viva)
      // y la reserva de los que faltan (<10 min), para que otra corrida no los tome a medias.
      try { utimesSync(CANDADO, new Date(), new Date()) } catch {}
      const faltan = tickets.filter((x) => !tocados.has(x.id) && x.id !== t.id).map((x) => x.id)
      if (faltan.length) await supabase.from('garantias_manuales').update({ last_sync_attempt_at: ahora() })
        .in('id', faltan).eq('sync_status', 'pending').then(() => {}, () => {})
      // Confirmar que este ticket sigue pendiente justo antes de tocar CSHP
      const { data: sigue } = await supabase.from('garantias_manuales').update({ last_sync_attempt_at: ahora() })
        .eq('id', t.id).eq('sync_status', 'pending').eq('record_status', 'NDC').eq('deleted', false).select('id')
      if (!sigue?.length) { console.log(`\n⏭ ${tag}: ya no está pendiente (lo cambiaron en la app); se salta`); tocados.add(t.id); continue }
      tocados.add(t.id)
      console.log(`\n⏳ ${tag}`)
      mon.trabajando(null, `NDC ${tag}`)
      let numero = null
      // Sesión nueva de CSHP por ticket: el formulario nunca queda ligado a la llamada anterior
      await ctx?.close().catch(() => {})
      ctx = await browser.newContext()
      page = await ctx.newPage()
      // Ventanas de JavaScript (alert/confirm) de CSHP: Playwright las CANCELA solo si nadie las atiende.
      // Se anotan con su texto; DIALOGOS_ACEPTAR=1 en .env las acepta (solo cuando sepamos cuál es).
      page.on('dialog', async (d) => {
        console.log(`   💬 Ventana de CSHP (${d.type()}): "${d.message()}" → ${process.env.DIALOGOS_ACEPTAR === '1' ? 'ACEPTADA' : 'cancelada'}`)
        await (process.env.DIALOGOS_ACEPTAR === '1' ? d.accept() : d.dismiss()).catch(() => {})
      })
      try {
        await loginCSHP(page, BASE, USUARIO, PASSWORD)
      } catch (e) {
        tocados.delete(t.id); detener = `No se pudo iniciar sesión en CSHP: ${e.message}`; break
      }
      try {
        ;({ numero } = await crearLlamada(page, t))
        const usado = await numeroYaUsado(numero, t.id)
        if (usado.length) throw Object.assign(new Error(`${numero} ya lo tiene la solicitud #${usado.join(', #')}`), { despuesDeAceptar: true, numero })
        console.log(`   📝 CSHP dio el número ${numero}`)

        // Cambio de status de una vez, sobre la misma pantalla (grabación). Si la ventana de status no
        // aparece, la llamada no quedó guardada: no se guarda el número y se detiene la corrida.
        try {
          await cambiarANC(page, t)
        } catch (e) {
          throw Object.assign(new Error(`no se pudo pasar ${numero} a NC Autorizada (revisar en CSHP si la llamada existe): ${e.message}`), { despuesDeAceptar: true, numero })
        }
        console.log('   ✅ CSHP registró TLS - NC Autorizada en el log (Solicitud #' + t.correlativo + ')')

        // Fuente de la verdad: el espejo de CSHP (SQL). Si la llamada es de otro cliente/SKU, no se guarda.
        const esp = await confirmarEnEspejo(numero, t)
        if (esp.estado === 'distinta') throw Object.assign(new Error(`el espejo de CSHP no coincide: ${esp.detalle}`), { despuesDeAceptar: true, numero })
        if (esp.estado === 'sin_nc') throw Object.assign(new Error(`${numero} existe pero NO quedó en NC Autorizada: ${esp.detalle}. Pasarla a 110 a mano con "Solicitud #${t.correlativo}"`), { despuesDeAceptar: true, numero })
        if (esp.estado === 'ok') console.log(`   🔎 Confirmada en el espejo de CSHP (${esp.detalle})`)
        else console.log(`   ℹ️ Sin confirmar en el espejo (${esp.detalle}); el dashboard la revisará`)
        const avisoEspejo = esp.estado === 'sin_respuesta' ? `Sin confirmar en el espejo de CSHP (${esp.detalle}). Revisar en el dashboard.` : null

        const e1 = await actualizar(t.id, { sync_status: 'status_updated', synced_at: ahora(), external_id: numero, sync_error: avisoEspejo })
        if (e1) {   // la llamada existe en CSHP pero no quedó guardada en Supabase: NUNCA reintentar
          console.error(`⚠️ ${tag}: ${numero} creada y en NC en CSHP, pero no se guardó en Supabase (${e1.message})`)
          await actualizar(t.id, { sync_status: 'needs_review', external_id_anterior: numero, sync_error: `${numero} creada y en NC en CSHP, pero no se guardó en la app: ${e1.message}` })
          revisar++; mon.revisar(numero, `garantia_ndc · ${tag} · en CSHP pero no se guardó en Supabase`)
          detener = `${tag}: ${numero} no se guardó en Supabase`; continue
        }
        console.log(`✅ ${tag} → ${numero}`)
        ok++; mon.ok(numero, `garantia_ndc · ${tag} · NC autorizada`)
      } catch (e) {
        await page.screenshot({ path: `capturas/error-${t.correlativo}.png` }).catch(() => {})
        if (e.duplicado) {
          await actualizar(t.id, { sync_status: 'duplicated', sync_error: e.message })
          console.error(`❌ ${tag}: CSHP dice que ya existe — ${e.message}`)
          revisar++; mon.revisar(null, `garantia_ndc · ${tag} · CSHP: ya existe`)
        } else if (e.despuesDeAceptar) {
          // Pudo crearse en CSHP: no se guarda el número y no se reintenta solo
          await actualizar(t.id, { sync_status: 'needs_review', sync_error: `${new Date().toLocaleString('es-GT')} · ${e.message}`, ...(numero || e.numero ? { external_id_anterior: numero || e.numero } : {}) })
          console.error(`🛑 ${tag}: REVISAR EN CSHP antes de reintentar — ${e.message}`)
          revisar++; mon.revisar(numero, `garantia_ndc · ${tag} · revisar en CSHP: ${e.message}`)
          detener = `${tag}: ${e.message}`
        } else {
          const intentos = (t.sync_retries ?? 0) + 1
          await actualizar(t.id, { sync_status: intentos >= 3 ? 'cancelled' : 'pending', sync_retries: intentos, sync_error: `Intento ${intentos}/3 (no se guardó nada en CSHP): ${e.message}` })
          console.error(`❌ ${tag}: intento ${intentos}/3 (no se guardó nada en CSHP) — ${e.message}`)
          revisar++; mon.revisar(null, `garantia_ndc · ${tag} · intento ${intentos}/3: ${e.message}`)
        }
      }
    }
  } finally {
    await liberar().catch(() => {})
    await browser.close()
  }
  if (detener) {
    console.error(`\n⛔ CORRIDA DETENIDA — ${detener}`)
    console.error('   Los tickets que faltaban siguen en pending y no se tocaron. Revisar antes de volver a correr.')
    mon.revisar(null, `garantia_ndc · corrida detenida: ${detener}`)
    pausar(detener)
    console.error('   ⏸ La tarea programada queda en pausa hasta que alguien corra correr.cmd a mano.')
  }
  console.log(`\n🏁 Listo: ${ok} NC autorizada(s)${revisar ? ` · ${revisar} a revisar` : ''}`)
  mon.fin(`${ok} NDC sincronizada(s)${revisar ? ` · ${revisar} a revisar` : ''}`)
}

if (!revisarPausa()) { await mon.flush().catch(() => {}); process.exit(0) }
if (!tomarCandado()) process.exit(0)
try { await main() }
catch (e) { console.error('❌', e?.message || e); mon.error(e); process.exitCode = 1 }
finally { soltarCandado(); await mon.flush() }
