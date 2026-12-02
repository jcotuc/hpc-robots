// cotizador.mjs — Robot Cotizador: sube "Insumo Cotizador.xlsx" (Team BI, SharePoint vía OneDrive) a Supabase ConsumosCS.
//
//   node --env-file=.env cotizador.mjs              sincroniza si el Excel cambió (lo usa la tarea)
//   node --env-file=.env cotizador.mjs --prueba     lee el Excel y dice qué haría. No escribe nada
//   node --env-file=.env cotizador.mjs --completo   ignora la foto anterior y sube todo
//
// BI sobrescribe el archivo (hoy 6:30 am). La tarea corre cada 30 min: si no cambió, sale sin hacer nada.
// Solo manda SKUs nuevos/cambiados. Los que ya no vienen -> en_reporte = false (no se borran).
import ExcelJS from 'exceljs'
import { createClient } from '@supabase/supabase-js'
import { createHash } from 'node:crypto'
import { existsSync, statSync, copyFileSync, readFileSync, writeFileSync, mkdirSync, appendFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crearMonitor } from '../shared/monitor.mjs'

const ARGS = process.argv.slice(2)
const PRUEBA = ARGS.includes('--prueba')
const COMPLETO = ARGS.includes('--completo')
const EXCEL = (process.env.EXCEL_RUTA || '').trim()
const ESPERA_SEG = Number(process.env.ESPERA_SEG || 180)   // no leer si BI lo modificó hace menos de 3 min
const LOTE = 1000
const F_ESTADO = 'estado.json', F_FOTO = 'foto.json'

const COLUMNAS = {
  SKU: 'sku', Producto: 'producto', Familia: 'familia', Descontinuado: 'descontinuado', Costo: 'costo',
  PrecioCanal: 'precio_canal', PrecioMinimo: 'precio_minimo', PrecioCemaco: 'precio_cemaco',
  DescuentoHH: 'descuento_hh', Ctd_Disponible: 'ctd_disponible', Ctd_Despachable: 'ctd_despachable',
}

// ---------- bitácora ----------
mkdirSync('logs', { recursive: true })
const hoy = () => new Date().toLocaleDateString('sv-SE')
const log = (t) => { const l = `${new Date().toLocaleTimeString('es-GT', { hour12: false })}  ${t}`; console.log(l); try { appendFileSync(`logs/resumen-${hoy()}.log`, l + '\n') } catch {} }
const mon = crearMonitor('cotizador', { intervaloSeg: 1800, activo: !PRUEBA && process.env.AMBIENTE === 'prod' })
const dormir = (ms) => new Promise((r) => setTimeout(r, ms))
const trozos = (a, n) => { const r = []; for (let i = 0; i < a.length; i += n) r.push(a.slice(i, i + n)); return r }

// ---------- valores de celda ----------
const crudo = (v) => {
  if (v == null) return null
  if (typeof v === 'object') {
    if ('result' in v) return v.result ?? null                         // fórmula
    if (Array.isArray(v.richText)) return v.richText.map((x) => x.text).join('')
    if ('text' in v) return v.text
    if (v instanceof Date) return v.toISOString()
  }
  return v
}
const texto = (v) => { const x = crudo(v); if (x == null) return null; const s = String(x).trim(); return s === '' ? null : s }
const numero = (v) => { const x = crudo(v); if (x == null || x === '') return null; const n = Number(x); return Number.isFinite(n) ? Math.round(n * 1e4) / 1e4 : null }
const entero = (v) => { const n = numero(v); return n == null ? 0 : Math.trunc(n) }

async function leerExcel(ruta) {
  // copia temporal: no choca con OneDrive ni con alguien que lo tenga abierto
  const copia = join(tmpdir(), `cotizador-${process.pid}.xlsx`)
  copyFileSync(ruta, copia)
  const wb = new ExcelJS.Workbook()
  try { await wb.xlsx.readFile(copia) } finally { try { unlinkSync(copia) } catch {} }
  const ws = wb.worksheets[0]
  const enc = {}
  ws.getRow(1).eachCell((c, i) => { const t = texto(c.value); if (t) enc[t] = i })
  const faltan = Object.keys(COLUMNAS).filter((k) => !enc[k])
  if (faltan.length) throw new Error(`El Excel cambió de estructura, faltan columnas: ${faltan.join(', ')}`)

  const filas = new Map()
  ws.eachRow((row, n) => {
    if (n === 1) return
    const c = (k) => row.getCell(enc[k]).value
    const sku = texto(c('SKU'))
    if (!sku) return
    filas.set(sku, {
      sku,
      producto: texto(c('Producto')) || '',
      familia: texto(c('Familia')),
      descontinuado: (texto(c('Descontinuado')) || '').toLowerCase() === 'descontinuado',
      costo: numero(c('Costo')) ?? 0,
      precio_canal: numero(c('PrecioCanal')),
      precio_minimo: numero(c('PrecioMinimo')),
      precio_cemaco: numero(c('PrecioCemaco')),
      descuento_hh: texto(c('DescuentoHH')),          // tal cual viene (Y/N)
      ctd_disponible: entero(c('Ctd_Disponible')),
      ctd_despachable: entero(c('Ctd_Despachable')),
      en_reporte: true,
    })
  })
  return filas
}

const huella = (r) => createHash('md5').update(JSON.stringify(r)).digest('hex')
const leerJson = (f, d) => { try { return JSON.parse(readFileSync(f, 'utf8')) } catch { return d } }

async function conReintento(fn, que) {
  for (let i = 1; ; i++) {
    const { error } = await fn()
    if (!error) return
    if (i >= 3) throw new Error(`Supabase ${que}: ${error.message}`)
    await dormir(2000 * i)
  }
}

async function main() {
  if (!EXCEL) throw new Error('Falta EXCEL_RUTA en .env')
  if (!existsSync(EXCEL)) throw new Error(`No encuentro el Excel (¿OneDrive corriendo y la carpeta sincronizada?): ${EXCEL}`)

  const mtime = statSync(EXCEL).mtimeMs
  const estado = leerJson(F_ESTADO, {})
  if (!COMPLETO && !PRUEBA && estado.mtime === mtime) { log('--- Sin cambios en el Excel'); return }
  if (!PRUEBA && Date.now() - mtime < ESPERA_SEG * 1000) { log('--- Excel recién modificado, se procesa en la próxima corrida'); return }

  mon.trabajando(null, 'Leyendo Excel del cotizador')
  const t0 = Date.now()
  const filas = await leerExcel(EXCEL)
  const fechaReporte = new Date(mtime).toISOString()
  const actual = {}
  for (const [sku, r] of filas) actual[sku] = huella(r)
  const previa = COMPLETO ? {} : leerJson(F_FOTO, {})

  const cambiados = [...filas.values()].filter((r) => previa[r.sku] !== actual[r.sku]).map((r) => ({ ...r, fecha_reporte: fechaReporte }))
  const nuevos = cambiados.filter((r) => !(r.sku in previa)).length
  const salieron = Object.keys(previa).filter((s) => !(s in actual))
  log(`Excel ${filas.size} SKUs (${((Date.now() - t0) / 1000).toFixed(1)} s) | nuevos ${nuevos} | cambiados ${cambiados.length - nuevos} | salieron ${salieron.length}`)
  if (PRUEBA) { log('--- PRUEBA: no se escribió nada'); return }

  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
  let ok = true, msg = 'ok'
  try {
    let n = 0
    for (const t of trozos(cambiados, LOTE)) {
      await conReintento(() => sb.from('cotizador').upsert(t, { onConflict: 'sku' }), 'upsert cotizador')
      n += t.length
      mon.trabajando(null, `Subiendo cotizador ${n}/${cambiados.length}`)
    }
    for (const t of trozos(salieron, 200)) {
      await conReintento(() => sb.from('cotizador').update({ en_reporte: false }).in('sku', t), 'marcar salieron')
    }
    // la foto y la marca se guardan SOLO si todo salió bien (si falla, la próxima corrida reintenta)
    writeFileSync(F_FOTO, JSON.stringify(actual))
    writeFileSync(F_ESTADO, JSON.stringify({ mtime, fechaReporte, corrida: new Date().toISOString() }))
    log(`OK cotizador: ${nuevos} nuevos, ${cambiados.length - nuevos} cambiados, ${salieron.length} salieron`)
    mon.ok(null, `Cotizador: ${cambiados.length} SKUs actualizados`)
  } catch (e) {
    ok = false; msg = String(e.message || e).slice(0, 500)
    log(`ERROR ${msg}`)
    mon.error(msg)
  }
  await sb.from('cotizador_sync_log').insert({
    fecha_reporte: fechaReporte, filas_excel: filas.size, insertados: nuevos,
    actualizados: cambiados.length - nuevos, salieron: salieron.length, ok, mensaje: msg,
  }).then(() => {}, () => {})
  if (!ok) process.exitCode = 1
}

try {
  await main()
  mon.fin('Cotizador al día')
} catch (e) {
  log(`ERROR ${e.message}`)
  mon.error(e.message)
  process.exitCode = 1
}
await mon.flush()
