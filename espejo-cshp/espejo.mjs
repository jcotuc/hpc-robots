// espejo.mjs — Robot Espejo CSHP: copia las llamadas de servicio de CSHP (SQL, solo lectura) a Supabase ConsumosCS.
//
//   node --env-file=.env espejo.mjs --diagnostico      prueba CSHP y Supabase. No escribe nada
//   node --env-file=.env espejo.mjs --carga-inicial    copia los últimos CARGA_MESES + todas las abiertas (se puede cortar y retomar)
//   node --env-file=.env espejo.mjs --llamada LLS21-1  actualiza una llamada (WMS o SAP) y la muestra
//   node --env-file=.env espejo.mjs                    sincroniza: cada SYNC_SEG lo que cambió + botón "Actualizar" (lo usa la tarea)
//
// Reglas: en CSHP SOLO lee. Una sola PC en PROD (el candado .sync.lock evita dos corridas en la misma PC).
import { createClient } from '@supabase/supabase-js'
import os from 'node:os'
import { openSync, closeSync, statSync, unlinkSync, utimesSync, readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync } from 'node:fs'
import * as cshp from './cshp-sql.mjs'
import { crearMonitor } from '../shared/monitor.mjs'

const ARGS = process.argv.slice(2)
const arg = (n) => ARGS.includes(n)
const valor = (n) => { const i = ARGS.indexOf(n); return i >= 0 ? ARGS[i + 1] : null }

const SYNC_SEG = Number(process.env.SYNC_SEG || 10)            // cada cuánto busca cambios en CSHP
const REFRESCAR_SEG = Number(process.env.REFRESCAR_SEG || 2)   // cada cuánto atiende el botón "Actualizar"
const DURACION_MIN = Number(process.env.DURACION_MIN || 4.5)   // la tarea lo relanza cada 5 min (se cura solo)
const BARRIDO_MIN = Number(process.env.BARRIDO_MIN || 15)      // barrido de abiertas (cambios sin log)
const BARRIDO_DIAS = Number(process.env.BARRIDO_DIAS || 30)
const CARGA_MESES = Number(valor('--meses') || process.env.CARGA_MESES || 6)
const HORA_INICIO = Number(process.env.HORA_INICIO ?? 6)          // fuera de horario no toca CSHP
const HORA_FIN = Number(process.env.HORA_FIN ?? 21)
const LIMITE_MS = Number(process.env.LIMITE_MS || 5000)          // si buscar cambios tarda más: FRENO
const MAX_SEG = 15 * 60                                          // freno máximo: 1 búsqueda cada 15 min
const PAUSA_LOCAL = '../.pausa-espejo'                           // crear este archivo = apagar el Espejo al instante
const TRASLAPE_SEG = 120                                         // relee 2 min hacia atrás: nada se pierde, el upsert no duplica
const LOTE_CSHP = 400, LOTE_SUPA = 500
const PC = (process.env.ROBOT_PC || os.hostname()).toUpperCase()

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
// Monitor en vivo (kkzo): cada ciclo queda en espejo_ciclos y el dungeon lo grafica; espejo_control = botón Pausar
const kk = process.env.MONITOR_SUPABASE_URL && process.env.MONITOR_SUPABASE_KEY
  ? createClient(process.env.MONITOR_SUPABASE_URL, process.env.MONITOR_SUPABASE_KEY, { auth: { persistSession: false } }) : null
async function registrarCiclo(c) {
  if (!kk) return
  try { await kk.from('espejo_ciclos').insert({ pc: PC, ...c }) } catch {}
}
const MODO_SYNC = !['--validar-precios', '--comparar-costo', '--precio-sku', '--diag-iva', '--diag-articulos', '--articulos', '--diagnostico', '--carga-inicial', '--llamada', '--diag-clientes', '--recompletar-clientes'].some(arg)
const mon = crearMonitor('espejo', { intervaloSeg: 300, activo: MODO_SYNC && process.env.AMBIENTE === 'prod' })

// ---------- bitácora ----------
mkdirSync('logs', { recursive: true })
const hoy = () => new Date().toLocaleDateString('sv-SE')
const log = (t) => { const l = `${new Date().toLocaleTimeString('es-GT', { hour12: false })}  ${t}`; console.log(l); try { appendFileSync(`logs/resumen-${hoy()}.log`, l + '\n') } catch {} }

// ---------- utilidades ----------
const dormir = (ms) => new Promise((r) => setTimeout(r, ms))
const iso = (s) => (s ? `${s}-06:00` : null)                     // hora CSHP (Guatemala) -> timestamptz
const restar = (s, seg) => new Date(new Date(s + 'Z').getTime() - seg * 1000).toISOString().slice(0, 23)
const ahoraGT = () => new Date(Date.now() - 6 * 3600e3).toISOString().slice(0, 23)
const txt = (v) => (v == null ? null : String(v).trim() || null)
const trozos = (a, n) => { const r = []; for (let i = 0; i < a.length; i += n) r.push(a.slice(i, i + n)); return r }
const unicos = (a, k) => [...new Map(a.map((x) => [k(x), x])).values()]

// Código de cliente comercial = Cod_Socio de CSHP (socio SAP: HPC, HPT, HPCN, HPTV, HPR...).
// Diagnóstico 2-dic-2026: coincide 100 % con clientedescuento. El código interno de CSHP (HPCS, Cod_ClienteCS) va en cod_cliente_cs.
const codigoCliente = (r) => txt(r.Cod_Socio)?.toUpperCase() || null
const filaLlamada = (r) => ({
  num_documento: r.Num_Documento, cod_tipo: r.Cod_Tipo ?? null, cod_empresa: txt(r.Cod_Empresa), doc_sap: txt(r.DocSAP),
  fecha: iso(r.Fecha), fecha_reg: iso(r.FechaReg), fecha_recep: iso(r.FechaRecep), fecha_cierre: iso(r.FechaCierre),
  cod_centro: txt(r.Cod_Centro), cod_status: txt(r.Cod_Status), sku: txt(r.SKU), articulo: txt(r.Articulo),
  cantidad: r.Cantidad == null ? null : Number(r.Cantidad), cod_cliente: codigoCliente(r), cod_cliente_cs: txt(r.Cod_ClienteCS), cod_socio: txt(r.Cod_Socio), cliente_nombre: txt(r.ClienteNombre),
  nit: txt(r.NIT), telefono: txt(r.Telefono), origen: txt(r.Origen), tipo_ingreso: txt(r.TipoIngreso), cod_tipologia: txt(r.Cod_Tipologia),
  ubic_tecnico: txt(r.ID_UbicTecnico), reingreso: r.Reingreso == null ? null : ['V', 'TRUE', '1'].includes(String(r.Reingreso).toUpperCase()),
  reclamo_hh: txt(r.ReclamoHH), modo_reparacion: txt(r.ModoReparacion), t_guia_recep: txt(r.TGuiaRecep), guia_recep: txt(r.GuiaRecep),
  t_guia_envio: txt(r.TGuiaEnvio), guia_envio: txt(r.GuiaEnvio), cod_razon_cierre: txt(r.Cod_RazonCierre),
  comentario: txt(r.Comentario), resolucion: txt(r.Resolucion), sincronizado: new Date().toISOString(),
})
const filaLog = (r) => ({
  num_documento: r.Num_Documento, idx: r.Idx, cod_tipo: r.Cod_Tipo ?? null, tipo_log: r.TipoLog ?? null, cod_status: txt(r.Cod_Status),
  fecha: iso(r.Fecha), observaciones: txt(r.Observaciones), usuario: txt(r.ID_Usuario), sincronizado: new Date().toISOString(),
})

async function subir(tabla, filas, conflicto) {
  for (const t of trozos(filas, LOTE_SUPA)) {
    for (let intento = 1; ; intento++) {
      const { error } = await sb.from(tabla).upsert(t, { onConflict: conflicto })
      if (!error) break
      if (intento >= 3) throw new Error(`Supabase ${tabla}: ${error.message}`)
      await dormir(2000 * intento)
    }
  }
}
// Mientras no se corra sql\04_cod_cliente.sql, no manda las columnas nuevas (así la sincronización no se cae)
let colsNuevas = null
async function hayColsNuevas() {
  if (colsNuevas === null) { const { error } = await sb.from('cshp_llamadas').select('cod_socio').limit(1); colsNuevas = !error; if (error) log('AVISO: falta correr sql\\04_cod_cliente.sql (cod_cliente_cs / cod_socio)') }
  return colsNuevas
}
const limpiar = (f) => (colsNuevas ? f : (({ cod_cliente_cs, cod_socio, ...x }) => x)(f))
async function guardar({ llamadas = [], log: lg = [] }) {
  await hayColsNuevas()
  const L = unicos(llamadas.map(filaLlamada).map(limpiar), (x) => x.num_documento)
  const G = unicos(lg.filter((x) => x.Idx != null).map(filaLog), (x) => `${x.num_documento}|${x.idx}`)
  await subir('cshp_llamadas', L, 'num_documento')
  await subir('cshp_llamadas_log', G, 'num_documento,idx')
  return { llamadas: L.length, log: G.length }
}
// claves = filas con Cod_Empresa, Cod_Tipo, Num_Documento (llave primaria de CSHP: búsqueda directa, sin recorrer tablas)
const LOTE_CLAVES = 200   // 3 parámetros por llamada: 600 por consulta (SQL Server acepta ~2100)
async function porDocumentos(claves) {
  let n = { llamadas: 0, log: 0 }
  const u = unicos(claves, (c) => `${c.Cod_Empresa}|${c.Cod_Tipo}|${c.Num_Documento}`)
  for (const t of trozos(u, LOTE_CLAVES)) {
    const r = await guardar(await cshp.llamadasPorClave(t))
    n = { llamadas: n.llamadas + r.llamadas, log: n.log + r.log }
  }
  return n
}
async function subirCatalogos() {
  const { status, centros } = await cshp.catalogos()
  await subir('cshp_status', unicos(status.map((s) => ({ cod_status: txt(s.Cod_Status), nombre: txt(s.Nombre), status: txt(s.Status),
    siguientes: txt(s.SiguientesValid), cod_status_web: txt(s.Cod_StatusWeb), nombre_web: txt(s.NombreWeb) })), (x) => x.cod_status), 'cod_status')
  await subir('cshp_centros', unicos(centros.map((c) => ({ cod_centro: txt(c.Cod_Centro), nombre: txt(c.Nombre), direccion: txt(c.Direccion),
    telefono: txt(c.Telefono), horario: txt(c.Horario) })), (x) => x.cod_centro), 'cod_centro')
  return { status: status.length, centros: centros.length }
}
async function estadoSync(cambios) {
  const { error } = await sb.from('cshp_sync_estado').upsert({ id: 1, ...cambios, pc: PC, actualizado: new Date().toISOString() })
  if (error) log(`ERROR guardando estado: ${error.message}`)
}
async function leerMarca() {
  const { data, error } = await sb.from('cshp_sync_estado').select('marca_log').eq('id', 1).maybeSingle()
  if (error) throw new Error(`Supabase cshp_sync_estado: ${error.message} (¿corriste sql\\01_espejo_cshp.sql?)`)
  return data?.marca_log || null
}

// ---------- modos ----------
async function diagnostico() {
  log('Diagnóstico (no escribe nada)')
  const d = await cshp.diagnostico()
  console.log('\nÍndices en CSHP:'); console.table(d.indices)
  log(`Llamadas WMS repetidas: ${d.dupLlamada} · Log repetido (Num_Documento+Idx, 30 días): ${d.dupLog}`)
  log(`Abiertas en CSHP: ${d.abiertas.n} (la más vieja: ${d.abiertas.desde})`)
  log(`Últimas ${d.sinLog.n} llamadas creadas: ${d.sinLog.sin_log} sin movimiento en el log`)
  log(`Consulta incremental: log ${d.msLog} ms (${d.cambios} llamadas con cambios en 1 min) · nuevas ${d.msReg} ms`)
  const { status, centros } = await cshp.catalogos()
  log(`Catálogos: ${status.length} status, ${centros.length} centros`)
  const { error } = await sb.from('cshp_sync_estado').select('id').limit(1)
  log(error ? `Supabase: ERROR ${error.message}` : 'Supabase: OK, tablas creadas')
  const ms = d.msLog + d.msReg
  log(ms > 300 ? `Sin índices por fecha (${ms} ms por ciclo): usa SYNC_SEG=60 hasta que TI cree sql\\indices-para-TI.sql` : 'Con índices: puedes bajar SYNC_SEG a 10.')
}

async function cargaInicial() {
  const h = new Date().getHours()
  if (h >= 6 && h < 20 && !arg('--forzar')) {
    log('Carga inicial BLOQUEADA en horario de taller (6:00-20:00): es la parte pesada. Córrela de noche o usa --forzar.')
    return
  }
  const archivo = 'carga.json'
  const prog = existsSync(archivo) ? JSON.parse(readFileSync(archivo, 'utf8')) : null
  const desde = prog?.desde || (() => { const d = new Date(); d.setMonth(d.getMonth() - CARGA_MESES); d.setDate(1); return d.toISOString().slice(0, 10) + 'T00:00:00.000' })()
  const marca = prog?.marca || await cshp.marcaLogActual()          // lo de después de esta marca lo toma la sincronización
  let cursor = prog?.cursor || null
  const guardarProg = (c) => writeFileSync(archivo, JSON.stringify({ desde, marca, cursor: c }, null, 2))
  log(`Carga inicial desde ${desde.slice(0, 10)} (${CARGA_MESES} meses) · marca del log ${marca}${cursor ? ` · retomando en ${cursor.slice(0, 10)}` : ''}`)

  const c = await subirCatalogos(); log(`Catálogos: ${c.status} status, ${c.centros} centros`)
  if (!cursor) {
    const viejas = await cshp.abiertasAntesDe(desde)
    const n = await porDocumentos(viejas)
    log(`Abiertas anteriores a ${desde.slice(0, 10)}: ${n.llamadas} llamadas, ${n.log} movimientos`)
    cursor = desde; guardarProg(cursor)
  }
  let total = { llamadas: 0, log: 0 }
  const fin = ahoraGT()
  while (cursor < fin) {
    const sig = new Date(new Date(cursor + 'Z').getTime() + 7 * 86400e3).toISOString().slice(0, 23)
    const t0 = Date.now()
    const n = await guardar(await cshp.rango(cursor, sig))
    total = { llamadas: total.llamadas + n.llamadas, log: total.log + n.log }
    log(`  ${cursor.slice(0, 10)} → ${sig.slice(0, 10)}: ${n.llamadas} llamadas, ${n.log} movimientos (${((Date.now() - t0) / 1000).toFixed(1)} s)`)
    cursor = sig; guardarProg(cursor)
    await dormir(5000)   // respiro para CSHP entre semanas
  }
  await estadoSync({ marca_log: marca, ultima_sync: new Date().toISOString(), error: null })
  try { unlinkSync(archivo) } catch {}
  log(`--- Carga inicial terminada: ${total.llamadas} llamadas, ${total.log} movimientos. Ya puedes programar la tarea.`)
}

async function todos(tabla, cols) {
  const out = []
  for (let i = 0; ; i += 1000) {
    const { data, error } = await sb.from(tabla).select(cols).range(i, i + 999)
    if (error) throw new Error(`${tabla}: ${error.message}`)
    out.push(...data); if (data.length < 1000) break
  }
  return out
}

async function diagClientes() {
  log('Diagnóstico de cod_cliente (no escribe nada)')
  const { ejemplo, recientes, columnas } = await cshp.diagClientes()
  console.log('\nLLS21-569520 en CSHP:'); console.table(ejemplo)
  console.log('Columnas tipo socio/SAP en CSHP:'); console.table(columnas)
  const muestra = await sb.from('clientedescuento').select('*').limit(1)
  if (muestra.error) throw new Error('clientedescuento: ' + muestra.error.message)
  const cols = Object.keys(muestra.data[0] || {}); log(`clientedescuento columnas: ${cols.join(', ')}`)
  const conNit = cols.includes('nit')
  const desc = await todos('clientedescuento', conNit ? 'cod_cliente, nit' : 'cod_cliente')
  const codigos = new Set(desc.map((d) => String(d.cod_cliente || '').trim().toUpperCase()))
  const nits = new Set(conNit ? desc.map((d) => String(d.nit || '').replace(/[^0-9A-Z]/gi, '').toUpperCase()).filter(Boolean) : [])
  const U = (v) => String(v || '').trim().toUpperCase()
  const n = recientes.length, pct = (k) => `${k} (${((k * 100) / Math.max(1, n)).toFixed(1)} %)`
  const pref = (v) => (U(v) ? U(v).replace(/\d.*$/, '') || '(numérico)' : '(vacío)')
  const cuenta = (f) => Object.entries(recientes.reduce((a, r) => ((a[f(r)] = (a[f(r)] || 0) + 1), a), {})).sort((a, b) => b[1] - a[1]).slice(0, 8)
  log(`Llamadas últimos 30 días: ${n} · clientedescuento: ${codigos.size} códigos`)
  log(`Prefijos Cod_Socio: ${cuenta((r) => pref(r.Cod_Socio)).map(([k, v]) => `${k}=${v}`).join(' · ')}`)
  log(`Prefijos Cod_ClienteCS: ${cuenta((r) => pref(r.Cod_ClienteCS)).map(([k, v]) => `${k}=${v}`).join(' · ')}`)
  log(`Coinciden con clientedescuento → Cod_Socio: ${pct(recientes.filter((r) => codigos.has(U(r.Cod_Socio))).length)}`)
  log(`                               → Cod_ClienteCS: ${pct(recientes.filter((r) => codigos.has(U(r.Cod_ClienteCS))).length)}`)
  log(`                               → Cod_ClienteCS con HPCS→HPC: ${pct(recientes.filter((r) => codigos.has(U(r.Cod_ClienteCS).replace(/^HPCS/, 'HPC'))).length)}`)
  log(`                               → regla nueva (Cod_Socio): ${pct(recientes.filter((r) => codigos.has(codigoCliente(r) || '')).length)}`)
  if (conNit) log(`                               → por NIT: ${pct(recientes.filter((r) => nits.has(String(r.NIT || '').replace(/[^0-9A-Z]/gi, '').toUpperCase())).length)}`)
  log(`Sin código de cliente: ${pct(recientes.filter((r) => !codigoCliente(r)).length)}`)
}

// Completa cod_cliente / cod_cliente_cs / cod_socio en lo ya copiado: abiertas primero, luego el resto
async function recompletarClientes() {
  const h = new Date().getHours()
  if (h >= 6 && h < 20 && !arg('--forzar')) { log('Recompletar BLOQUEADO en horario de taller (6:00-20:00). Córrelo de noche o usa --forzar.'); return }
  const d = new Date(); d.setMonth(d.getMonth() - CARGA_MESES); d.setDate(1)
  const filas = await cshp.codigosCliente(d.toISOString().slice(0, 10) + 'T00:00:00.000')   // 1 recorrido, solo 4 columnas
  const ya = new Set((await todos('cshp_llamadas', 'num_documento')).map((x) => x.num_documento))
  const lista = filas.filter((r) => ya.has(r.Num_Documento))
    .sort((a, b) => (a.Cod_Status === '-1') - (b.Cod_Status === '-1'))           // abiertas primero
    .map((r) => ({ num_documento: r.Num_Documento, cod_cliente: codigoCliente(r), cod_cliente_cs: txt(r.Cod_ClienteCS), cod_socio: txt(r.Cod_Socio) }))
  if (!(await hayColsNuevas())) { log('ERROR: corre primero sql\\04_cod_cliente.sql'); return }
  log(`Recompletar: ${lista.length} llamadas (${lista.filter((x) => x.cod_cliente).length} con código de cliente)`)
  let hechas = 0
  for (const t of trozos(lista, LOTE_SUPA)) { await subir('cshp_llamadas', t, 'num_documento'); hechas += t.length; if (hechas % 10000 < LOTE_SUPA) log(`  ${hechas}/${lista.length}`) }
  log(`--- Recompletar terminado: ${hechas} llamadas`)
}

// ---------- Catálogos completos: Tbl_Articulo, Tbl_ListaPrecios, TblDet_ListaPrecios ----------
// clave = llave primaria de CSHP; algunas columnas útiles aparte (si existen); el resto tal cual en datos (jsonb)
const CATALOGOS = [
  { cshp: 'Tbl_Articulo',     supa: 'cshp_articulos',      extra: ['sku', 'nombre'],      llave: ['SKU'] },
  { cshp: 'Tbl_ListaPrecios', supa: 'cshp_listas_precios', extra: ['cod_lista', 'nombre'], llave: ['Cod_Lista'] },   // CSHP no tiene PK: se fija aquí
]
// Precios: TblDet_ListaPrecios va aparte (2.6 M filas): solo precio > 0, listas de PRECIOS_LISTAS (.env, vacío = todas)
// y solo se suben los que cambiaron contra la copia local precios-cache.json (la primera vez sube todo)
const PRECIOS_LISTAS = String(process.env.PRECIOS_LISTAS || '').split(',').map((x) => x.trim()).filter(Boolean)
async function subirPrecios() {
  const filas = await cshp.precios(PRECIOS_LISTAS)
  const CACHE = 'precios-cache.json'
  const antes = existsSync(CACHE) ? new Map(Object.entries(JSON.parse(readFileSync(CACHE, 'utf8')))) : new Map()
  const ahora = new Map()
  const cambios = []
  for (const r of filas) {
    const clave = `${r.Cod_Lista}|${String(r.SKU).trim()}`
    const firma = `${Number(r.Precio)}|${r.Cod_Moneda ?? ''}|${r.Factor ?? ''}`
    ahora.set(clave, firma)
    if (antes.get(clave) !== firma) cambios.push({ clave, cod_lista: Number(r.Cod_Lista), sku: String(r.SKU).trim(), precio: Number(r.Precio),
      cod_moneda: txt(r.Cod_Moneda), factor: r.Factor == null ? null : Number(r.Factor), sincronizado: new Date().toISOString() })
  }
  const quitar = [...antes.keys()].filter((k) => !ahora.has(k))   // precio pasó a 0 o se quitó de la lista
  await subir('cshp_listas_precios_det', cambios, 'clave')
  for (const t of trozos(quitar, 300)) await sb.from('cshp_listas_precios_det').delete().in('clave', t)
  writeFileSync(CACHE, JSON.stringify(Object.fromEntries(ahora)))
  log(`Precios: ${ahora.size} vigentes (listas ${PRECIOS_LISTAS.join(',') || 'todas'}) · ${cambios.length} nuevos/cambiados · ${quitar.length} quitados`)
}
const campo = (r, nombre) => { const k = Object.keys(r).find((x) => x.toLowerCase() === nombre); return k ? r[k] : null }
async function subirCatalogo(c) {
  const meta = await cshp.tablaMeta(c.cshp)
  const pk = c.llave || (meta.pk.length ? meta.pk : meta.columnas.slice(0, 1).map((x) => x.col))
  const filas = await cshp.tablaFilas(c.cshp, meta.columnas)
  const L = unicos(filas.map((r) => {
    const f = { clave: pk.map((k) => String(r[k] ?? '').trim()).join('|'), datos: r, sincronizado: new Date().toISOString() }
    for (const e of c.extra) { const v = campo(r, e); f[e] = e === 'precio' ? (v == null ? null : Number(v)) : txt(v) }
    return f
  }), (x) => x.clave)
  await subir(c.supa, L, 'clave')
  log(`${c.cshp}: ${L.length} copiados a ${c.supa} (llave ${pk.join('+')})`)
  return L.length
}
async function subirArticulos() { for (const c of CATALOGOS) await subirCatalogo(c); await subirPrecios() }

// Compara un SKU: listas de CSHP vs la tabla cotizador (Power BI, precios CON IVA) en ConsumosCS
async function precioSku(sku) {
  sku = String(sku || '').trim()
  if (!sku) return log('Uso: --precio-sku 15679')
  const listas = (await cshp.preciosDeSku(sku)).filter((r) => Number(r.Precio) > 0)
  // cotizador: se busca la columna del SKU sin adivinar el nombre
  const m = await sb.from('cotizador').select('*').limit(1)
  if (m.error) return log('cotizador: ' + m.error.message)
  const cols = Object.keys(m.data[0] || {})
  const colSku = cols.find((c) => /^sku$/i.test(c)) || cols.find((c) => /sku|codigo|cod_art|articulo/i.test(c))
  const { data: cot } = colSku ? await sb.from('cotizador').select('*').eq(colSku, sku) : { data: [] }
  console.log(`\n=== CSHP · SKU ${sku}: listas con precio ===`)
  console.table(listas.map((r) => ({ lista: `${r.Cod_Lista} ${r.Lista}`, precio: Number(r.Precio), 'x 1.12': +(Number(r.Precio) * 1.12).toFixed(2), '÷ 1.12': +(Number(r.Precio) / 1.12).toFixed(2) })))
  console.log(`\n=== Power BI (tabla cotizador, columna ${colSku || '?'}) ===`)
  if (!cot?.length) return log(`SKU ${sku} no está en cotizador`)
  console.table(cot)
  // cruce: qué valor numérico del cotizador coincide con qué lista (tal cual, x1.12 o ÷1.12)
  const cerca = (a, b) => Math.abs(a - b) <= Math.max(0.02, b * 0.001)
  const hallazgos = []
  for (const [col, v] of Object.entries(cot[0])) {
    const n = Number(v); if (!Number.isFinite(n) || n <= 0 || typeof v === 'boolean' || col === colSku) continue
    for (const r of listas) {
      const p = Number(r.Precio)
      if (cerca(n, p)) hallazgos.push({ cotizador: `${col} = ${n}`, cshp: `${r.Cod_Lista} ${r.Lista} = ${p}`, relacion: 'IGUAL (la lista trae IVA)' })
      else if (cerca(n, p * 1.12)) hallazgos.push({ cotizador: `${col} = ${n}`, cshp: `${r.Cod_Lista} ${r.Lista} = ${p}`, relacion: 'cotizador = lista x 1.12 (la lista está SIN IVA)' })
      else if (cerca(n * 1.12, p)) hallazgos.push({ cotizador: `${col} = ${n}`, cshp: `${r.Cod_Lista} ${r.Lista} = ${p}`, relacion: 'lista = cotizador x 1.12' })
    }
  }
  console.log('\n=== Coincidencias ==='); hallazgos.length ? console.table(hallazgos) : log('Ningún valor del cotizador coincide con una lista (ni tal cual ni con IVA)')
}

// Costo de Power BI (cotizador.costo, con IVA?) vs Último Costo (5) y Costo Promedio (10) de CSHP, en TODOS los SKU
async function compararCosto() {
  log('Comparando costo de Power BI vs CSHP (no escribe nada)')
  const cot = (await todos('cotizador', 'sku, costo')).filter((r) => Number(r.costo) > 0)
  const cs = await cshp.costosCshp()
  const lista = { 5: new Map(), 10: new Map() }
  for (const r of cs) lista[r.Cod_Lista].set(String(r.SKU).trim(), Number(r.Precio))
  const cerca = (a, b, tol = 0.005) => Math.abs(a - b) <= Math.max(0.02, b * tol)
  const res = []
  for (const [cod, nombre] of [[5, 'Ultimo Costo'], [10, 'Costo Promedio Actual']]) {
    let n = 0, igual = 0, x112 = 0; const razones = []
    for (const r of cot) {
      const v = lista[cod].get(String(r.sku).trim()); if (!v) continue
      const c = Number(r.costo); n++
      if (cerca(c, v)) igual++; else if (cerca(c, v * 1.12)) x112++
      razones.push(c / v)
    }
    razones.sort((a, b) => a - b)
    const mediana = razones.length ? razones[Math.floor(razones.length / 2)] : null
    res.push({ lista: `${cod} ${nombre}`, skus_comparados: n, 'igual (±0.5%)': `${((igual * 100) / Math.max(1, n)).toFixed(1)} %`,
      'x 1.12 (±0.5%)': `${((x112 * 100) / Math.max(1, n)).toFixed(1)} %`, 'mediana costo_BI ÷ lista': mediana?.toFixed(4) })
  }
  console.table(res)
  const sku = '15679', c = cot.find((r) => String(r.sku) === sku)
  if (c) console.log(`SKU ${sku}: BI costo ${c.costo} · Último Costo ${lista[5].get(sku)} (x1.12 = ${(lista[5].get(sku) * 1.12).toFixed(2)}) · Costo Promedio ${lista[10].get(sku)} (x1.12 = ${(lista[10].get(sku) * 1.12).toFixed(2)})`)
}

// Validación de precios: CSHP (crudo) vs Supabase, x1.12, y conteos por lista (detecta faltantes o duplicados)
async function validarPrecios(lista) {
  const skus = String(lista || '13472,15679').split(',').map((x) => x.trim()).filter(Boolean)
  const L = PRECIOS_LISTAS.length ? PRECIOS_LISTAS : ['2', '3', '5', '6', '31']
  const crudos = await cshp.preciosCrudos(skus, L)
  const { data: supa, error } = await sb.from('cshp_listas_precios_det').select('clave, cod_lista, sku, precio').in('sku', skus)
  if (error) return log('Supabase: ' + error.message)
  const m = new Map((supa || []).map((r) => [`${r.cod_lista}|${r.sku}`, Number(r.precio)]))
  console.log('\n=== Por SKU: CSHP crudo vs Supabase ===')
  console.table(crudos.map((r) => { const k = `${r.Cod_Lista}|${String(r.SKU).trim()}`, c = Number(r.Precio), s = m.get(k)
    return { sku: r.SKU, lista: r.Cod_Lista, cshp_crudo: c, supabase: s ?? '(falta)', igual: s != null && Math.abs(s - c) < 0.0001 ? 'SI' : 'NO', 'crudo x 1.12': +(c * 1.12).toFixed(2) } }))
  console.log('\n=== Conteo por lista (precio > 0): CSHP vs Supabase ===')
  const filas = []
  for (const r of await cshp.conteoPorLista(L)) {
    const { count } = await sb.from('cshp_listas_precios_det').select('clave', { count: 'exact', head: true }).eq('cod_lista', r.Cod_Lista)
    filas.push({ lista: r.Cod_Lista, cshp: r.n, supabase: count, ok: r.n === count ? 'SI' : 'NO' })
  }
  console.table(filas)
  log('La llave de cshp_listas_precios_det es clave = "Cod_Lista|SKU" (primary key): no puede haber duplicados; si supabase = cshp, cuadra exacto.')
}

async function diagIva() {
  log('Diagnóstico de IVA en listas de precios (no escribe nada)')
  const { redondez, cobrado, razones } = await cshp.diagIva()
  console.log('\n1) Redondez por lista: si "tal cual" es alto → la lista YA TRAE IVA; si "x1.12" es alto → está SIN IVA')
  console.table(redondez)
  console.log('\n2) Precio cobrado en llamadas (últimos 30 días) ÷ lista Sugerido: ~1.00 = mismo precio · ~1.12 = la lista está sin IVA y se cobró con IVA')
  console.table(razones)
  console.log('\nMuestra:'); console.table(cobrado)
}

async function diagArticulos() {
  log('Diagnóstico de catálogos (no escribe nada)')
  for (const c of CATALOGOS) {
    const meta = await cshp.tablaMeta(c.cshp)
    console.log(`\n=== ${c.cshp} → ${c.supa} ===`); console.table(meta.columnas)
    log(`${c.cshp}: llave ${meta.pk.join(', ') || '(sin PK)'} · ${meta.total} filas · columnas aparte: ${c.extra.map((e) => (meta.columnas.some((x) => x.col.toLowerCase() === e) ? e : e + ' (NO EXISTE)')).join(', ')}`)
    console.table(await cshp.tablaFilas(c.cshp, meta.columnas, 3))
    const { error } = await sb.from(c.supa).select('clave').limit(1)
    log(error ? `Supabase: falta la tabla ${c.supa} (sql\\05_articulos.sql)` : `Supabase: ${c.supa} OK`)
  }
  console.log('\n=== TblDet_ListaPrecios por lista (solo se copian precios > 0) ===')
  const res = await cshp.preciosResumen(); console.table(res)
  const total = res.reduce((a, r) => a + (PRECIOS_LISTAS.length && !PRECIOS_LISTAS.includes(String(r.Cod_Lista)) ? 0 : r.con_precio), 0)
  log(`Se copiarían ${total} precios (PRECIOS_LISTAS=${PRECIOS_LISTAS.join(',') || 'todas'})`)
}

async function unaLlamada(texto) {
  const claves = await cshp.buscarLlamadas([texto.trim().toUpperCase()])
  if (!claves.length) return log(`${texto}: no existe en CSHP`)
  const docs = claves.map((x) => x.Num_Documento)
  const n = await porDocumentos(claves)
  const { data } = await sb.from('cshp_llamadas').select('num_documento, doc_sap, cod_centro, cod_status, articulo, fecha, fecha_cierre').in('num_documento', docs)
  console.table(data); log(`${texto}: actualizada (${n.log} movimientos)`)
}

// Botón "Actualizar" de la app
async function atenderRefrescos() {
  const { data, error } = await sb.from('cshp_refrescar').select('id, llamada').is('atendido', null).order('creado').limit(20)
  if (error || !data?.length) return 0
  const textos = [...new Set(data.map((x) => String(x.llamada).trim().toUpperCase()).filter(Boolean))]
  const claves = await cshp.buscarLlamadas(textos)
  const docs = claves.map((x) => x.Num_Documento)
  if (claves.length) await porDocumentos(claves)
  const encontrados = new Set(docs)
  const { data: filas } = docs.length ? await sb.from('cshp_llamadas').select('num_documento, doc_sap').in('num_documento', docs) : { data: [] }
  const existe = (t) => encontrados.has(t) || (filas || []).some((f) => f.doc_sap === t)
  for (const r of data) {
    const t = String(r.llamada).trim().toUpperCase()
    await sb.from('cshp_refrescar').update({ atendido: new Date().toISOString(), resultado: existe(t) ? 'ok' : 'no existe en CSHP' }).eq('id', r.id)
  }
  log(`Actualizar a pedido: ${data.length} solicitud(es), ${docs.length} llamada(s)`)
  return data.length
}

// Interruptor: archivo hpc-robots\.pausa-espejo (local) o cshp_sync_estado.pausado = true (desde Supabase / el Jefe)
async function pausado() {
  if (existsSync(PAUSA_LOCAL)) { log('PAUSADO por archivo .pausa-espejo'); return true }
  const { data, error } = await sb.from('cshp_sync_estado').select('pausado').eq('id', 1).maybeSingle()
  if (error && /pausado/.test(error.message)) { log('ERROR: falta correr sql\\03_contramedidas.sql'); return true }
  if (data?.pausado) { log('PAUSADO desde Supabase (cshp_sync_estado.pausado)'); return true }
  if (kk) {
    const c = await kk.from('espejo_control').select('pausado, motivo').eq('id', 1).maybeSingle()
    if (c.data?.pausado) { log(`PAUSADO desde el dungeon: ${c.data.motivo || ''}`); return true }
  }
  return false
}

async function sincronizar() {
  const LOCK = '.sync.lock'
  try { closeSync(openSync(LOCK, 'wx')) } catch {
    try { if (Date.now() - statSync(LOCK).mtimeMs < 2 * 60000) { console.log('OMITIDA corrida: otra sigue viva'); return } unlinkSync(LOCK); closeSync(openSync(LOCK, 'wx')) } catch { return }
  }
  const soltar = () => { try { unlinkSync(LOCK) } catch {} }
  process.on('exit', soltar)
  const termina = Date.now() + DURACION_MIN * 60000
  const hora = new Date().getHours()
  if (hora < HORA_INICIO || hora >= HORA_FIN) { console.log(`Fuera de horario (${HORA_INICIO}-${HORA_FIN} h): no toca CSHP`); return }
  if (await pausado()) return
  let marca = await leerMarca()
  if (!marca) { log('ERROR: no hay marca. Corre primero --carga-inicial'); mon.error('Falta carga inicial'); return }
  const local = existsSync('estado.json') ? JSON.parse(readFileSync('estado.json', 'utf8')) : {}
  let total = 0, errores = 0, proxSync = 0, proxRefresco = 0, lentos = 0, paso = '', sinRed = false
  let intervalo = Math.max(SYNC_SEG, local.intervalo || SYNC_SEG)   // el freno se recuerda entre corridas
  mon.trabajando(null, 'Sincronizando CSHP → Supabase')
  if (kk) { try { await kk.from('espejo_ciclos').delete().lt('creado', new Date(Date.now() - 3 * 86400e3).toISOString()) } catch {} }

  while (Date.now() < termina) {
    try { utimesSync(LOCK, new Date(), new Date()) } catch {}
    try {
      if (Date.now() >= proxRefresco) { proxRefresco = Date.now() + REFRESCAR_SEG * 1000; paso = 'botón Actualizar'; await atenderRefrescos() }
      if (Date.now() >= proxSync) {
        if (await pausado()) break
        proxSync = Date.now() + intervalo * 1000
        const desde = restar(marca, TRASLAPE_SEG)
        const t0 = Date.now()
        paso = 'buscar cambios (log)'; const cambios = await cshp.cambiosLog(desde)
        paso = 'buscar llamadas nuevas'; const nuevas = await cshp.nuevasLlamadas(desde)
        const ms = Date.now() - t0
        // FRENO: si CSHP responde lento, el robot se aleja (duplica el intervalo); si se normaliza, vuelve poco a poco
        if (ms > LIMITE_MS) {
          lentos++; intervalo = Math.min(MAX_SEG, intervalo * 2)
          log(`FRENO: buscar cambios tardó ${ms} ms (límite ${LIMITE_MS}). Ahora cada ${intervalo} s`)
          await registrarCiclo({ ms, llamadas: 0, intervalo_seg: intervalo, freno: true, error: lentos >= 3 ? 'Pausado por lentitud' : null })
          if (lentos >= 3) { await estadoSync({ error: `Pausado por lentitud de CSHP (${ms} ms)`, ms_ultimo: ms }); mon.error(`CSHP lento (${ms} ms): Espejo en pausa`); local.intervalo = intervalo; writeFileSync('estado.json', JSON.stringify(local)); break }
        } else { lentos = 0; if (intervalo > SYNC_SEG) intervalo = Math.max(SYNC_SEG, Math.floor(intervalo / 2)) }
        local.intervalo = intervalo
        const docs = [...cambios, ...nuevas]
        if (docs.length) {
          paso = 'traer llamadas'; const t1 = Date.now(); const n = await porDocumentos(docs)
          if (Date.now() - t1 > 5000) log(`  (traer ${docs.length} llamadas tardó ${Date.now() - t1} ms)`)
          total += n.llamadas
          const maxF = cambios.reduce((m, x) => (x.Fecha > m ? x.Fecha : m), marca)
          if (maxF > marca) marca = maxF
        }
        // barrido de abiertas y catálogos (cambios de cabecera que no dejan log)
        if (lentos === 0 && (!local.barrido || Date.now() - local.barrido > BARRIDO_MIN * 60000)) {
          paso = 'repaso de abiertas'; const ab = await cshp.abiertasDesde(restar(ahoraGT(), BARRIDO_DIAS * 86400))
          // solo sube las que de verdad cambiaron (no despierta Realtime ni escribe miles de filas iguales)
          const CAMPOS = ['cod_cliente', 'doc_sap', 'cod_status', 'cod_centro', 'ubic_tecnico', 'guia_recep', 'guia_envio', 'fecha_cierre', 'cod_razon_cierre', 'resolucion', 'sku']
          const igual = (a, b) => (a == null || a === '' ? null : String(a)) === (b == null || b === '' ? null : String(b))
          let cambiadas = 0
          await hayColsNuevas()
          for (const t of trozos(unicos(ab.map(filaLlamada).map(limpiar), (x) => x.num_documento), 300)) {
            const { data: hay } = await sb.from('cshp_llamadas').select(['num_documento', ...CAMPOS].join(',')).in('num_documento', t.map((x) => x.num_documento))
            const m = new Map((hay || []).map((x) => [x.num_documento, x]))
            const sube = t.filter((x) => { const y = m.get(x.num_documento); return !y || CAMPOS.some((c) => c === 'fecha_cierre'
              ? (x[c] ? new Date(x[c]).getTime() : null) !== (y[c] ? new Date(y[c]).getTime() : null) : !igual(x[c], y[c])) })
            if (sube.length) { await subir('cshp_llamadas', sube, 'num_documento'); cambiadas += sube.length }
          }
          local.barrido = Date.now(); writeFileSync('estado.json', JSON.stringify(local))
          log(`Barrido de abiertas: ${ab.length} revisadas, ${cambiadas} con cambios`)
        }
        // artículos: 1 vez cada ARTICULOS_HORAS (catálogo, cambia poco). Si falla no detiene la sincronización
        if (lentos === 0 && new Date().getHours() < 8 && (!local.articulos || Date.now() - local.articulos > 20 * 3600e3)) {   // 1 vez al día, temprano (6-8 h)
          paso = 'artículos'
          try { await subirArticulos(); local.articulos = Date.now(); writeFileSync('estado.json', JSON.stringify(local)) }
          catch (e) { log(`AVISO catálogos: ${String(e?.message || e).split('\n')[0]}`); local.articulos = Date.now() - 19 * 3600e3 }
        }
        if (!local.catalogos || Date.now() - local.catalogos > 3600e3) {
          await subirCatalogos(); local.catalogos = Date.now(); writeFileSync('estado.json', JSON.stringify(local))
        }
        await estadoSync({ marca_log: marca, ultima_sync: new Date().toISOString(), error: null, ms_ultimo: ms, intervalo_seg: intervalo })
        log(`ciclo ${ms} ms · ${docs.length} llamadas · cada ${intervalo} s`)
        if (ms <= LIMITE_MS) await registrarCiclo({ ms, llamadas: docs.length, intervalo_seg: intervalo })
        mon.trabajando(null, `Ciclo ${ms} ms · ${docs.length} llamadas · cada ${intervalo} s`)
        errores = 0
      }
    } catch (e) {
      const msg = String(e?.message || e).split('\n')[0]
      // Sin red de HPC (VPN apagada, fuera de la oficina): no es falla de CSHP. Se avisa una vez y espera la siguiente corrida.
      if (/No existe el servidor|not found or not accessible|Named Pipes Provider|Login timeout|ConnectionOpen/i.test(msg)) {
        log('SIN RED HPC: no se llega a SRVHPCDB01 (¿VPN desconectada o fuera de la red?). Reintenta en la siguiente corrida.')
        await estadoSync({ error: 'Sin red HPC / VPN: no se llega a SRVHPCDB01' })
        await registrarCiclo({ ms: null, llamadas: 0, intervalo_seg: null, error: 'Sin red HPC / VPN' })
        mon.revisar(null, 'Sin conexión a CSHP (VPN / red HPC)')
        sinRed = true
        break
      }
      errores++
      log(`ERROR (${errores}) en ${paso || '?'}: ${msg}`)
      await estadoSync({ error: msg.slice(0, 300) })
      await registrarCiclo({ ms: null, llamadas: 0, intervalo_seg: null, error: msg.slice(0, 200) })
      if (errores >= 3) { mon.error(`CSHP/Supabase: ${msg}`); log('--- ERROR: 3 fallas seguidas, el Espejo se detiene hasta la siguiente corrida'); break }
      await cshp.cerrar(); await dormir(Math.min(30000, 5000 * errores))
    }
    await dormir(500)
  }
  if (sinRed) { log('--- Sin red HPC: corrida omitida'); return }
  const det = `${total} llamadas actualizadas en ${DURACION_MIN} min`
  log(`--- ${errores ? `ERROR al cerrar: ${det}` : det}`)
  if (!errores) mon.fin(det)
}

// ---------- arranque ----------
try {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('Falta SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY en .env')
  if (arg('--diagnostico')) await diagnostico()
  else if (arg('--carga-inicial')) await cargaInicial()
  else if (arg('--llamada')) await unaLlamada(valor('--llamada') || '')
  else if (arg('--diag-clientes')) await diagClientes()
  else if (arg('--diag-articulos')) await diagArticulos()
  else if (arg('--diag-iva')) await diagIva()
  else if (arg('--precio-sku')) await precioSku(valor('--precio-sku'))
  else if (arg('--comparar-costo')) await compararCosto()
  else if (arg('--validar-precios')) await validarPrecios(valor('--validar-precios'))
  else if (arg('--articulos')) await subirArticulos()
  else if (arg('--recompletar-clientes')) await recompletarClientes()
  else await sincronizar()
} catch (e) {
  log(`ERROR: ${e?.message || e}`)
  if (MODO_SYNC) mon.error(e)
  process.exitCode = 1
} finally {
  await cshp.cerrar()
  await mon.flush()
}
