// cotizador.mjs — Robot Cotizador: sube los Excel de Team BI (SharePoint vía OneDrive) a Supabase ConsumosCS.
//   Insumo Cotizador.xlsx                  -> public.cotizador         (SKUs, precios, existencias)
//   Insumo Cotizador_ClienteDescuento.xlsx -> public.clientedescuento  (clientes y su descuento)
//   Insumo Numero Llamada-Guia.xlsx        -> public.llamadaguia       (llamada, DocSAP y guía de recepción)
//
//   node --env-file=.env cotizador.mjs              sincroniza los archivos que cambiaron (lo usa la tarea)
//   node --env-file=.env cotizador.mjs --prueba     lee los Excel y dice qué haría. No escribe nada
//   node --env-file=.env cotizador.mjs --completo   ignora las fotos anteriores y sube todo
//
// BI sobrescribe los archivos. La tarea corre cada 30 min: si un archivo no cambió, no hace nada con él.
// Solo manda filas nuevas/cambiadas. Las que ya no vienen -> en_reporte = false (no se borran).
// Cada fuente es independiente: si una falla, la otra sigue.
import ExcelJS from 'exceljs'
import { createClient } from '@supabase/supabase-js'
import { createHash } from 'node:crypto'
import { existsSync, statSync, copyFileSync, readFileSync, writeFileSync, mkdirSync, appendFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { crearMonitor } from '../shared/monitor.mjs'

const ARGS = process.argv.slice(2)
const PRUEBA = ARGS.includes('--prueba')
const COMPLETO = ARGS.includes('--completo')
const EXCEL = (process.env.EXCEL_RUTA || '').trim()
const EXCEL_CLIENTES = (process.env.EXCEL_CLIENTES_RUTA || '').trim()
  || (EXCEL ? join(dirname(EXCEL), 'Insumo Cotizador_ClienteDescuento.xlsx') : '')
const EXCEL_GUIAS = (process.env.EXCEL_GUIAS_RUTA || '').trim()
  || (EXCEL ? join(dirname(EXCEL), 'Insumo Numero Llamada-Guia.xlsx') : '')
const ESPERA_SEG = Number(process.env.ESPERA_SEG || 180)   // no leer si BI lo modificó hace menos de 3 min
const VIEJO_HORAS = Number(process.env.VIEJO_HORAS || 30)  // si BI no lo actualiza en este tiempo -> error (el Jefe avisa)
const LOTE = 1000

// ---------- bitácora ----------
mkdirSync('logs', { recursive: true })
const hoy = () => new Date().toLocaleDateString('sv-SE')
const log = (t) => { const l = `${new Date().toLocaleTimeString('es-GT', { hour12: false })}  ${t}`; console.log(l); try { appendFileSync(`logs/resumen-${hoy()}.log`, l + '\n') } catch {} }
const mon = crearMonitor('cotizador', { intervaloSeg: 1800, activo: !PRUEBA && process.env.AMBIENTE === 'prod' })
const dormir = (ms) => new Promise((r) => setTimeout(r, ms))
const trozos = (a, n) => { const r = []; for (let i = 0; i < a.length; i += n) r.push(a.slice(i, i + n)); return r }
const fechaCorta = (ms) => new Date(ms).toLocaleString('es-GT', { timeZone: 'America/Guatemala', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })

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
const fecha = (v) => { const x = crudo(v); if (x == null) return null; const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(x).trim()); return m ? m[1] : null }
const entero = (v) => { const n = numero(v); return n == null ? 0 : Math.trunc(n) }

// ---------- fuentes ----------
// estado/foto: archivos locales (no van a git). cotizador conserva sus nombres originales.
const FUENTES = [
  {
    id: 'cotizador', ruta: EXCEL, tabla: 'cotizador', llave: 'sku', estado: 'estado.json', foto: 'foto.json',
    columnas: ['SKU', 'Producto', 'Familia', 'Descontinuado', 'Costo', 'PrecioCanal', 'PrecioMinimo', 'PrecioCemaco', 'DescuentoHH', 'Ctd_Disponible', 'Ctd_Despachable'],
    fila: (c) => {
      const sku = texto(c('SKU'))
      if (!sku) return null
      return {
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
      }
    },
  },
  {
    id: 'clientedescuento', ruta: EXCEL_CLIENTES, tabla: 'clientedescuento', llave: 'cod_cliente',
    estado: 'estado-clientedescuento.json', foto: 'foto-clientedescuento.json',
    columnas: ['Cod_Cliente', 'Cliente', 'TipoCliente', 'DescuentoTotal'],
    fila: (c) => {
      const cod = texto(c('Cod_Cliente'))                // tal cual viene de SAP (hay códigos como "HPT012563.")
      if (!cod) return null
      return {
        cod_cliente: cod,
        cliente: texto(c('Cliente')),
        tipo_cliente: texto(c('TipoCliente')),
        descuento_total: numero(c('DescuentoTotal')) ?? 0,   // fracción: 0.025 = 2.5 %
      }
    },
  },
  {
    id: 'llamadaguia', ruta: EXCEL_GUIAS, tabla: 'llamadaguia', llave: 'num_documento',
    estado: 'estado-llamadaguia.json', foto: 'foto-llamadaguia.json',
    columnas: ['Num_Documento', 'Fecha', 'DocSAP', 'GuiaRecepcion', 'numGuia', 'guiaCorta', 'referencia01', 'referencia02'],
    fila: (c) => {
      const num = texto(c('Num_Documento'))
      if (!num) return null
      return {
        num_documento: num.toUpperCase(),
        fecha: fecha(c('Fecha')),
        doc_sap: texto(c('DocSAP')),
        guia_recepcion: texto(c('GuiaRecepcion')),
        num_guia: texto(c('numGuia')),
        guia_corta: texto(c('guiaCorta')),
        referencia01: texto(c('referencia01')),
        referencia02: texto(c('referencia02')),
      }
    },
  },
]

async function leerExcel(f) {
  // copia temporal: no choca con OneDrive ni con alguien que lo tenga abierto
  const copia = join(tmpdir(), `cotizador-${f.id}-${process.pid}.xlsx`)
  copyFileSync(f.ruta, copia)
  const wb = new ExcelJS.Workbook()
  try { await wb.xlsx.readFile(copia) } finally { try { unlinkSync(copia) } catch {} }
  const ws = wb.worksheets[0]
  const enc = {}
  ws.getRow(1).eachCell((c, i) => { const t = texto(c.value); if (t) enc[t] = i })
  const faltan = f.columnas.filter((k) => !enc[k])
  if (faltan.length) throw new Error(`${f.id}: el Excel cambió de estructura, faltan columnas: ${faltan.join(', ')}`)

  const filas = new Map()
  ws.eachRow((row, n) => {
    if (n === 1) return
    const r = f.fila((k) => row.getCell(enc[k]).value)
    if (r) filas.set(r[f.llave], { ...r, en_reporte: true })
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

let sb = null
const supa = () => (sb ??= createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } }))

/** Sincroniza una fuente. Devuelve el resumen o lanza error */
async function sincronizar(f) {
  if (!f.ruta) throw new Error(`${f.id}: falta la ruta del Excel en .env`)
  if (!existsSync(f.ruta)) throw new Error(`${f.id}: no encuentro el Excel (¿OneDrive corriendo y la carpeta sincronizada?): ${f.ruta}`)

  const mtime = statSync(f.ruta).mtimeMs
  const estado = leerJson(f.estado, {})
  if (!COMPLETO && !PRUEBA && estado.mtime === mtime) { log(`--- ${f.id}: sin cambios en el Excel`); return { mtime, sinCambios: true } }
  if (!PRUEBA && Date.now() - mtime < ESPERA_SEG * 1000) { log(`--- ${f.id}: Excel recién modificado, se procesa en la próxima corrida`); return { mtime, sinCambios: true } }

  mon.trabajando(null, `Leyendo Excel ${f.id}`)
  const t0 = Date.now()
  const filas = await leerExcel(f)
  const fechaReporte = new Date(mtime).toISOString()
  const actual = {}
  for (const [k, r] of filas) actual[k] = huella(r)
  const previa = COMPLETO ? {} : leerJson(f.foto, {})

  const cambiados = [...filas.values()].filter((r) => previa[r[f.llave]] !== actual[r[f.llave]]).map((r) => ({ ...r, fecha_reporte: fechaReporte }))
  const nuevos = cambiados.filter((r) => !(r[f.llave] in previa)).length
  const salieron = Object.keys(previa).filter((k) => !(k in actual))
  log(`${f.id}: Excel ${filas.size} filas (${((Date.now() - t0) / 1000).toFixed(1)} s) | nuevos ${nuevos} | cambiados ${cambiados.length - nuevos} | salieron ${salieron.length}`)
  if (PRUEBA) return { mtime }

  let ok = true, msg = 'ok'
  try {
    let n = 0
    for (const t of trozos(cambiados, LOTE)) {
      await conReintento(() => supa().from(f.tabla).upsert(t, { onConflict: f.llave }), `upsert ${f.tabla}`)
      n += t.length
      mon.trabajando(null, `Subiendo ${f.id} ${n}/${cambiados.length}`)
    }
    for (const t of trozos(salieron, 200)) {
      await conReintento(() => supa().from(f.tabla).update({ en_reporte: false }).in(f.llave, t), `marcar salieron ${f.tabla}`)
    }
    // la foto y la marca se guardan SOLO si todo salió bien (si falla, la próxima corrida reintenta)
    writeFileSync(f.foto, JSON.stringify(actual))
    writeFileSync(f.estado, JSON.stringify({ mtime, fechaReporte, corrida: new Date().toISOString() }))
    log(`OK ${f.id}: ${nuevos} nuevos, ${cambiados.length - nuevos} cambiados, ${salieron.length} salieron`)
    mon.ok(null, `${f.id}: ${cambiados.length} filas actualizadas`)
  } catch (e) {
    ok = false; msg = String(e.message || e).slice(0, 500)
  }
  await supa().from('cotizador_sync_log').insert({
    fuente: f.id, fecha_reporte: fechaReporte, filas_excel: filas.size, insertados: nuevos,
    actualizados: cambiados.length - nuevos, salieron: salieron.length, ok, mensaje: msg,
  }).then(() => {}, () => {})
  if (!ok) throw new Error(msg)
  return { mtime }
}

const detalles = []
for (const f of FUENTES) {
  try {
    const r = await sincronizar(f)
    const horas = (Date.now() - r.mtime) / 3600e3
    if (!PRUEBA && horas > VIEJO_HORAS) {
      const m = `${f.id}: Excel de BI sin actualizar desde ${fechaCorta(r.mtime)} (${Math.floor(horas)} h). Revisar la tarea de BI o que OneDrive esté sincronizando`
      log(`ERROR ${m}`); mon.error(m)
    }
    detalles.push(`${f.id} ${fechaCorta(r.mtime)}`)
  } catch (e) {
    log(`ERROR ${e.message}`)
    mon.error(e.message)
    process.exitCode = 1
  }
}
if (PRUEBA) log('--- PRUEBA: no se escribió nada')
mon.fin(detalles.length ? `Al día · Excel de BI: ${detalles.join(' · ')}` : 'Sin datos')
await mon.flush()
