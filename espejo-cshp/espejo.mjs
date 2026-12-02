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
const MODO_SYNC = !arg('--diagnostico') && !arg('--carga-inicial') && !arg('--llamada')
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

const filaLlamada = (r) => ({
  num_documento: r.Num_Documento, cod_tipo: r.Cod_Tipo ?? null, cod_empresa: txt(r.Cod_Empresa), doc_sap: txt(r.DocSAP),
  fecha: iso(r.Fecha), fecha_reg: iso(r.FechaReg), fecha_recep: iso(r.FechaRecep), fecha_cierre: iso(r.FechaCierre),
  cod_centro: txt(r.Cod_Centro), cod_status: txt(r.Cod_Status), sku: txt(r.SKU), articulo: txt(r.Articulo),
  cantidad: r.Cantidad == null ? null : Number(r.Cantidad), cod_cliente: txt(r.Cod_ClienteCS), cliente_nombre: txt(r.ClienteNombre),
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
async function guardar({ llamadas = [], log: lg = [] }) {
  const L = unicos(llamadas.map(filaLlamada), (x) => x.num_documento)
  const G = unicos(lg.filter((x) => x.Idx != null).map(filaLog), (x) => `${x.num_documento}|${x.idx}`)
  await subir('cshp_llamadas', L, 'num_documento')
  await subir('cshp_llamadas_log', G, 'num_documento,idx')
  return { llamadas: L.length, log: G.length }
}
async function porDocumentos(docs) {
  let n = { llamadas: 0, log: 0 }
  for (const t of trozos([...new Set(docs)], LOTE_CSHP)) {
    const r = await guardar(await cshp.llamadasPorDocumento(t))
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
    const docs = viejas.map((x) => x.Num_Documento)
    const n = await porDocumentos(docs)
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

async function unaLlamada(texto) {
  const docs = await cshp.buscarLlamadas([texto.trim().toUpperCase()])
  if (!docs.length) return log(`${texto}: no existe en CSHP`)
  const n = await porDocumentos(docs)
  const { data } = await sb.from('cshp_llamadas').select('num_documento, doc_sap, cod_centro, cod_status, articulo, fecha, fecha_cierre').in('num_documento', docs)
  console.table(data); log(`${texto}: actualizada (${n.log} movimientos)`)
}

// Botón "Actualizar" de la app
async function atenderRefrescos() {
  const { data, error } = await sb.from('cshp_refrescar').select('id, llamada').is('atendido', null).order('creado').limit(20)
  if (error || !data?.length) return 0
  const textos = [...new Set(data.map((x) => String(x.llamada).trim().toUpperCase()).filter(Boolean))]
  const docs = await cshp.buscarLlamadas(textos)
  if (docs.length) await porDocumentos(docs)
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
  let total = 0, errores = 0, proxSync = 0, proxRefresco = 0, lentos = 0
  let intervalo = Math.max(SYNC_SEG, local.intervalo || SYNC_SEG)   // el freno se recuerda entre corridas
  mon.trabajando(null, 'Sincronizando CSHP → Supabase')
  if (kk) { try { await kk.from('espejo_ciclos').delete().lt('creado', new Date(Date.now() - 3 * 86400e3).toISOString()) } catch {} }

  while (Date.now() < termina) {
    try { utimesSync(LOCK, new Date(), new Date()) } catch {}
    try {
      if (Date.now() >= proxRefresco) { proxRefresco = Date.now() + REFRESCAR_SEG * 1000; await atenderRefrescos() }
      if (Date.now() >= proxSync) {
        if (await pausado()) break
        proxSync = Date.now() + intervalo * 1000
        const desde = restar(marca, TRASLAPE_SEG)
        const t0 = Date.now()
        const cambios = await cshp.cambiosLog(desde)
        const nuevas = await cshp.nuevasLlamadas(desde)
        const ms = Date.now() - t0
        // FRENO: si CSHP responde lento, el robot se aleja (duplica el intervalo); si se normaliza, vuelve poco a poco
        if (ms > LIMITE_MS) {
          lentos++; intervalo = Math.min(MAX_SEG, intervalo * 2)
          log(`FRENO: buscar cambios tardó ${ms} ms (límite ${LIMITE_MS}). Ahora cada ${intervalo} s`)
          await registrarCiclo({ ms, llamadas: 0, intervalo_seg: intervalo, freno: true, error: lentos >= 3 ? 'Pausado por lentitud' : null })
          if (lentos >= 3) { await estadoSync({ error: `Pausado por lentitud de CSHP (${ms} ms)`, ms_ultimo: ms }); mon.error(`CSHP lento (${ms} ms): Espejo en pausa`); local.intervalo = intervalo; writeFileSync('estado.json', JSON.stringify(local)); break }
        } else { lentos = 0; if (intervalo > SYNC_SEG) intervalo = Math.max(SYNC_SEG, Math.floor(intervalo / 2)) }
        local.intervalo = intervalo
        const docs = [...cambios.map((x) => x.Num_Documento), ...nuevas.map((x) => x.Num_Documento)]
        if (docs.length) {
          const n = await porDocumentos(docs)
          total += n.llamadas
          const maxF = cambios.reduce((m, x) => (x.Fecha > m ? x.Fecha : m), marca)
          if (maxF > marca) marca = maxF
        }
        // barrido de abiertas y catálogos (cambios de cabecera que no dejan log)
        if (lentos === 0 && (!local.barrido || Date.now() - local.barrido > BARRIDO_MIN * 60000)) {
          const ab = await cshp.abiertasDesde(restar(ahoraGT(), BARRIDO_DIAS * 86400))
          // solo sube las que de verdad cambiaron (no despierta Realtime ni escribe miles de filas iguales)
          const CAMPOS = ['doc_sap', 'cod_status', 'cod_centro', 'ubic_tecnico', 'guia_recep', 'guia_envio', 'fecha_cierre', 'cod_razon_cierre', 'resolucion', 'sku']
          const igual = (a, b) => (a == null || a === '' ? null : String(a)) === (b == null || b === '' ? null : String(b))
          let cambiadas = 0
          for (const t of trozos(unicos(ab.map(filaLlamada), (x) => x.num_documento), 300)) {
            const { data: hay } = await sb.from('cshp_llamadas').select(['num_documento', ...CAMPOS].join(',')).in('num_documento', t.map((x) => x.num_documento))
            const m = new Map((hay || []).map((x) => [x.num_documento, x]))
            const sube = t.filter((x) => { const y = m.get(x.num_documento); return !y || CAMPOS.some((c) => c === 'fecha_cierre'
              ? (x[c] ? new Date(x[c]).getTime() : null) !== (y[c] ? new Date(y[c]).getTime() : null) : !igual(x[c], y[c])) })
            if (sube.length) { await subir('cshp_llamadas', sube, 'num_documento'); cambiadas += sube.length }
          }
          local.barrido = Date.now(); writeFileSync('estado.json', JSON.stringify(local))
          log(`Barrido de abiertas: ${ab.length} revisadas, ${cambiadas} con cambios`)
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
      errores++
      const msg = String(e?.message || e).split('\n')[0]
      log(`ERROR (${errores}): ${msg}`)
      await estadoSync({ error: msg.slice(0, 300) })
      await registrarCiclo({ ms: null, llamadas: 0, intervalo_seg: null, error: msg.slice(0, 200) })
      if (errores >= 3) { mon.error(`CSHP/Supabase: ${msg}`); log('--- ERROR: 3 fallas seguidas, el Espejo se detiene hasta la siguiente corrida'); break }
      await cshp.cerrar(); await dormir(Math.min(30000, 5000 * errores))
    }
    await dormir(500)
  }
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
  else await sincronizar()
} catch (e) {
  log(`ERROR: ${e?.message || e}`)
  if (MODO_SYNC) mon.error(e)
  process.exitCode = 1
} finally {
  await cshp.cerrar()
  await mon.flush()
}
