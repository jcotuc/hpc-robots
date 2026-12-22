/**
 * Robot de ingreso de máquinas de Logística → CSHP (Nodus)
 *
 * Toma los ingresos 'pendiente' de la página Ingreso de máquinas · Logística (ConsumosCS → ing_maquinas) y por cada uno:
 *   1. Espejo (cshp_llamadas): solo informa status/centro y se detiene si la llamada está cerrada
 *   2. Abre la llamada en CSHP y ANTES de tocar nada revisa en Cambiar Status que CSHP ofrezca 101 T - En Ruta
 *      (sale sin Aceptar). Si no lo ofrece, se detiene sin cambiar nada
 *   3. Modificar → Centro de servicio = CSHP_CENTRO_DESTINO (HPCS016 Zona 6) si es otro → agrega al final del comentario (sin borrar lo que trae):
 *          INGRESADO POR <NOMBRE> <dd-mm-aaaa>
 *          ACCESORIOS: <accesorios de la app o NINGUNO>
 *      → Aceptar, y vuelve a abrir la llamada para confirmar que quedó guardado
 *   4. Cambiar Status → Guía Recepción = 2 primeros dígitos de la Fecha de la llamada (09/04/2024 → "09")
 *      → 101 T - En Ruta → Aceptar (confirma en el log, nunca lo duplica)
 *   5. Imprimir (#FrmLLamadasServ_CmdImprimir) → PDF de la hoja de diagnóstico → SumatraPDF a IMPRESORA_DIAGNOSTICO
 * Cada paso queda marcado en Supabase (comentario_cshp_en, status_cshp_en, impreso_en): si algo falla, el reintento
 * sigue desde donde quedó. Error → estado 'error' + error_motivo (se reintenta a mano: ver sql/01_ing_robot.sql).
 *
 * Modos (detalle en README.md):
 *   npm.cmd run listar                    pendientes de la app, no abre CSHP
 *   npm.cmd run leer -- LLS21-570380      PROD solo lectura: comentario actual, texto que agregaría, baja el PDF (no imprime)
 *   npm.cmd run una -- LLS21-570380       PROD visible: procesa SOLO ese ingreso pendiente (aunque el robot esté apagado)
 *   npm.cmd run reimprimir -- LLS21-...   PROD: solo vuelve a imprimir la hoja (no toca comentario ni status)
 *   npm.cmd run prod                      tarea programada: todos los pendientes (requiere ing_config.robot_activo = true)
 */
import { chromium } from 'playwright'
import { createClient } from '@supabase/supabase-js'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { mkdirSync, readFileSync, writeFileSync, appendFileSync, openSync, closeSync, unlinkSync, statSync, existsSync } from 'node:fs'
import { crearMonitor } from '../shared/monitor.mjs'

// ─── Configuración ─────────────────────────────────────────────────────────
const arg = (a) => process.argv.includes(a)
const PROD = arg('--prod') || (!arg('--qa') && /^prod/i.test(process.env.AMBIENTE || ''))
const BASE = ((PROD ? process.env.CSHP_PROD_URL : process.env.CSHP_QA_URL)
  || (PROD ? 'https://taller.hpc.com.gt/CSHP' : 'https://tallerqa.hpc.com.gt/CSHP')).replace(/\/(Login\.aspx)?$/i, '')
const ES_PROD = !/tallerqa/i.test(BASE)
const USUARIO = (PROD && process.env.CSHP_PROD_USUARIO) || process.env.CSHP_USUARIO
const PASSWORD = (PROD && process.env.CSHP_PROD_PASSWORD) || process.env.CSHP_PASSWORD
const SOLO_LISTAR = arg('--solo-listar')
const SOLO_LEER = arg('--solo-leer')
const REIMPRIMIR = arg('--reimprimir')
const UNA = arg('--una')
const VISIBLE = arg('--visible') || arg('--lento')
const LENTO = arg('--lento')
const SIN_IMPRIMIR = arg('--sin-imprimir') || process.env.SIN_IMPRIMIR === '1'
const LLAMADA_ARG = ((process.argv.slice(2).join(' ').match(/LL[SM]\d+\s*-\s*\d+/i) || [''])[0]).replace(/\s+/g, '').toUpperCase()
const PATRON = /^LL[SM]\d+-\d+$/i
const STATUS_NUEVO = (process.env.CSHP_STATUS_NUEVO || '101').trim()            // 101 = T - En Ruta
// El status de origen NO se valida por nombre (CSHP muestra "Abrir" y la base "Sin Recepción"): se valida con
// la propia lista "Nuevo Status" de CSHP, que solo ofrece los status permitidos desde el actual.
const YA_EN_RUTA = /en\s*ruta/i
const IMPRESORA = (process.env.IMPRESORA_DIAGNOSTICO || '').trim()
// Centro de servicio al que se pasa la llamada al ingresarla (por ahora Zona 6 / Nodus = HPCS016). Vacío = no cambia el centro
const CENTRO_DESTINO = (process.env.CSHP_CENTRO_DESTINO ?? 'HPCS016').trim().toUpperCase()
const ROBOT = (process.env.ROBOT_NOMBRE || 'robot-ingreso-maquinas').trim().toLowerCase()
const MAX = Number(process.env.MAX_INGRESOS ?? 0) || Infinity
const RESERVA_MS = 30 * 60 * 1000
const MANUAL = SOLO_LEER || REIMPRIMIR || UNA   // modos de prueba: piden una llamada y no revisan el interruptor

if (!USUARIO || !PASSWORD) { console.error('❌ Falta CSHP_USUARIO / CSHP_PASSWORD en .env  (notepad .env)'); process.exit(1) }
if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) { console.error('❌ Falta SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY de ConsumosCS en .env'); process.exit(1) }
if (MANUAL && !LLAMADA_ARG) { console.error('❌ Indica la llamada, ej.:  npm.cmd run leer -- LLS21-570380'); process.exit(1) }
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })

// Dungeon: solo con MONITOR_SUPABASE_URL propio (SUPABASE_URL de este robot es ConsumosCS, no el del dungeon)
const mon = crearMonitor('ingreso-maquinas', {
  intervaloSeg: 120, centro: 'Nodus',
  activo: ES_PROD && !MANUAL && !SOLO_LISTAR && Boolean(process.env.MONITOR_SUPABASE_URL),
})

// ─── Logs ──────────────────────────────────────────────────────────────────
const ahora = () => new Date().toISOString()
const horaGT = () => new Date().toLocaleTimeString('es-GT', { timeZone: 'America/Guatemala', hour12: false })
const fechaGT = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guatemala' })
function log(linea) {
  console.log(linea)
  try { mkdirSync('logs', { recursive: true }); appendFileSync(`logs/detalle-${fechaGT()}.log`, `${horaGT()}  ${linea}\r\n`) } catch { /* nunca detiene */ }
}
function resumen(linea) {
  mon.linea(linea)
  try { mkdirSync('logs', { recursive: true }); appendFileSync(`logs/resumen-${fechaGT()}.log`, `${horaGT()}  ${linea}\r\n`) } catch { /* nunca detiene */ }
}
const corto = (e) => String(e?.message || e || '').split('\n')[0].slice(0, 500)
const normal = (t) => String(t || '').replace(/\s+/g, ' ').trim().toUpperCase()

// ─── Texto que se agrega al comentario ─────────────────────────────────────
/** "30-11-2026" (fecha del registro en la app, hora de Guatemala) */
const fechaIngreso = (iso) => new Date(iso).toLocaleDateString('es-GT', { timeZone: 'America/Guatemala', day: '2-digit', month: '2-digit', year: 'numeric' }).replace(/\//g, '-')
function textoAccesorios(acc) {
  const lista = String(acc || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  return lista.length ? lista.join(', ') : 'NINGUNO'
}
const nombres = new Map()
/** Primer nombre en mayúsculas de quien registró (perm_usuario_perfil; si no, el usuario de Auth) */
async function nombreDe(userId) {
  if (nombres.has(userId)) return nombres.get(userId)
  let n = ''
  const { data } = await sb.from('perm_usuario_perfil').select('nombre').eq('user_id', userId).maybeSingle()
  n = (data?.nombre || '').trim()
  if (!n) {
    const r = await sb.auth.admin.getUserById(userId).catch(() => null)
    const u = r?.data?.user
    n = (u?.user_metadata?.full_name || u?.user_metadata?.name || (u?.email || '').split('@')[0] || '').trim()
  }
  const primero = (n.split(/[\s._]+/)[0] || '').toUpperCase()
  nombres.set(userId, primero)
  return primero
}
async function textoIngreso(a) {
  const nombre = await nombreDe(a.created_by)
  if (!nombre) throw new Error('No se sabe el nombre de quien registró el ingreso (perm_usuario_perfil sin nombre)')
  const linea1 = `INGRESADO POR ${nombre} ${fechaIngreso(a.created_at)}`
  return { linea1, texto: `${linea1}\nACCESORIOS: ${textoAccesorios(a.accesorios)}` }
}

// ─── Supabase (ConsumosCS) ─────────────────────────────────────────────────
const CAMPOS = 'id, created_at, created_by, llamada, sku, accesorios, estado, error_motivo, robot_tomado_por, robot_tomado_en, robot_intentos, comentario_cshp_en, status_cshp_en, impreso_en'

async function robotActivo() {
  const { data, error } = await sb.from('ing_config').select('valor').eq('clave', 'robot_activo').maybeSingle()
  if (error) throw new Error(`Supabase (ing_config): ${error.message}. ¿Ya corriste sql\\01_ing_robot.sql?`)
  return data?.valor === true || data?.valor === 'true'
}
async function pendientes() {
  const limite = Date.now() - RESERVA_MS
  let q = sb.from('ing_maquinas').select(CAMPOS).eq('estado', 'pendiente').order('created_at', { ascending: true }).limit(50)
  if (LLAMADA_ARG) q = q.eq('llamada', LLAMADA_ARG)
  const { data, error } = await q
  if (error) throw new Error(`Supabase (ing_maquinas): ${error.message}`)
  return data.filter((a) => !a.robot_tomado_por || !a.robot_tomado_en || new Date(a.robot_tomado_en).getTime() <= limite || a.robot_tomado_por === ROBOT)
}
/** Último ingreso de una llamada en cualquier estado (para leer / reimprimir) */
async function ultimoIngreso(llamada) {
  const { data, error } = await sb.from('ing_maquinas').select(CAMPOS).eq('llamada', llamada).order('created_at', { ascending: false }).limit(1)
  if (error) throw new Error(`Supabase (ing_maquinas): ${error.message}`)
  return data[0] || null
}
/** Reserva atómica: solo si sigue 'pendiente' y nadie más la tomó */
async function reservar(a) {
  const limite = new Date(Date.now() - RESERVA_MS).toISOString()
  const { data, error } = await sb.from('ing_maquinas')
    .update({ robot_tomado_por: ROBOT, robot_tomado_en: ahora(), robot_intentos: (a.robot_intentos || 0) + 1 })
    .eq('id', a.id).eq('estado', 'pendiente')
    .or(`robot_tomado_por.is.null,robot_tomado_en.is.null,robot_tomado_en.lte.${limite},robot_tomado_por.eq.${ROBOT}`)
    .select('id')
  if (error) throw new Error(`Supabase (reservar): ${error.message}`)
  return data.length === 1
}
/** Marca un paso hecho (si falla al guardar se detiene: no se arriesga a repetir el paso en CSHP) */
async function marcar(a, cambios) {
  const { error } = await sb.from('ing_maquinas').update(cambios).eq('id', a.id)
  if (error) throw new Error(`Paso hecho en CSHP pero no se pudo guardar en Supabase (${Object.keys(cambios).join(', ')}): ${error.message}`)
  Object.assign(a, cambios)
}
async function cerrar(a, cambios) {
  const { error } = await sb.from('ing_maquinas').update({ ...cambios, robot_tomado_por: null, robot_tomado_en: null }).eq('id', a.id)
  if (error) log(`   ⚠️ No se pudo actualizar ${a.llamada} en Supabase: ${error.message}`)
}
/** Status de la llamada según el espejo de CSHP (se actualiza cada ~5 min) */
async function statusEspejo(llamada) {
  const { data, error } = await sb.from('cshp_llamadas').select('cod_status, abierta, cod_centro, fecha, guia_recep').eq('num_documento', llamada).limit(1)
  if (error) throw new Error(`Supabase (cshp_llamadas): ${error.message}`)
  const l = data[0]
  if (!l) return null
  const { data: st } = await sb.from('cshp_status').select('nombre, nombre_web, status').eq('cod_status', l.cod_status).limit(1)
  const s = st?.[0] || {}
  return { ...l, nombre: s.nombre_web || s.nombre || s.status || String(l.cod_status ?? '') }
}

// ─── CSHP ──────────────────────────────────────────────────────────────────
async function clic(page, selector) {
  try { await page.locator(selector).click({ timeout: 5_000 }) }
  catch { await page.evaluate((s) => document.querySelector(s)?.click(), selector) }
}
async function esperarCSHP(page) {
  await page.waitForLoadState('domcontentloaded').catch(() => {})
  await page.waitForLoadState('networkidle', { timeout: 1_500 }).catch(() => {})
  await page.waitForFunction(() => {
    const prm = window.Sys?.WebForms?.PageRequestManager?.getInstance?.()
    return !prm || !prm.get_isInAsyncPostBack()
  }, null, { timeout: 20_000 }).catch(() => {})
  await page.waitForTimeout(LENTO ? 1_000 : 400)
}
async function textoError(page) {
  const el = page.locator('#FrmLLamadasServ_LblError')
  if (!(await el.count().catch(() => 0))) return ''
  return (await el.first().innerText({ timeout: 1_000 }).catch(() => '')).trim()
}
async function revisarError(page, paso) {
  const err = await textoError(page)
  if (err && /error|no se|no exist|inv[aá]lid|no permit|requer|obligat|debe/i.test(err)) throw new Error(`CSHP en ${paso}: ${err}`)
  return err
}
async function captura(page, nombre) {
  mkdirSync('capturas', { recursive: true })
  const ruta = `capturas/${nombre}-${Date.now()}.png`
  await page.screenshot({ path: ruta, fullPage: true }).catch(() => {})
  return ruta
}

async function login(page) {
  for (let intento = 1; intento <= 3; intento++) {
    await page.goto(`${BASE}/Login.aspx`, { waitUntil: 'domcontentloaded' }).catch(() => {})
    await page.locator('#FrmAcceso1_TxtUsuario').waitFor({ state: 'visible', timeout: 15_000 })
    await page.locator('#FrmAcceso1_TxtUsuario').fill(String(USUARIO).trim())
    await page.locator('#FrmAcceso1_TxtPassword').fill(String(PASSWORD).trim())
    await page.locator('#FrmAcceso1_TxtPassword').press('Enter')
    await page.waitForURL((u) => !/Login/i.test(u.pathname), { timeout: 10_000 }).catch(() => {})
    await esperarCSHP(page)
    if (!/Login|BloqSeguridad/i.test(page.url())) { log('🔐 Sesión iniciada en CSHP'); return }
    log(`   ⚠️ Inicio de sesión no aceptado (intento ${intento}/3)`)
    await page.waitForTimeout(2_000)
  }
  throw new Error(`No se pudo iniciar sesión en CSHP con ${USUARIO}. Captura: ${await captura(page, 'login')}`)
}

async function abrirLlamada(page, numero) {
  await page.goto(`${BASE}/LLamadasServ.aspx`, { waitUntil: 'domcontentloaded' })
  if (/Login|BloqSeguridad/i.test(page.url())) { await login(page); await page.goto(`${BASE}/LLamadasServ.aspx`, { waitUntil: 'domcontentloaded' }) }
  await esperarCSHP(page)
  const link = page.getByRole('link', { name: numero, exact: true })
  for (let intento = 1; intento <= 2; intento++) {
    await page.locator('#FrmLLamadasServ_TxtFLlamada').fill(numero)
    await clic(page, '#FrmLLamadasServ_CmdBuscar')
    await esperarCSHP(page)
    if (await link.first().waitFor({ state: 'visible', timeout: 20_000 }).then(() => true).catch(() => false)) break
  }
  const n = await link.count()
  if (n !== 1) throw new Error(n ? `Aparece ${n} veces ${numero} en la lista` : `No se encontró ${numero} en CSHP`)
  await link.click()
  await esperarCSHP(page)
  await page.locator('#FrmLLamadasServ_CmdCambiarStatus, #FrmLLamadasServ_CmdImprimir').first()
    .waitFor({ state: 'visible', timeout: 30_000 })
    .catch(() => { throw new Error(`CSHP no terminó de abrir ${numero}`) })
}

const comentarioActual = (page) => page.locator('#FrmLLamadasServ_TxtComentario').inputValue({ timeout: 5_000 }).catch(() => null)

/** Filas "Cambio Status" del log de la llamada (la primera es la más reciente) */
const filasLog = (page) => page.locator('tr').filter({ hasNot: page.locator('tr') }).filter({ hasText: 'Cambio Status' })
const vecesEnLog = (page, texto) => filasLog(page).filter({ hasText: texto }).count().catch(() => -1)
const ultimoStatus = (page) => filasLog(page).first().locator('td').nth(2).innerText({ timeout: 2_000 }).then((t) => t.trim()).catch(() => '')

/** Modificar → agrega el texto al final del comentario → Aceptar → reabre la llamada y confirma que quedó */
/** Centro de servicio de la llamada abierta: { valor: 'HPCS016', texto: 'Zona 6 ...' } */
async function centroActual(page) {
  return page.locator('#FrmLLamadasServ_CmbCentro').first()
    .evaluate((sel) => ({ valor: (sel.value || '').trim(), texto: (sel.options[sel.selectedIndex]?.text || '').trim() }))
    .catch(() => null)
}
const esCentro = (c, codigo) => Boolean(c && codigo && (c.valor.toUpperCase() === codigo || normal(c.texto).includes(codigo)))

/** Modificar → (centro) → (comentario al final) → Aceptar → reabre la llamada y confirma que quedó.
 *  texto/linea1 = null si el comentario ya está; centro = null si no hay que cambiarlo */
async function modificarLlamada(page, numero, { texto = null, linea1 = null, centro = null }) {
  await page.getByRole('button', { name: 'Modificar' }).click({ timeout: 10_000 })
  await esperarCSHP(page)
  const campo = page.locator('#FrmLLamadasServ_TxtComentario')
  await campo.waitFor({ state: 'visible', timeout: 15_000 })

  // 1. Centro primero: su postback puede recargar el formulario
  if (centro) {
    const combo = page.locator('#FrmLLamadasServ_CmbCentro')
    if (!(await combo.isEnabled().catch(() => false))) throw new Error('Después de Modificar, CSHP no deja cambiar el Centro de servicio. No se guardó nada')
    const ops = await combo.locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value.trim(), t: (o.textContent || '').trim() })))
    const op = ops.find((o) => o.v.toUpperCase() === centro) || ops.find((o) => normal(o.t).includes(centro))
    if (!op) throw new Error(`El centro ${centro} no aparece en la lista de CSHP. No se guardó nada`)
    await combo.selectOption(op.v)
    await esperarCSHP(page)
    await revisarError(page, `Centro ${centro}`)
    if (!esCentro(await centroActual(page), centro)) throw new Error(`El centro no quedó en ${centro} antes de Aceptar. No se guardó nada`)
  }

  // 2. Comentario al final (sin borrar lo que trae)
  let base = ''
  if (texto) {
    if (!(await campo.isEditable().catch(() => false))) throw new Error('Después de Modificar el comentario no se puede editar')
    base = (await campo.inputValue()).replace(/\s+$/, '')
    if (normal(base).includes(normal(linea1))) texto = null
    else {
      const nuevo = base ? `${base}\n\n${texto}` : texto
      for (let intento = 1; intento <= 3; intento++) {
        await campo.fill(nuevo)
        await campo.press('Tab').catch(() => {})   // salir del cuadro antes de Aceptar (el postback se "come" el clic)
        await esperarCSHP(page)
        if (normal(await campo.inputValue().catch(() => '')) === normal(nuevo)) break
        if (intento === 3) throw new Error('No se pudo escribir el comentario en CSHP (el cuadro quedó distinto). No se guardó nada')
      }
    }
  }

  await clic(page, '#FrmLLamadasServ_CmdAceptar')
  await esperarCSHP(page)
  await revisarError(page, 'Modificar')
  await abrirLlamada(page, numero)
  if (texto) {
    const guardado = await comentarioActual(page)
    if (!normal(guardado).includes(normal(linea1))) throw new Error(`CSHP no guardó el comentario de ingreso. Captura: ${await captura(page, `${numero}-comentario`)}`)
    if (base && !normal(guardado).startsWith(normal(base).slice(0, 40))) throw new Error('El comentario anterior de la llamada cambió al guardar. Revisar en CSHP')
  }
  if (centro && !esCentro(await centroActual(page), centro)) throw new Error(`CSHP no guardó el centro ${centro}. Captura: ${await captura(page, `${numero}-centro`)}`)
}

/** SOLO LECTURA: entra a Modificar para ver si el centro se puede cambiar y sale SIN Aceptar (reabre la llamada) */
async function probarCentro(page, numero, centro) {
  await page.getByRole('button', { name: 'Modificar' }).click({ timeout: 10_000 })
  await esperarCSHP(page)
  const combo = page.locator('#FrmLLamadasServ_CmbCentro')
  const editable = await combo.isEnabled().catch(() => false)
  const ops = await combo.locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value.trim(), t: (o.textContent || '').trim() }))).catch(() => [])
  const op = ops.find((o) => o.v.toUpperCase() === centro) || ops.find((o) => normal(o.t).includes(centro))
  await abrirLlamada(page, numero)
  return { editable, op }
}

/** Cambiar Status → código → Aceptar. Solo vuelve a presionar Aceptar si el log confirma que NO se registró */
/** Abre la ventana Cambiar Status y devuelve { combo, ops } (opciones de Nuevo Status que CSHP permite) */
async function abrirCambioStatus(page) {
  await page.locator('#FrmLLamadasServ_CmdCambiarStatus').waitFor({ state: 'visible', timeout: 20_000 })
    .catch(() => { throw new Error('CSHP no muestra el botón Cambiar Status en esta llamada') })
  await clic(page, '#FrmLLamadasServ_CmdCambiarStatus')
  await esperarCSHP(page)
  const combo = page.locator('#FrmLLamadasServ_CmbStatusN')
  // En la grabación hizo falta un segundo clic para que abriera la ventana
  if (!(await combo.waitFor({ state: 'visible', timeout: 8_000 }).then(() => true).catch(() => false))) {
    await clic(page, '#FrmLLamadasServ_CmdCambiarStatus')
    await esperarCSHP(page)
    await combo.waitFor({ state: 'visible', timeout: 15_000 })
      .catch(() => { throw new Error('No abrió la ventana Cambiar Status (no aparece Nuevo Status)') })
  }
  const ops = await combo.locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value, t: (o.textContent || '').trim() })))
  return { combo, ops: ops.filter((o) => o.v && o.v !== '0' && o.v !== '-1') }
}

/** SOLO LECTURA: mira qué status permite CSHP y sale SIN Aceptar (vuelve a abrir la llamada) */
async function statusPermitidos(page, numero) {
  const { ops } = await abrirCambioStatus(page)
  await abrirLlamada(page, numero)
  return ops
}

/** Fecha de la llamada tal como la muestra CSHP ("09/04/2024 00:00:00") → { texto, guia: "09" }.
 *  Se busca por id y, si no, junto a la etiqueta "Fecha" del encabezado. null si no se encuentra */
async function fechaLlamada(page) {
  const r = await page.evaluate(() => {
    const re = /^\s*\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{4}/
    const val = (e) => String((e.tagName === 'INPUT' || e.tagName === 'TEXTAREA') ? e.value : e.textContent || '').trim()
    for (const id of ['FrmLLamadasServ_TxtFecha', 'FrmLLamadasServ_LblFecha', 'FrmLLamadasServ_TxtFechaLlamada']) {
      const e = document.getElementById(id)
      if (e && re.test(val(e))) return { id, texto: val(e) }
    }
    const etiquetas = [...document.querySelectorAll('span, label, td, th, div, b, p')]
      .filter((e) => e.childElementCount === 0 && e.offsetParent && e.textContent.trim().replace(/:$/, '') === 'Fecha')
    const candidatos = [...document.querySelectorAll('input, span, td, div, label, b, p')]
      .filter((e) => e.offsetParent && (e.tagName === 'INPUT' || e.childElementCount === 0) && re.test(val(e)))
    for (const l of etiquetas) {
      const sig = candidatos.find((e) => l.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING)
      if (sig) return { id: sig.id || '(sin id)', texto: val(sig) }
    }
    return null
  }).catch(() => null)
  if (!r) return null
  const dd = r.texto.match(/^\s*(\d{1,2})/)[1].padStart(2, '0')
  return { ...r, guia: dd }
}

/** Cambiar Status → Guía Recepción (si viene) → código → Aceptar. Solo vuelve a presionar Aceptar si el log confirma que NO se registró */
async function cambiarStatus(page, codigo, guia = null) {
  const { combo, ops } = await abrirCambioStatus(page)
  const op = ops.find((o) => o.v === codigo)
  if (!op) throw new Error(`No aparece el status ${codigo} en Nuevo Status (¿la llamada no está en Abrir?). Opciones: ${ops.map((o) => `${o.v}=${o.t}`).join(' | ')}`)
  const antes = await vecesEnLog(page, op.t)
  // Guía Recepción (#FrmLLamadasServ_TxtGuiaStatus, confirmado en MiMo): antes del status y se confirma después,
  // porque elegir el status puede recargar la ventana
  const txtGuia = page.locator('#FrmLLamadasServ_TxtGuiaStatus')
  if (guia) {
    if (!(await txtGuia.isVisible().catch(() => false))) throw new Error('No aparece el cuadro Guía Recepción en Cambio de Status. No se cambió el status')
    await txtGuia.fill(guia)
  }
  await combo.selectOption(op.v)
  await esperarCSHP(page)
  if (guia) {
    for (let intento = 1; intento <= 3 && (await txtGuia.inputValue().catch(() => '')).trim() !== guia; intento++) {
      await txtGuia.fill(guia)
      await txtGuia.press('Tab').catch(() => {})   // salir del cuadro antes de Aceptar (el postback se "come" el clic)
      await esperarCSHP(page)
    }
    if ((await txtGuia.inputValue().catch(() => '')).trim() !== guia) throw new Error(`No se pudo escribir "${guia}" en Guía Recepción. No se cambió el status`)
  }
  for (let intento = 1; intento <= 2; intento++) {
    await clic(page, '#FrmLLamadasServ_CmdAceptarCambio')
    await esperarCSHP(page)
    const cerro = await combo.waitFor({ state: 'hidden', timeout: 30_000 }).then(() => true).catch(() => false)
    await revisarError(page, `Cambiar Status ${codigo}`)
    const despues = await vecesEnLog(page, op.t)
    const registrado = antes >= 0 && despues > antes
    if (cerro || registrado) {
      if (!cerro) {
        await page.locator('[id*="CancelarCambio"], [id*="CmdCancelarC"]').first().click({ timeout: 3_000 }).catch(() => {})
        await esperarCSHP(page)
      }
      if (cerro && antes >= 0 && !registrado) log(`   ⚠️ La ventana cerró pero no veo "${op.t}" nuevo en el log de la llamada`)
      return op.t
    }
    if (antes < 0) break   // no se puede leer el log: no se arriesga a duplicar
    log(`   ↻ CSHP no registró el cambio a ${op.t} (intento ${intento})`)
  }
  throw new Error(`Cambio a status ${codigo}: CSHP no lo registró y la ventana sigue abierta`)
}

// ─── Hoja de diagnóstico de ingreso (PDF) ──────────────────────────────────
// Mismo método que el robot de guías: escucha el PDF que entrega CSHP (respuesta o descarga) sin depender del visor
const esPdf = (b) => Boolean(b && b.length > 100 && b.subarray(0, 1024).toString('latin1').includes('%PDF'))
function escucharPdfs(page) {
  const vistos = []
  const ctx = page.context()
  const onResp = (r) => {
    const ct = (r.headers()['content-type'] || '').toLowerCase()
    if (ct.includes('pdf') || /\.pdf(\?|$)/i.test(r.url())) vistos.push({ url: r.url(), resp: r })
  }
  const onDl = (d) => vistos.push({ url: d.url(), dl: d })
  ctx.on('response', onResp)
  page.on('download', onDl)
  return { vistos, parar: () => { ctx.off('response', onResp); page.off('download', onDl) } }
}
async function candidatosDom(page) {
  const urls = new Set()
  for (const f of page.frames()) {
    if (f.isDetached()) continue
    const u = f.url()
    if (/^https?:/i.test(u) && f !== page.mainFrame()) urls.add(u)
    const srcs = await f.evaluate(() => [...document.querySelectorAll('iframe[src], embed[src], object[data]')]
      .map((e) => { try { return new URL(e.getAttribute('src') || e.getAttribute('data'), location.href).href } catch { return '' } }))
      .catch(() => [])
    srcs.filter((x) => /^https?:/i.test(x)).forEach((x) => urls.add(x))
  }
  return [...urls]
}
async function bytesPdf(page, v) {
  if (v.dl) { const ruta = await v.dl.path().catch(() => null); if (ruta) { const b = readFileSync(ruta); if (esPdf(b)) return b } }
  if (v.resp) { const b = await v.resp.body().catch(() => null); if (esPdf(b)) return b }
  if (/^https?:/i.test(v.url)) {
    const r = await page.context().request.get(v.url, { timeout: 20_000 }).catch(() => null)
    if (r && r.ok()) { const b = await r.body().catch(() => null); if (esPdf(b)) return b }
  }
  return null
}
async function obtenerPdf(page, timeout = 40_000) {
  const esc = escucharPdfs(page)
  try {
    await clic(page, '#FrmLLamadasServ_CmdImprimir')
    const limite = Date.now() + timeout
    let i = 0, proxDom = Date.now() + 5_000
    const probadas = new Set()
    while (Date.now() < limite) {
      if (Date.now() >= proxDom) {
        proxDom = Date.now() + 3_000
        for (const u of await candidatosDom(page)) if (!probadas.has(u)) { probadas.add(u); esc.vistos.push({ url: u }) }
      }
      while (i < esc.vistos.length) {
        const b = await bytesPdf(page, esc.vistos[i++])
        if (b) return { buffer: b, hash: createHash('sha1').update(b).digest('hex') }
      }
      await page.waitForTimeout(300)
    }
  } finally { esc.parar() }
  throw new Error(`CSHP no entregó el PDF de la hoja de diagnóstico en ${timeout / 1000} s. Captura: ${await captura(page, 'pdf')}`)
}
function rutaSumatra() {
  for (const r of [process.env.SUMATRA_PATH, 'bin/SumatraPDF.exe', '../guias/bin/SumatraPDF.exe'].filter(Boolean).map((x) => resolve(x.trim()))) if (existsSync(r)) return r
  throw new Error('No está SumatraPDF: copia guias\\bin\\SumatraPDF.exe a ingreso-maquinas\\bin\\ o pon SUMATRA_PATH en .env')
}
function imprimirPdf(archivo, impresora) {
  const exe = rutaSumatra()
  const ajuste = (process.env.IMPRESION_AJUSTE || 'fit').trim()
  return new Promise((ok, mal) => {
    execFile(exe, ['-print-to', impresora, '-print-settings', ajuste, '-silent', resolve(archivo)], { windowsHide: true, timeout: 90_000 },
      (err) => err ? mal(new Error(`SumatraPDF no pudo imprimir en "${impresora}": ${err.killed ? 'tardó más de 90 s' : (err.code ?? err.message)}`)) : ok())
  })
}
/** Pide la hoja a CSHP, la guarda en pdfs\ y la imprime. Devuelve true si se imprimió */
async function imprimirHoja(page, numero, { imprimir = true } = {}) {
  // Después de Cambiar Status la llamada debería seguir abierta; si CSHP regresó a la lista, se vuelve a abrir
  if (!(await page.locator('#FrmLLamadasServ_CmdImprimir').isVisible().catch(() => false))) await abrirLlamada(page, numero)
  const pdf = await obtenerPdf(page)
  mkdirSync('pdfs', { recursive: true })
  const archivo = `pdfs/${numero}-ingreso.pdf`
  writeFileSync(archivo, pdf.buffer)
  if (!imprimir) { log(`   📄 PDF guardado sin imprimir: ${archivo} (${Math.round(pdf.buffer.length / 1024)} KB)`); return false }
  await imprimirPdf(archivo, IMPRESORA)
  log(`   🖨️  Hoja de diagnóstico → ${IMPRESORA}`)
  return true
}

// ─── Proceso de un ingreso ─────────────────────────────────────────────────
async function procesar(page, a) {
  const numero = String(a.llamada || '').trim().toUpperCase()
  if (!PATRON.test(numero)) throw new Error(`Número de llamada inválido: "${a.llamada}"`)
  const { texto, linea1 } = await textoIngreso(a)
  log(`\n▶️  ${numero} · SKU ${a.sku} · ${texto.replace('\n', ' · ')}`)

  // 1. Espejo: solo informa (puede ir hasta ~5 min atrasado). Lo único que detiene es que esté cerrada
  let esp = {}
  if (!REIMPRIMIR) {
    esp = (await statusEspejo(numero)) || {}
    if (esp.cod_status !== undefined) log(`   ↳ Espejo: status ${esp.cod_status} "${esp.nombre}" · ${esp.abierta === false ? 'cerrada' : 'abierta'} · centro ${esp.cod_centro || '?'}`)
    else log('   ↳ Espejo: la llamada aún no está en cshp_llamadas (se valida directo en CSHP)')
    if (esp.abierta === false && !a.status_cshp_en && !SOLO_LEER) throw new Error(`${numero} está cerrada en CSHP. No se cambió nada`)
  }

  await abrirLlamada(page, numero)
  const ultimo = await ultimoStatus(page)
  // Fecha de la llamada → Guía Recepción (se lee ANTES de cambiar nada: si no se encuentra, no se toca la llamada)
  const fecha = (!a.status_cshp_en && !REIMPRIMIR) ? await fechaLlamada(page) : null
  if (!a.status_cshp_en && !REIMPRIMIR) {
    if (!fecha && !SOLO_LEER) throw new Error(`No se encontró la Fecha de la llamada en CSHP (para la Guía Recepción). No se cambió nada. Captura: ${await captura(page, `${numero}-fecha`)}`)
    log(`   ↳ Fecha en CSHP: ${fecha ? `${fecha.texto} (${fecha.id})` : 'NO ENCONTRADA'} → Guía Recepción "${fecha?.guia ?? '?'}"${esp.fecha ? ` · espejo: ${String(esp.fecha).slice(0, 10)}` : ''}`)
    // Control: la fecha de la pantalla debe ser la misma del espejo (en cualquier orden día/mes); si no, quizá se leyó otro campo
    const p = fecha?.texto.match(/^\s*(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/)
    const e = String(esp.fecha || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
    if (p && e && !(p[3] === e[1] && ((+p[1] === +e[3] && +p[2] === +e[2]) || (+p[1] === +e[2] && +p[2] === +e[3])))) {
      log(`   ⚠️ La Fecha leída en pantalla (${fecha.texto}) no coincide con la del espejo (${e[0]}): revisar que sea el campo correcto`)
    }
  }

  // 2. ¿CSHP permite pasarla a 101? Se revisa ANTES de tocar el comentario (sale sin Aceptar)
  let yaEnRuta = false
  if (!a.status_cshp_en && !REIMPRIMIR) {
    const ops = await statusPermitidos(page, numero)
    const permite = ops.some((o) => o.v === STATUS_NUEVO)
    yaEnRuta = !permite && (YA_EN_RUTA.test(ultimo) || YA_EN_RUTA.test(esp.nombre || ''))
    log(`   ↳ CSHP permite: ${ops.map((o) => `${o.v}=${o.t}`).join(' | ') || '(ninguno)'}`)
    if (!permite && !yaEnRuta) {
      const motivo = `CSHP no permite pasar ${numero} a ${STATUS_NUEVO} T - En Ruta desde su status actual (${esp.nombre || ultimo || '?'}). No se cambió nada`
      if (!SOLO_LEER) throw new Error(motivo)
      log(`   ⚠️ ${motivo}`)
    }
    if (yaEnRuta) log('   ↳ La llamada ya está en T - En Ruta: no se cambia el status')
  }
  const comentario = await comentarioActual(page)

  if (SOLO_LEER) {
    log(`   ↳ Último cambio de status en el log: ${ultimo || '(ninguno)'}`)
    if (CENTRO_DESTINO) {
      const cen = await centroActual(page)
      if (esCentro(cen, CENTRO_DESTINO)) log(`   ↳ Centro: ${cen.texto || cen.valor} (ya es ${CENTRO_DESTINO}, no se cambia)`)
      else {
        const pc = await probarCentro(page, numero, CENTRO_DESTINO)
        log(`   ↳ Centro: ${cen ? cen.texto || cen.valor : '(no se pudo leer)'} → se cambiaría a ${CENTRO_DESTINO}` +
          ` · en Modificar ${pc.editable ? 'SÍ se puede cambiar' : 'NO se puede cambiar (el ingreso fallaría)'}` +
          ` · opción ${pc.op ? `${pc.op.v} = ${pc.op.t}` : 'NO encontrada'}`)
      }
    }
    log(`   ↳ Comentario actual:\n${String(comentario ?? '(no se pudo leer)').split(/\r?\n/).map((l) => `        ${l}`).join('\n')}`)
    log(normal(comentario).includes(normal(linea1)) ? '   ↳ El texto de ingreso YA está en el comentario' : `   ↳ Se agregaría al final:\n        ${texto.replace('\n', '\n        ')}`)
    await imprimirHoja(page, numero, { imprimir: false })
    resumen(`${numero}  LEIDA  status ${ultimo || '?'}`)
    return 'leida'
  }

  if (REIMPRIMIR) {
    if (SIN_IMPRIMIR || !IMPRESORA) throw new Error('Para reimprimir pon IMPRESORA_DIAGNOSTICO en .env')
    await imprimirHoja(page, numero)
    if (a?.id) await marcar(a, { impreso_en: ahora() })
    resumen(`${numero}  REIMPRESA`)
    return 'ok'
  }

  // 3. Modificar: centro de servicio (si es otro) + comentario (si no está), en una sola pasada
  const faltaComentario = !a.comentario_cshp_en && !normal(comentario).includes(normal(linea1))
  const cen = CENTRO_DESTINO ? await centroActual(page) : null
  const faltaCentro = Boolean(CENTRO_DESTINO) && !esCentro(cen, CENTRO_DESTINO)
  if (CENTRO_DESTINO && !cen) throw new Error('No se pudo leer el Centro de servicio de la llamada en CSHP. No se cambió nada')
  if (faltaComentario || faltaCentro) {
    await modificarLlamada(page, numero, { texto: faltaComentario ? texto : null, linea1, centro: faltaCentro ? CENTRO_DESTINO : null })
    if (faltaCentro) log(`   ↳ Centro: ${cen.texto || cen.valor} → ${CENTRO_DESTINO}`)
    if (faltaComentario) log('   ↳ Comentario agregado')
  }
  if (!faltaCentro && CENTRO_DESTINO) log(`   ↪️ Centro ya es ${cen.texto || cen.valor}`)
  if (!faltaComentario) log('   ↪️ Comentario de ingreso ya está en la llamada')
  if (!a.comentario_cshp_en) await marcar(a, { comentario_cshp_en: ahora() })

  // 4. Status → T - En Ruta
  if (a.status_cshp_en) log('   ↪️ Status ya se había cambiado')
  else {
    if (!yaEnRuta) {
      log(`   ↳ Status → ${await cambiarStatus(page, STATUS_NUEVO, fecha.guia)} · Guía Recepción ${fecha.guia}`)
      // Verificación (no detiene: el status ya quedó): la guía de recepción de la llamada
      if (!(await page.locator('#FrmLLamadasServ_CmdImprimir').isVisible().catch(() => false))) await abrirLlamada(page, numero)
      const quedo = (await page.locator('#FrmLLamadasServ_TxtGuiaRecep').inputValue({ timeout: 3_000 }).catch(() => null))
      if (quedo !== null && quedo.trim() !== fecha.guia) {
        a.nota = `Guía Recepción quedó "${quedo.trim()}" (se escribió "${fecha.guia}"): revisar en CSHP`
        log(`   ⚠️ ${a.nota}`)
      }
    }
    await marcar(a, { status_cshp_en: ahora() })
  }

  // 5. Hoja de diagnóstico
  let impresa = Boolean(a.impreso_en)
  if (impresa) log('   ↪️ Hoja ya impresa')
  else {
    impresa = await imprimirHoja(page, numero, { imprimir: !SIN_IMPRIMIR })
    if (impresa) await marcar(a, { impreso_en: ahora() })
  }
  resumen(`${numero}  OK  ${CENTRO_DESTINO ? `${CENTRO_DESTINO} · ` : ''}comentario · T - En Ruta${fecha ? ` (guía ${fecha.guia})` : ''} · ${impresa ? 'hoja impresa' : 'hoja SIN imprimir'}${a.nota ? ` · ⚠ ${a.nota}` : ''}`)
  return impresa ? 'ok' : 'sin_imprimir'
}

// ─── Corrida ───────────────────────────────────────────────────────────────
const LOCK = '.sync.lock'
function tomarLock() {
  try { if (Date.now() - statSync(LOCK).mtimeMs > 30 * 60 * 1000) unlinkSync(LOCK) } catch { /* no existe */ }
  try { closeSync(openSync(LOCK, 'wx')); return true } catch { return false }
}

async function main() {
  const modo = SOLO_LEER ? 'SOLO LECTURA' : REIMPRIMIR ? 'REIMPRIMIR' : UNA ? `UNA (${LLAMADA_ARG})` : SOLO_LISTAR ? 'SOLO LISTAR' : 'normal'
  log(`\n=== Robot ingreso de máquinas · CSHP ${ES_PROD ? 'PRODUCCIÓN' : 'QA'} · ${modo}${SIN_IMPRIMIR ? ' · SIN IMPRIMIR' : ''} ===`)
  if (!SIN_IMPRIMIR && !SOLO_LEER && !SOLO_LISTAR && !IMPRESORA) throw new Error('Falta IMPRESORA_DIAGNOSTICO en .env (o usa --sin-imprimir / SIN_IMPRIMIR=1)')

  let lista
  if (SOLO_LEER || REIMPRIMIR) {
    const a = await ultimoIngreso(LLAMADA_ARG)
    if (!a && REIMPRIMIR) throw new Error(`${LLAMADA_ARG} no tiene ingreso en la app`)
    lista = [a || { llamada: LLAMADA_ARG, created_at: ahora(), created_by: null, accesorios: null, sku: '?' }]
    if (!a) { log('   (sin ingreso en la app: se muestra el texto con "?" como nombre)'); nombres.set(null, '?') }
    else log(`   Ingreso en la app: ${a.estado}${a.error_motivo ? ` · ${a.error_motivo}` : ''}`)
  } else {
    if (!UNA && !SOLO_LISTAR && !(await robotActivo())) { log('⏹️  ing_config.robot_activo está APAGADO. No se procesa nada.'); resumen('--- corrida sin trabajo (robot APAGADO)'); mon.fin('Apagado'); await mon.flush(); return }
    lista = (await pendientes()).slice(0, UNA ? 1 : MAX)
    log(`📋 ${lista.length} ingreso(s) pendiente(s)`)
    for (const a of lista) log(`   · ${a.llamada}  SKU ${a.sku}  ${textoAccesorios(a.accesorios)}${a.robot_intentos ? `  (intento ${a.robot_intentos + 1})` : ''}`)
    if (SOLO_LISTAR) { log('🔎 Solo listar: no se abre CSHP'); return }
    if (!lista.length) {
      if (UNA) log(`   ${LLAMADA_ARG} no tiene un ingreso PENDIENTE en la app (¿ya está hecho, en error u omitido?)`)
      mon.fin('Sin ingresos'); resumen('--- corrida sin ingresos'); await mon.flush(); return
    }
    if (!tomarLock()) { log('⏳ Otra corrida sigue activa (.sync.lock). Se sale.'); return }
  }

  const browser = await chromium.launch({ headless: !VISIBLE, slowMo: LENTO ? 250 : 0 })
  const page = await (await browser.newContext({ acceptDownloads: true })).newPage()
  const cuenta = { ok: 0, sin_imprimir: 0, leida: 0, error: 0, tomada: 0 }
  const APP = !SOLO_LEER && !REIMPRIMIR
  try {
    await login(page)
    for (const a of lista) {
      if (APP && !(await reservar(a))) { log(`   ↪️ ${a.llamada} ya la tomó otro proceso, se salta`); cuenta.tomada++; continue }
      mon.trabajando(a.llamada)
      try {
        const r = await procesar(page, a)
        cuenta[r]++
        if (r !== 'leida') mon.ok(a.llamada, r === 'ok' ? 'Ingresada · T - En Ruta · hoja impresa' : 'Ingresada · hoja sin imprimir')
        if (APP) await cerrar(a, { estado: 'hecho', procesado_en: ahora(), error_motivo: a.nota || (r === 'sin_imprimir' ? 'Hoja guardada en PDF sin imprimir (modo sin impresora)' : null) })
      } catch (e) {
        cuenta.error++
        const motivo = corto(e)
        const ruta = await captura(page, a.llamada)
        log(`   ❌ ${motivo}  (captura: ${ruta})`)
        resumen(`${a.llamada}  ERROR  ${motivo}`)
        mon.error(motivo, a.llamada)
        if (APP) await cerrar(a, { estado: 'error', error_motivo: motivo })
        if (/iniciar sesión/i.test(motivo)) break
      }
    }
  } finally {
    await browser.close().catch(() => {})
    if (APP) try { unlinkSync(LOCK) } catch { /* ya no existe */ }
    const fin = `${cuenta.ok} ok${cuenta.sin_imprimir ? ` · ${cuenta.sin_imprimir} sin imprimir` : ''}${cuenta.leida ? ` · ${cuenta.leida} leídas` : ''} · ${cuenta.error} con error${cuenta.tomada ? ` · ${cuenta.tomada} tomadas por otro` : ''}`
    log(`\n✅ Fin: ${fin}`)
    resumen(`--- corrida: ${fin}`)
    mon.fin(fin)
    await mon.flush()
  }
}

main().catch(async (e) => { log(`❌ ${corto(e)}`); resumen(`--- corrida ERROR  ${corto(e)}`); await mon.flush(); process.exitCode = 1 })
