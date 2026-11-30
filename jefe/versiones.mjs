/**
 * ¿Cada PC tiene el código al día? Compara la versión que reporta cada robot (robot_status.version)
 * contra el último commit que tocó la carpeta de ese robot (o shared/) en origin/main.
 * Usa git de esta PC (sin ventanas). Una vez por hora hace "git fetch" sin pedir contraseña (si falla, sigue con lo que tiene).
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { RAIZ, versionRepo } from '../shared/version.mjs'

export { versionRepo }
// robots que NO usan shared/monitor.mjs (no mandan versión): no se marcan como atrasados por eso
export const SIN_VERSION = ['kardex', 'garantias']

const git = (args, t = 15000) => execFileSync('git', args, { cwd: RAIZ, windowsHide: true, timeout: t, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } }).trim()

let ultFetch = 0
const cache = new Map()
export function actualizarOrigen() {
  if (Date.now() - ultFetch < 3600e3) return
  ultFetch = Date.now(); cache.clear()
  try { git(['fetch', '--quiet', 'origin'], 30000) } catch {}
}
const rama = () => { try { git(['rev-parse', '--verify', '--quiet', 'origin/main']); return 'origin/main' } catch { return 'HEAD' } }

/** → { ok: true | false | null, texto } · ok null = no se pudo saber */
export function estadoVersion(robot, hash) {
  if (!hash) return SIN_VERSION.includes(robot) ? { ok: null, texto: 'no reporta versión (normal en este robot)' } : { ok: false, texto: 'sin versión: corre código anterior al 30-nov → git pull' }
  const k = `${robot}|${hash}`
  if (cache.has(k)) return cache.get(k)
  let r
  try {
    const dir = existsSync(join(RAIZ, robot)) ? [robot] : []
    const ultimo = git(['log', '-1', '--format=%h', rama(), '--', ...dir, 'shared'])
    if (!ultimo) r = { ok: true, texto: `al día (${hash})` }
    else {
      try { git(['merge-base', '--is-ancestor', ultimo, hash]); r = { ok: true, texto: `al día (${hash})` } }
      catch (e) { r = e.status === 1 ? { ok: false, texto: `atrasada (${hash}; la última para este robot es ${ultimo}) → git pull` } : { ok: null, texto: `${hash}: no la conozco (¿cambios sin subir en esa PC?)` } }
    }
  } catch { r = { ok: null, texto: `${hash} (no pude comparar: ¿git instalado?)` } }
  cache.set(k, r)
  return r
}
