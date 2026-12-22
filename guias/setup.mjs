/**
 * Configuración del robot de guías SIN PowerShell (para PCs donde sistemas lo bloqueó).
 * Lo llama instalar.cmd (doble clic). Hace lo mismo que setup.ps1:
 *   - descarga SumatraPDF portable (bin\SumatraPDF.exe)
 *   - pregunta los datos y crea el .env
 * Las dependencias (npm install) y Chromium los instala instalar.cmd antes de llamar a este archivo.
 */
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { existsSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const AQUI = dirname(fileURLToPath(import.meta.url))
process.chdir(AQUI)

// ─── Preguntas (con contraseña oculta) ──────────────────────────────────────
// Salida "silenciable": mientras se escribe la contraseña no se muestra lo que se teclea
let callado = false
const salida = new Writable({ write(chunk, enc, cb) { if (!callado) process.stdout.write(chunk); cb() } })
const rl = createInterface({ input: process.stdin, output: salida, terminal: Boolean(process.stdin.isTTY) })
// Cola de líneas: no se pierde nada aunque se pegue todo de una vez
const cola = [], esperando = []
rl.on('line', (l) => { const w = esperando.shift(); if (w) w(l); else cola.push(l) })
const siguiente = () => new Promise((ok) => (cola.length ? ok(cola.shift()) : esperando.push(ok)))
const preguntar = async (q) => { salida.write(q); return String(await siguiente()).trim() }
async function secreto(q) {
  for (;;) {
    salida.write(q); callado = true
    const v = String(await siguiente()).trim()
    callado = false; process.stdout.write('\n')
    if (v && !/[\x00-\x1f]/.test(v)) return v
    console.log('  No se leyó bien. Pega con CLIC DERECHO y presiona Enter.')
  }
}

// ─── SumatraPDF portable: descarga el ZIP y saca el .exe (sin PowerShell ni tar) ───
function sacarDeZip(buf, patron) {
  let e = buf.length - 22
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--
  if (e < 0) return null
  const total = buf.readUInt16LE(e + 10)
  let p = buf.readUInt32LE(e + 16)
  for (let i = 0; i < total; i++) {
    const metodo = buf.readUInt16LE(p + 10), comp = buf.readUInt32LE(p + 20)
    const lNom = buf.readUInt16LE(p + 28), lExt = buf.readUInt16LE(p + 30), lCom = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42), nombre = buf.toString('utf8', p + 46, p + 46 + lNom)
    p += 46 + lNom + lExt + lCom
    if (!patron.test(nombre)) continue
    const ini = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const datos = buf.subarray(ini, ini + comp)
    return metodo === 0 ? datos : inflateRawSync(datos)
  }
  return null
}

async function sumatra() {
  const exe = join(AQUI, 'bin', 'SumatraPDF.exe')
  if (existsSync(exe)) { console.log('[2/3] SumatraPDF OK'); return }
  console.log('[2/3] Descargando SumatraPDF portable...')
  mkdirSync(join(AQUI, 'bin'), { recursive: true })
  const urls = ['https://www.sumatrapdfreader.org/dl/rel/3.5.2/SumatraPDF-3.5.2-64.zip',
    'https://files2.sumatrapdfreader.org/software/sumatrapdf/rel/3.5.2/SumatraPDF-3.5.2-64.zip']
  for (const u of urls) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(120_000) })
      if (!r.ok) continue
      const bin = sacarDeZip(Buffer.from(await r.arrayBuffer()), /SumatraPDF[^/]*\.exe$/i)
      if (bin) { writeFileSync(exe, bin); console.log('[2/3] SumatraPDF OK'); return }
    } catch { /* probar el siguiente */ }
  }
  console.log('[2/3] No se pudo descargar SumatraPDF. Descarga la version portable 64-bit de sumatrapdfreader.org')
  console.log('      y guardala como bin\\SumatraPDF.exe dentro de esta carpeta.')
}

// ─── Impresoras: PowerShell → wmic → escribirlas a mano ─────────────────────
function listarImpresoras() {
  const intentos = [
    () => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Printer | ForEach-Object { $_.Name }'], { encoding: 'utf8', windowsHide: true }),
    () => execFileSync('wmic.exe', ['printer', 'get', 'name'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/).slice(1).join('\n'),
  ]
  for (const f of intentos) {
    try { const l = f().split(/\r?\n/).map((s) => s.trim()).filter(Boolean); if (l.length) return l } catch { /* bloqueado */ }
  }
  return null
}
async function elegirImpresora(texto, lista) {
  if (!lista) return preguntar(`  Nombre EXACTO de la impresora para ${texto} (como aparece en Configuración > Impresoras): `)
  for (;;) {
    const n = Number(await preguntar(`  Número de la impresora para ${texto}: `))
    if (Number.isInteger(n) && n >= 1 && n <= lista.length) return lista[n - 1]
    console.log('  Número inválido.')
  }
}

// ─── Principal ───────────────────────────────────────────────────────────────
console.log('\n=== Robot de guías y diagnósticos CSHP: configuración (sin PowerShell) ===\n')
console.log(`[1/3] Node ${process.version} OK`)
await sumatra()

let crear = true
if (existsSync('.env')) crear = /^s/i.test(await preguntar('[3/3] Ya existe .env. ¿Reemplazarlo? (s/N): '))
if (crear) {
  console.log('[3/3] Datos de conexión:')
  const amb = /^prod/i.test(await preguntar('  Ambiente para la tarea programada (qa/prod) [prod]: ') || 'prod') ? 'prod' : 'qa'
  const usuario = await preguntar('  Usuario CSHP: ')
  const pass = await secreto('  Contraseña CSHP (no se ve al escribir): ')
  const centro = await preguntar('  Centro de servicio en CSHP: código o parte del nombre, ej. Juti [HPCS016]: ') || 'HPCS016'
  const pc = await preguntar('  Nombre de esta PC para el monitor: ')
  const mcentro = await preguntar('  Centro en el monitor (dungeon), ej. Jutiapa [Enter = Nodus]: ')
  const mkey = await preguntar('  Monitor: anon key de Supabase (Enter = sin monitor): ')
  const mtoken = mkey ? await preguntar('  Monitor: token de esta PC (MONITOR_TOKEN, no el hash): ') : ''

  const lista = listarImpresoras()
  console.log('')
  if (lista) { console.log('  Impresoras de esta PC:'); lista.forEach((n, i) => console.log(`    ${i + 1}. ${n}`)) }
  else console.log('  No se pudo leer la lista de impresoras de Windows: escribe los nombres tal cual.')
  const guia = await elegirImpresora('GUÍAS', lista)
  const diag = await elegirImpresora('DIAGNÓSTICOS', lista)

  const env = [
    `AMBIENTE=${amb}`,
    'CSHP_QA_URL=https://tallerqa.hpc.com.gt/CSHP',
    'CSHP_PROD_URL=https://taller.hpc.com.gt/CSHP',
    `CSHP_USUARIO=${usuario}`,
    `CSHP_PASSWORD='${pass}'`,
    `CSHP_CENTRO=${centro}`,
    'CSHP_ESTADO_BUSCAR=106',
    'CSHP_FILTRO_LLAMADA=LLS',
    'CSHP_ESTADO_NUEVO=',
    `IMPRESORA_GUIA=${guia}`,
    `IMPRESORA_DIAGNOSTICO=${diag}`,
    'ESPERA_IMPRESION_SEG=3',
    'MODO_IMPRESION=pdf',
    'IMPRESION_AJUSTE=fit',
    'MAX_LLAMADAS=0',
    'SOLO_LLAMADAS=',
    `ROBOT_PC=${pc}`,
    `ROBOT_CENTRO=${mcentro}`,
    'MONITOR_SUPABASE_URL=https://kkzovradqpptmsaakqlb.supabase.co',
    `MONITOR_SUPABASE_KEY=${mkey}`,
    `MONITOR_TOKEN=${mtoken}`,
    '',
  ].join('\r\n')
  writeFileSync('.env', env)
  console.log(`[3/3] .env creado (tarea programada: ${amb}, modo PDF)`)
} else console.log('[3/3] Se conserva el .env actual')

rl.close()
console.log('\nListo. Siguientes pasos: doble clic en probar.cmd y después en programar-tarea.cmd\n')
