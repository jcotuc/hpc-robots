/**
 * Monitor en vivo de BODEGA: Solicitud, Despacho y Auditor de repuestos (+ la pausa de Kardex) en una sola ventana.
 * Lee los logs de ESTA PC (la de bodega). Doble clic en monitor-bodega.cmd (raíz del repo).
 * Arriba: cómo va cada robot. Abajo: lo que hacen, en orden de hora (las corridas sin trabajo no se listan).
 * Ctrl+C cierra el monitor. Cerrar esta ventana NO detiene los robots.
 */
import { readFileSync, existsSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const RAIZ = fileURLToPath(new URL('..', import.meta.url))
const C = { verde: '\x1b[32m', amarillo: '\x1b[33m', rojo: '\x1b[31m', gris: '\x1b[90m', cian: '\x1b[36m', magenta: '\x1b[35m', azul: '\x1b[34m', negrita: '\x1b[1m', fin: '\x1b[0m' }
const ROBOTS = [
  { id: 'solicitud-repuestos', nombre: 'SOLICITUD', color: C.cian, log: 'resumen', cadaMin: 1, inactivo: /sin solicitudes/ },
  { id: 'despacho-repuestos', nombre: 'DESPACHO', color: C.magenta, log: 'resumen', cadaMin: 1, inactivo: /sin despachos/ },
  { id: 'auditor-repuestos', nombre: 'AUDITOR', color: C.azul, log: 'detalle', cadaMin: 1, inactivo: /Nada nuevo que auditar(?! .*traba)/ },
]
const fechaGT = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guatemala' })
const ahoraGT = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Guatemala' }))
const enHorario = () => { const a = ahoraGT(), h = a.getHours() + a.getMinutes() / 60; return a.getDay() !== 0 && h >= 6 && h < 22 }
const aMin = (hhmmss) => { const [h, m, s] = hhmmss.split(':').map(Number); return h * 60 + m + (s || 0) / 60 }
const minAhora = () => { const a = ahoraGT(); return a.getHours() * 60 + a.getMinutes() + a.getSeconds() / 60 }
const lineas = (f) => { try { return readFileSync(f, 'utf8').split(/\r?\n/) } catch { return [] } }

function pintar(t) {
  if (/ERROR|❌|falla|No se pudo|⚠️/i.test(t)) return C.rojo
  if (/\sOK\s|✅|DIGITAD|despachad|cargad|solicitad/i.test(t)) return C.verde
  if (/PENDIENTE|traba|revisar|reintent/i.test(t)) return C.amarillo
  if (/--- corrida/.test(t)) return C.negrita
  return ''
}

function leer(r, fecha) {
  const archivo = join(RAIZ, r.id, 'logs', `${r.log}-${fecha}.log`)
  const conHora = lineas(archivo).map((l) => l.match(/^(\d\d:\d\d:\d\d)\s+(.*)$/)).filter((m) => m && m[2].trim())
  const corridas = conHora.filter((m) => /--- corrida|Nada nuevo|✅ Fin:|corrida omitida/.test(m[2]))
  const ultimaHora = (conHora.at(-1) || [])[1] || null
  const eventos = conHora.filter((m) => !r.inactivo.test(m[2]) && !/^=+ /.test(m[2]) && !/^📋 0 /.test(m[2]) && !/--- corrida sin/.test(m[2]))
  const ok = conHora.filter((m) => /\sOK\s|✅ (?!Fin)/.test(m[2])).length
  const err = conHora.filter((m) => /ERROR|❌/.test(m[2])).length
  return { ultimaHora, corridas: corridas.length, ok, err, eventos: eventos.map((m) => ({ hora: m[1], texto: m[2], r })) }
}

function dibujar() {
  const fecha = fechaGT(), horario = enHorario()
  const pausa = (() => { try { const f = join(RAIZ, '.pausa-kardex'); return Date.now() - statSync(f).mtimeMs < 45 * 60000 ? readFileSync(f, 'utf8').trim() || 'Kardex actualizando' : null } catch { return null } })()
  const datos = ROBOTS.map((r) => ({ r, ...leer(r, fecha) }))
  const L = []
  L.push(`${C.negrita}BODEGA · monitor en vivo${C.fin}  ${C.gris}${fecha} ${ahoraGT().toLocaleTimeString('es-GT', { hour12: false })} · se actualiza cada 3 s · Ctrl+C cierra (los robots siguen)${C.fin}`)
  L.push(pausa ? `${C.amarillo}⏸  KARDEX trabajando: Solicitud y Despacho se saltan sus corridas mientras tanto (${pausa})${C.fin}` : `${C.gris}   Kardex: sin pausa${C.fin}`)
  L.push('')
  for (const d of datos) {
    const hace = d.ultimaHora ? minAhora() - aMin(d.ultimaHora) : null
    const [icono, estado] = !horario ? ['⚪', 'fuera de horario (L-S 6:00-22:00)']
      : hace === null ? ['⚪', 'sin corridas hoy (¿tarea apagada en esta PC?)']
      : hace <= d.r.cadaMin * 3 ? ['🟢', `trabajando · última corrida ${d.ultimaHora}`]
      : hace <= 10 ? ['🟡', `última corrida hace ${Math.round(hace)} min (${d.ultimaHora})`]
      : ['🔴', `SIN CORRER hace ${Math.round(hace)} min (${d.ultimaHora}) · revisar la tarea programada`]
    L.push(`${icono} ${d.r.color}${C.negrita}${d.r.nombre.padEnd(10)}${C.fin} ${estado}`)
    L.push(`   ${C.gris}hoy:${C.fin} ${C.verde}${d.ok} OK${C.fin} · ${d.err ? C.rojo : C.gris}${d.err} con error${C.fin} · ${d.corridas} corrida(s)`)
  }
  const filas = Math.max(8, (process.stdout.rows || 40) - L.length - 4)
  const eventos = datos.flatMap((d) => d.eventos).sort((a, b) => a.hora.localeCompare(b.hora)).slice(-filas)
  L.push('', `${C.negrita}Lo que hacen (más nuevo abajo)${C.fin}`)
  if (!eventos.length) L.push(`${C.gris}   Nada que hacer todavía hoy: las corridas sin trabajo no se listan.${C.fin}`)
  for (const e of eventos) L.push(`${C.gris}${e.hora}${C.fin} ${e.r.color}${e.r.nombre.padEnd(10)}${C.fin} ${pintar(e.texto)}${e.texto.trim().slice(0, (process.stdout.columns || 120) - 22)}${C.fin}`)
  process.stdout.write('\x1b[2J\x1b[H' + L.join('\n') + '\n')
}

process.stdout.write('\x1b]0;Bodega - monitor en vivo\x07')
dibujar()
setInterval(dibujar, 3000)
