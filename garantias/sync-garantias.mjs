/**
 * Robot de garantías manuales (NDC) → CSHP.
 * Toma de garantias_manuales (Supabase kkzo) las NDC con sync_status = 'pending',
 * crea la llamada en CSHP (Logística, Cliente SAP, HPCS016, Garantía Herr Manual)
 * y la pasa a "TLS - NC Autorizada". Se corre A MANO (no tiene tarea programada).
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
 *   4. Si falla DESPUÉS de dar Aceptar en CSHP no reintenta solo (podría crear
 *      una segunda llamada): queda en needs_review para revisarlo en CSHP.
 */
import { chromium } from 'playwright'
import { createClient } from '@supabase/supabase-js'
import { crearMonitor } from '../shared/monitor.mjs'
import { mkdirSync, openSync, writeSync, closeSync, readFileSync, unlinkSync, statSync } from 'node:fs'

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
const VISIBLE = process.argv.includes('--visible') || /^false$/i.test(process.env.SYNC_HEADLESS || '')
const SOLO_LISTAR = process.argv.includes('--solo-listar')
const MAX = Number(process.env.MAX_GARANTIAS || 50)
const SOLO = String(arg('--solo') || process.env.SOLO_GARANTIAS || process.env.SYNC_ONLY || '')
  .split(/[,\s]+/).map((x) => x.trim()).filter(Boolean).map(Number)
const ES_PROD = !/tallerqa/i.test(BASE)

if (SOLO.some((n) => !Number.isInteger(n) || n <= 0)) { console.error(`❌ --solo inválido: "${SOLO.join(',')}"`); process.exit(1) }
if (!USUARIO || !PASSWORD || !SUPA_KEY) { console.error('❌ Faltan datos en .env (CSHP_USUARIO, CSHP_PASSWORD, SUPABASE_*_KEY). Corre setup.cmd'); process.exit(1) }

const supabase = createClient(SUPA_URL, SUPA_KEY, { auth: { persistSession: false } })
const mon = crearMonitor('garantias', { intervaloSeg: 1800, activo: ES_PROD })   // manual: sin horario fijo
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

// ─── Supabase ────────────────────────────────────────────────────────────────
async function actualizar(id, campos) {
  const { error } = await supabase.from('garantias_manuales').update({ ...campos, last_sync_attempt_at: ahora() }).eq('id', id)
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

// ─── CSHP ────────────────────────────────────────────────────────────────────
const enLogin = (page) => /Login|BloqSeguridad/i.test(page.url())

async function asegurarSesion(page) {
  await page.goto(`${BASE}/LLamadasServ.aspx`, { waitUntil: 'domcontentloaded' }).catch(() => {})
  if (!enLogin(page)) { console.log('✅ Sesión activa'); return }
  console.log('🔐 Iniciando sesión…')
  await page.goto(`${BASE}/Login.aspx`, { waitUntil: 'domcontentloaded' }).catch(() => {})
  await page.locator('input[type="text"]').first().fill(USUARIO)
  await page.locator('input[type="password"]').first().fill(PASSWORD)
  await page.locator('input[type="image"], input[type="submit"], button[type="submit"]').first().click()
  await page.waitForLoadState('networkidle')
  if (enLogin(page)) throw new Error('No se pudo iniciar sesión en CSHP')
  console.log('✅ Sesión iniciada')
}

const leer = async (page, sel) => {
  const el = page.locator(sel)
  const v = await el.inputValue().catch(() => null)
  return String(v ?? (await el.innerText().catch(() => '')) ?? '').trim()
}

/** Llena y guarda la llamada. Devuelve { numero } o lanza Error con .despuesDeAceptar = true si falló tras guardar. */
async function crearLlamada(page, t) {
  await page.goto(`${BASE}/LLamadasServ.aspx`, { waitUntil: 'domcontentloaded' })
  await page.locator('#FrmLLamadasServ_CmdNueva').click()
  await page.waitForSelector('#FrmLLamadasServ_TxtCliente', { state: 'visible', timeout: 15_000 })

  // Número antes de guardar: en una llamada nueva debe estar vacío
  const numeroAntes = await leer(page, '#FrmLLamadasServ_TxtCodigo')
  if (numeroAntes) throw new Error(`El formulario nuevo ya trae el Número "${numeroAntes}" — no se guarda nada`)

  await page.locator('#FrmLLamadasServ_OpOrigen_0').check();      await page.waitForLoadState('networkidle')   // Llamada Logística
  await page.locator('#FrmLLamadasServ_OpTipoIngreso_0').check(); await page.waitForLoadState('networkidle')   // Cliente SAP

  const cliente = page.locator('#FrmLLamadasServ_TxtCliente')
  await cliente.click(); await cliente.fill(''); await cliente.type(t.codigo_cliente); await cliente.press('Tab')
  await page.waitForLoadState('networkidle')

  await page.locator('#FrmLLamadasServ_CmbCentro').selectOption(CENTRO)   // después del lookup del cliente (puede cambiarlo)
  await page.waitForLoadState('networkidle')
  const centro = await page.locator('#FrmLLamadasServ_CmbCentro').inputValue()
  if (centro !== CENTRO) throw new Error(`Centro incorrecto: esperado ${CENTRO}, quedó ${centro}`)

  const sku = page.locator('#FrmLLamadasServ_TxtSKU')
  await sku.click(); await sku.fill(''); await sku.type(String(t.sku_reportado))

  // Cantidad: el campo a veces conserva su "1" y queda "11" → verificar y reintentar
  const cant = String(t.cantidad_sku), txt = page.locator('#FrmLLamadasServ_TxtCantidad')
  let quedo = ''
  for (let i = 1; i <= 3; i++) {
    await txt.click(); await txt.press('Control+A'); await txt.press('Delete'); await txt.fill(''); await txt.type(cant)
    quedo = await txt.inputValue()
    if (quedo === cant) break
  }
  if (quedo !== cant) throw new Error(`Cantidad incorrecta: esperado ${cant}, quedó ${quedo}`)

  await page.locator('#FrmLLamadasServ_CmbTipologia').selectOption({ label: 'Garantía Herr Manual' })
  await page.locator('#FrmLLamadasServ_OpModo_0').check()   // Garantía
  await page.locator('#FrmLLamadasServ_TxtComentario').fill([t.descripcion_problema, t.descripcion_sku].filter(Boolean).join('\n'))

  // ── Guardar ── (desde aquí la llamada pudo haberse creado: no reintentar solo)
  await page.evaluate(() => document.querySelector('#FrmLLamadasServ_CmdAceptar')?.click())
  await page.waitForLoadState('networkidle')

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

  // Verificación: la pantalla debe mostrar ESTA llamada (mismo cliente y SKU que el ticket)
  const clientePant = (await leer(page, '#FrmLLamadasServ_TxtCliente')).toUpperCase()
  const skuPant = await leer(page, '#FrmLLamadasServ_TxtSKU')
  if (!/^LL[A-Z]?\d+-\d+$/i.test(numero)) throw fallaN(`Número con formato raro: "${numero}"`)
  if (numero === numeroAntes) throw fallaN(`El Número no cambió al guardar (${numero})`)
  if (/^HP/i.test(clientePant) && clientePant !== String(t.codigo_cliente).toUpperCase()) throw fallaN(`${numero}: en pantalla cliente ${clientePant}, ticket ${t.codigo_cliente}`)
  if (/^\d+$/.test(skuPant) && skuPant !== String(t.sku_reportado)) throw fallaN(`${numero}: en pantalla SKU ${skuPant}, ticket ${t.sku_reportado}`)
  return { numero }
}

async function cambiarANC(page) {
  await page.evaluate(() => document.querySelector('#FrmLLamadasServ_CmdCambiarStatus')?.click())
  await page.waitForSelector('#FrmLLamadasServ_CmbStatusN', { state: 'visible', timeout: 10_000 })
  await page.locator('#FrmLLamadasServ_CmbStatusN').selectOption({ label: 'TLS - NC Autorizada' })
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => { const d = document.querySelector('#FrmLLamadasServ_DivStatus'); if (d) d.scrollTop = d.scrollHeight })
  await page.locator('#FrmLLamadasServ_CmdAceptarCambio').click()
  await page.waitForLoadState('networkidle')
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
  const page = await (await browser.newContext()).newPage()
  let ok = 0, revisar = 0
  try {
    await asegurarSesion(page)
    for (const t of tickets) {
      const tag = `#${t.correlativo} ${t.codigo_cliente} SKU ${t.sku_reportado}`
      tocados.add(t.id)
      console.log(`\n⏳ ${tag}`)
      mon.trabajando(null, `NDC ${tag}`)
      let numero = null
      try {
        ;({ numero } = await crearLlamada(page, t))
        const usado = await numeroYaUsado(numero, t.id)
        if (usado.length) throw Object.assign(new Error(`${numero} ya lo tiene la solicitud #${usado.join(', #')}`), { despuesDeAceptar: true })

        const e1 = await actualizar(t.id, { sync_status: 'synced', synced_at: ahora(), external_id: numero })
        if (e1) {   // la llamada existe en CSHP pero no quedó guardada: NUNCA reintentar
          console.error(`⚠️ ${tag}: ${numero} creada en CSHP pero no se guardó en Supabase (${e1.message})`)
          await actualizar(t.id, { sync_status: 'needs_review', external_id: numero })
          revisar++; mon.revisar(numero, `garantia_ndc · ${tag} · creada pero no se guardó en Supabase`); continue
        }
        console.log(`✅ ${tag} → ${numero}`)
        try {
          await cambiarANC(page)
          await actualizar(t.id, { sync_status: 'status_updated' })
          console.log('   ✅ TLS - NC Autorizada')
          ok++; mon.ok(numero, `garantia_ndc · ${tag} · NC autorizada`)
        } catch (e) {
          console.warn(`   ⚠️ No se pudo pasar a NC Autorizada (queda "Llamada creada"): ${e.message}`)
          await page.screenshot({ path: `capturas/status-${t.correlativo}.png` }).catch(() => {})
          revisar++; mon.revisar(numero, `garantia_ndc · ${tag} · falta pasar a NC Autorizada`)
        }
      } catch (e) {
        await page.screenshot({ path: `capturas/error-${t.correlativo}.png` }).catch(() => {})
        if (e.duplicado) {
          await actualizar(t.id, { sync_status: 'duplicated' })
          console.error(`❌ ${tag}: CSHP dice que ya existe — ${e.message}`)
          revisar++; mon.revisar(null, `garantia_ndc · ${tag} · CSHP: ya existe`)
        } else if (e.despuesDeAceptar) {
          // Pudo crearse en CSHP: no se guarda el número y no se reintenta solo
          await actualizar(t.id, { sync_status: 'needs_review', ...(numero || e.numero ? { external_id_anterior: numero || e.numero } : {}) })
          console.error(`🛑 ${tag}: REVISAR EN CSHP antes de reintentar — ${e.message}`)
          revisar++; mon.revisar(numero, `garantia_ndc · ${tag} · revisar en CSHP: ${e.message}`)
        } else {
          const intentos = (t.sync_retries ?? 0) + 1
          await actualizar(t.id, { sync_status: intentos >= 3 ? 'cancelled' : 'pending', sync_retries: intentos })
          console.error(`❌ ${tag}: intento ${intentos}/3 (no se guardó nada en CSHP) — ${e.message}`)
          revisar++; mon.revisar(null, `garantia_ndc · ${tag} · intento ${intentos}/3: ${e.message}`)
        }
      }
    }
  } finally {
    await liberar().catch(() => {})
    await browser.close()
  }
  console.log(`\n🏁 Listo: ${ok} NC autorizada(s)${revisar ? ` · ${revisar} a revisar` : ''}`)
  mon.fin(`${ok} NDC sincronizada(s)${revisar ? ` · ${revisar} a revisar` : ''}`)
}

if (!tomarCandado()) process.exit(0)
try { await main() }
catch (e) { console.error('❌', e?.message || e); mon.error(e); process.exitCode = 1 }
finally { soltarCandado(); await mon.flush() }
