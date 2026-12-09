/**
 * Monitor en vivo del Espejo CSHP: deja esta ventana abierta y cada ciclo aparece solo,
 * con cuánto tardó CSHP en contestar (ms) y los totales del día.
 *   npm.cmd run vivo     o doble clic en monitor.cmd
 * Ctrl+C cierra este monitor. Cerrarlo NO detiene el robot.
 */
import { readFileSync, existsSync } from 'node:fs'

const LIMITE_MS = 5000      // igual que el robot: arriba de esto FRENA
const ALERTA_MS = 3000      // ámbar
const fechaGT = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guatemala' })
const C = { verde: '\x1b[32m', amarillo: '\x1b[33m', rojo: '\x1b[31m', gris: '\x1b[90m', cian: '\x1b[36m', negrita: '\x1b[1m', fin: '\x1b[0m' }

// intervalo del .env (para saber cuándo preocuparse si no hay ciclos)
const env = existsSync('.env') ? readFileSync('.env', 'utf8') : ''
const SYNC_SEG = Number((/^SYNC_SEG=(\d+)/m.exec(env) || [])[1] || 300)
const H_INI = Number((/^HORA_INICIO=(\d+)/m.exec(env) || [])[1] || 6)
const H_FIN = Number((/^HORA_FIN=(\d+)/m.exec(env) || [])[1] || 21)
function enHorario() {
  const a = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Guatemala' }))
  const h = a.getHours() + a.getMinutes() / 60
  return h >= H_INI && h < H_FIN
}

const msDe = (l) => { const m = /ciclo (\d+) ms/.exec(l) || /tardó (\d+) ms/.exec(l); return m ? +m[1] : null }
const colorMs = (ms) => (ms > LIMITE_MS ? C.rojo : ms > ALERTA_MS ? C.amarillo : C.verde)
const barra = (ms) => { const n = Math.min(25, Math.round(ms / 250)); return '█'.repeat(n) + '░'.repeat(Math.max(0, 20 - n)) }

function pintar(l) {
  const ms = msDe(l)
  if (/FRENO/.test(l)) return `${C.rojo}${C.negrita}! ${l}${C.fin}`
  if (/SIN RED HPC/.test(l)) return `${C.amarillo}⚡ ${l}${C.fin}`
  if (/PAUSADO|Pausado/.test(l)) return `${C.amarillo}${C.negrita}⏸ ${l}${C.fin}`
  if (/ERROR/.test(l)) return `${C.rojo}x ${l}${C.fin}`
  if (ms != null && /ciclo/.test(l)) return `${colorMs(ms)}● ${l}  ${barra(ms)}${C.fin}`
  if (/Actualizar a pedido/.test(l)) return `${C.cian}↻ ${l}${C.fin}`
  if (/Barrido/.test(l)) return `${C.gris}· ${l}${C.fin}`
  if (/^.{8}\s+---/.test(l)) return `${C.negrita}= ${l}${C.fin}`
  if (/OMITIDA|Fuera de horario/.test(l)) return `${C.gris}· ${l}${C.fin}`
  return `  ${l}`
}

const lineasDe = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean) : [])

function totales(lineas) {
  const ciclos = lineas.filter((l) => /ciclo \d+ ms/.test(l))
  const v = ciclos.map(msDe)
  const llamadas = ciclos.reduce((a, l) => a + (+(/· (\d+) llamadas/.exec(l) || [])[1] || 0), 0)
  const frenos = lineas.filter((l) => /FRENO/.test(l)).length
  const err = lineas.filter((l) => /ERROR/.test(l)).length
  const prom = v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : 0
  const max = v.length ? Math.max(...v) : 0
  const color = err || frenos ? C.rojo : max > ALERTA_MS ? C.amarillo : C.cian
  return `${color}  Hoy: ${ciclos.length} ciclo(s) · promedio ${prom} ms · máx ${max} ms · ${llamadas} llamadas copiadas · ${frenos} freno(s) · ${err} error(es)${C.fin}`
}

let fecha = fechaGT(), leidas = 0, ultimo = null, avisado = false
function encabezado() {
  console.clear()
  console.log(`${C.negrita}Espejo CSHP · monitor en vivo${C.fin}  ${C.gris}${fecha} · busca cambios cada ${SYNC_SEG} s, ${H_INI}:00–${H_FIN}:00 · Ctrl+C cierra (el robot sigue)${C.fin}`)
  console.log(`${C.gris}  ${C.verde}●${C.gris} < ${ALERTA_MS} ms   ${C.amarillo}●${C.gris} < ${LIMITE_MS} ms   ${C.rojo}! FRENO${C.gris} (CSHP lento: el robot se aleja solo)   ↻ botón Actualizar   ⏸ pausado${C.fin}`)
  console.log(`${C.gris}  Pausar ya: New-Item C:\\Users\\jcotuc\\source\\repos\\hpc-robots\\.pausa-espejo${C.fin}\n`)
}

function leerNuevas() {
  const hoy = fechaGT()
  if (hoy !== fecha) { fecha = hoy; leidas = 0; ultimo = null; encabezado() }
  const lineas = lineasDe(`logs/resumen-${fecha}.log`)
  if (lineas.length < leidas) leidas = 0
  for (const l of lineas.slice(leidas)) {
    console.log(pintar(l))
    if (/ciclo \d+ ms|FRENO|ERROR|PAUSADO/.test(l)) { ultimo = Date.now(); avisado = false }
    if (/^.{8}\s+---/.test(l)) console.log(totales(lineas))
  }
  leidas = lineas.length
}

encabezado()
const ini = lineasDe(`logs/resumen-${fecha}.log`)
if (ini.length) {
  console.log(totales(ini) + '\n')
  ini.slice(-15).forEach((l) => console.log(pintar(l)))
  if (ini.some((l) => /ciclo \d+ ms/.test(l))) ultimo = Date.now()
  leidas = ini.length
} else console.log(`${C.gris}Aún no hay ciclos hoy. Esperando...${C.fin}`)
if (existsSync('../.pausa-espejo')) console.log(`${C.amarillo}${C.negrita}⏸ Está el archivo .pausa-espejo: el robot NO consulta CSHP hasta que lo borres.${C.fin}`)

setInterval(() => {
  try { leerNuevas() } catch {}
  const limite = (SYNC_SEG * 2 + 5 * 60) * 1000
  if (enHorario() && ultimo && !avisado && Date.now() - ultimo > limite) {
    avisado = true
    console.log(`${C.amarillo}! ${Math.round((Date.now() - ultimo) / 60000)} min sin ciclos: revisa que la tarea "HPC Espejo CSHP" esté habilitada o si está pausado.${C.fin}`)
  }
}, 2000)
