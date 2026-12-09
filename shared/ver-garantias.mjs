/**
 * Monitor en vivo del robot de GARANTÍAS (NDC → llamada + NC Autorizada en CSHP).
 * Lee el log de ESTA PC (garantias\logs\AAAA-MM-DD.log) y cuenta en Supabase (kkzo, solo lectura) lo que está en cola y en Revisar.
 * Doble clic en monitor-garantias.cmd (raíz del repo). Ctrl+C cierra el monitor; cerrarlo NO detiene la tarea.
 */
import { readFileSync, statSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const RAIZ = fileURLToPath(new URL('..', import.meta.url))
const DIR = join(RAIZ, 'garantias')
const C = { verde: '\x1b[32m', amarillo: '\x1b[33m', rojo: '\x1b[31m', gris: '\x1b[90m', cian: '\x1b[36m', negrita: '\x1b[1m', fin: '\x1b[0m' }
const fechaGT = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guatemala' })
const ahoraGT = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Guatemala' }))
const enHorario = () => { const a = ahoraGT(), h = a.getHours() + a.getMinutes() / 60; return a.getDay() !== 0 && h >= 7 && h < 19 }
const lineas = (f) => { try { return readFileSync(f, 'utf8').split(/\r?\n/) } catch { return [] } }

// .env del robot (solo para leer la cola en Supabase)
const ENV = Object.fromEntries(lineas(join(DIR, '.env')).map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)).filter(Boolean).map((m) => [m[1], m[2].replace(/^["']|["']$/g, '')]))
const SUPA_URL = ENV.SUPABASE_URL || ENV.NEXT_PUBLIC_SUPABASE_URL || 'https://kkzovradqpptmsaakqlb.supabase.co'
const SUPA_KEY = ENV.SUPABASE_ANON_KEY || ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY || ENV.SUPABASE_SERVICE_ROLE_KEY

let cola = null, errCola = ''
async function contar(filtro) {
  const r = await fetch(`${SUPA_URL}/rest/v1/garantias_manuales?select=id&record_status=eq.NDC&deleted=eq.false&${filtro}`,
    { headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}`, Prefer: 'count=exact', Range: '0-0' } })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return Number((r.headers.get('content-range') || '*/0').split('/')[1]) || 0
}
async function leerCola() {
  if (!SUPA_KEY) { errCola = 'sin llave de Supabase en garantias\\.env'; return }
  try {
    const [pendientes, revisar] = await Promise.all([
      contar('sync_status=eq.pending'),
      contar('sync_status=in.(needs_review,cancelled,duplicated,synced)'),
    ])
    cola = { pendientes, revisar }; errCola = ''
  } catch (e) { errCola = e.message }
}

function pintar(t) {
  if (/⛔|❌|DETENIDA|error|No se pudo|no coincide|NO quedó/i.test(t)) return C.rojo
  if (/✅|🔎|NC autorizada/i.test(t)) return C.verde
  if (/⏸|revisar|reintent|⚠|aviso/i.test(t)) return C.amarillo
  if (/^=====/.test(t)) return C.negrita
  return ''
}

function leerLog(fecha) {
  const L = lineas(join(DIR, 'logs', `${fecha}.log`)).filter((l) => l.trim())
  // Corridas: cada una empieza con "===== fecha hora [(programado)] ====="
  const corridas = []
  for (const l of L) {
    if (/^=====/.test(l)) corridas.push({ cab: l, hora: (l.match(/(\d{1,2}:\d\d:\d\d)/) || [])[1] || '', prog: /programado/.test(l), lineas: [] })
    else if (corridas.length) corridas.at(-1).lineas.push(l)
  }
  const ok = L.filter((l) => /^✅ #\d+/.test(l.trim())).length
  const rev = L.filter((l) => /needs_review|a revisar|DETENIDA/i.test(l)).length
  return { corridas, ok, rev }
}

function dibujar() {
  const fecha = fechaGT()
  const { corridas, ok, rev } = leerLog(fecha)
  const pausa = existsSync(join(DIR, '.pausa-garantias')) ? lineas(join(DIR, '.pausa-garantias')).join(' ').trim() : null
  const trabajando = (() => { try { return Date.now() - statSync(join(DIR, '.sync.lock')).mtimeMs < 60 * 60000 } catch { return false } })()
  const ultima = corridas.at(-1)
  const haceMin = ultima?.hora ? (() => { const [h, m] = ultima.hora.split(':').map(Number); const a = ahoraGT(); return a.getHours() * 60 + a.getMinutes() - (h * 60 + m) })() : null

  const L = []
  L.push(`${C.negrita}GARANTÍAS NDC · monitor en vivo${C.fin}  ${C.gris}${fecha} ${ahoraGT().toLocaleTimeString('es-GT', { hour12: false })} · se actualiza cada 5 s · Ctrl+C cierra (la tarea sigue)${C.fin}`)
  L.push('')
  if (pausa) {
    L.push(`${C.rojo}${C.negrita}⏸  EN PAUSA${C.fin} ${C.rojo}— la última corrida se detuvo: ${pausa}${C.fin}`)
    L.push(`${C.amarillo}   Revisa los tickets en "Revisar" del dashboard y corre garantias\\correr.cmd a mano para reanudar.${C.fin}`)
  } else if (trabajando) {
    L.push(`🟢 ${C.verde}${C.negrita}TRABAJANDO${C.fin} ahora (corrida en curso)`)
  } else if (!enHorario()) {
    L.push(`⚪ fuera de horario de la tarea (L-S 7:00-19:00)${ultima ? ` · última corrida ${ultima.hora}` : ''}`)
  } else if (haceMin === null) {
    L.push(`⚪ sin corridas hoy en esta PC (¿la tarea "HPC Garantias" está creada aquí?)`)
  } else if (haceMin <= 15) {
    L.push(`🟢 al día · última corrida ${ultima.hora}${ultima.prog ? ' (programada)' : ' (a mano)'}`)
  } else {
    L.push(`🔴 ${C.rojo}SIN CORRER hace ${haceMin} min${C.fin} (${ultima.hora}) · revisar la tarea programada`)
  }
  L.push(`   ${C.gris}hoy:${C.fin} ${C.verde}${ok} NC autorizada(s)${C.fin} · ${rev ? C.amarillo : C.gris}${rev} a revisar${C.fin} · ${corridas.length} corrida(s)`)
  L.push(cola
    ? `   ${C.gris}ahora en la app:${C.fin} ${cola.pendientes ? C.cian : C.gris}${cola.pendientes} en cola del robot${C.fin} · ${cola.revisar ? C.amarillo : C.gris}${cola.revisar} en Revisar${C.fin}`
    : `   ${C.gris}cola en la app: ${errCola || 'consultando…'}${C.fin}`)

  // Lo que hizo: solo corridas con trabajo (las de "Sin NDC pendientes" no se listan)
  const conTrabajo = corridas.filter((c) => c.lineas.some((l) => !/Sin NDC pendientes|^🚀|^\s*$/.test(l)))
  const filas = Math.max(8, (process.stdout.rows || 40) - L.length - 4)
  const ev = conTrabajo.flatMap((c) => [`===== ${c.hora}${c.prog ? ' (programado)' : ' (a mano)'} =====`, ...c.lineas.filter((l) => !/^🚀/.test(l))]).slice(-filas)
  L.push('', `${C.negrita}Lo que hizo hoy (más nuevo abajo)${C.fin}`)
  if (!ev.length) L.push(`${C.gris}   Nada todavía: las corridas sin NDC pendientes no se listan.${C.fin}`)
  for (const t of ev) L.push(`${pintar(t)}${t.slice(0, (process.stdout.columns || 120) - 2)}${C.fin}`)
  process.stdout.write('\x1b[2J\x1b[H' + L.join('\n') + '\n')
}

process.stdout.write('\x1b]0;Garantias - monitor en vivo\x07')
await leerCola()
dibujar()
if (process.argv.includes('--una-vez')) process.exit(0)   // para probar: dibuja una vez y sale
setInterval(dibujar, 5000)
setInterval(leerCola, 30000)
