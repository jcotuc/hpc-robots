// version.mjs — qué versión del repo (commit de git) tiene ESTA PC. Lee .git directo: sin abrir git ni ventanas.
// La reporta el monitor en robot_status.version; el Jefe la compara para avisar si una PC quedó con código viejo.
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..')
let V
export function versionRepo() {
  if (V !== undefined) return V
  V = null
  try {
    const git = join(RAIZ, '.git')
    const head = readFileSync(join(git, 'HEAD'), 'utf8').trim()
    if (!head.startsWith('ref:')) V = head.slice(0, 7)
    else {
      const ref = head.slice(4).trim(), suelto = join(git, ref)
      if (existsSync(suelto)) V = readFileSync(suelto, 'utf8').trim().slice(0, 7)
      else {
        const l = readFileSync(join(git, 'packed-refs'), 'utf8').split(/\r?\n/).find((x) => x.endsWith(' ' + ref))
        if (l) V = l.slice(0, 7)
      }
    }
  } catch {}
  return V
}
