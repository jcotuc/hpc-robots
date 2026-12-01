/**
 * El Jefe escuchando Telegram TODO el tiempo: contesta en segundos (antes, en la ronda de cada 3 min).
 * Usa "long polling": Telegram le avisa apenas le escribes. Si algo no lo entiende y hay IA local,
 * lo piensa el cerebro AQUÍ MISMO (catálogo y modelo ya cargados: sin esperar procesos nuevos).
 * Tarea "HPC Jefe Telegram" (programar-escucha.cmd): arranca al iniciar sesión y se revive sola cada 5 min si se cayó.
 *   node --env-file=.env escucha.mjs
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { telegramListo, procesarMensajes, marcarEscuchaViva, iaLista } from './telegram.mjs'
import { contextoTelegram, log, corto } from './contexto-telegram.mjs'
import { procesarCola, calentar, precargar } from './cerebro.mjs'
import { sincronizarCatalogo } from './conocimiento.mjs'   // el cerebro corre AQUÍ: sin arrancar procesos ni recargar el catálogo

if (!telegramListo()) { console.log('Falta TELEGRAM_TOKEN / TELEGRAM_CHAT_ID en .env'); process.exit(1) }
const HASTA = Date.now() + 12 * 3600e3   // cada 12 h se reinicia sola (la tarea la vuelve a levantar)
const dormir = (ms) => new Promise((r) => setTimeout(r, ms))

const libreActivo = () => { try { return Boolean(JSON.parse(readFileSync('telegram-estado.json', 'utf8')).libre) } catch { return false } }
let calentado = 0
function despertarCerebro() {
  if (!iaLista()) return
  // en modo libre el modelo chico se queda cargado (la 1ª respuesta no espera la carga)
  if (libreActivo() && Date.now() - calentado > 15 * 60000) { calentado = Date.now(); calentar() }
  if (!existsSync('cerebro/cola') || !readdirSync('cerebro/cola').some((f) => f.endsWith('.json'))) return
  procesarCola().catch((e) => log(`Cerebro: ${corto(e, 150)}`))   // sin await: sigue escuchando mientras piensa
}

// catálogo Truper: Supabase ↔ esta PC al arrancar y cada hora (sube si aquí corre Truper, baja si no)
let catalogoRevisado = 0
async function revisarCatalogo() {
  catalogoRevisado = Date.now()
  const r = await sincronizarCatalogo({ log })
  if (r === 'bajado' && iaLista()) precargar()
}
await revisarCatalogo()
if (iaLista()) precargar()   // catálogo en memoria una sola vez (~3 s)
// Se reinicia sola si cambia su código (git pull): la tarea de cada 5 min la vuelve a levantar con lo nuevo
const CODIGO = ['escucha.mjs', 'telegram.mjs', 'cerebro.mjs', 'conocimiento.mjs', 'versiones.mjs', 'contexto-telegram.mjs', 'cshp.mjs', '../shared/version.mjs']
const firma = () => CODIGO.map((f) => { try { return statSync(f).mtimeMs } catch { return 0 } }).join('|')
const FIRMA = firma()

log('TELEGRAM escucha encendida')
let fallas = 0
while (Date.now() < HASTA) {
  if (Date.now() - catalogoRevisado > 3600e3) revisarCatalogo()   // sin await: sigue escuchando
  if (firma() !== FIRMA) { log('TELEGRAM escucha: cambió el código, me reinicio para usar lo nuevo'); process.exit(0) }
  marcarEscuchaViva()
  const ok = await procesarMensajes(contextoTelegram(), 25).catch((e) => { log(`Telegram escucha: ${corto(e, 150)}`); return false })
  despertarCerebro()
  if (ok) fallas = 0
  else await dormir(Math.min(60000, 5000 * ++fallas))   // sin red: espera un poco más cada vez (máx. 1 min)
}
log('TELEGRAM escucha: reinicio programado (12 h)')
process.exit(0)
