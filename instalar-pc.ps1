<#
  instalar-pc.ps1 — Instala, revisa y enciende/apaga robots en una PC. Sin permisos de admin.

  En la PC NUEVA (1. instalar y revisar · 2. crear las tareas):
    .\instalar-pc.ps1 -Robots kardex,solicitud-repuestos,despacho-repuestos
    .\instalar-pc.ps1 -Robots kardex,solicitud-repuestos,despacho-repuestos -Programar

  En la PC ANTERIOR (apagar esos robots ahi, ANTES de -Programar en la nueva):
    .\instalar-pc.ps1 -Robots kardex,solicitud-repuestos,despacho-repuestos -Apagar

  Robots: digitadores correos jefe truper kardex solicitud-repuestos despacho-repuestos auditor-repuestos citas guias mimo ingreso-maquinas analisis-garantias
  Grupos: bodega = kardex + todos los de repuestos (un robot nuevo de bodega se agrega a $GRUPOS)
    .\instalar-pc.ps1 -Robots bodega
  Los .env NO vienen en git: copialos de la PC anterior a la misma carpeta antes de correr esto.
#>
param(
  [Parameter(Mandatory = $true)][string[]]$Robots,
  [switch]$Programar,
  [switch]$Apagar
)
$ErrorActionPreference = 'Continue'
$raiz = $PSScriptRoot
$TAREAS = @{
  'digitadores' = @('HPC Digitadores CSHP'); 'correos' = @('HPC Correos'); 'truper' = @('HPC Truper')
  'jefe' = @('HPC Jefe', 'HPC Jefe Cerebro', 'HPC Jefe Telegram'); 'kardex' = @('HPC Kardex')
  'solicitud-repuestos' = @('HPC Solicitud Repuestos'); 'despacho-repuestos' = @('HPC Despacho Repuestos')
  'auditor-repuestos' = @('HPC Auditor Repuestos'); 'citas' = @('HPC Citas CSHP'); 'guias' = @('HPC Guias CSHP'); 'mimo' = @('HPC MiMO CSHP')
  'ingreso-maquinas' = @('HPC Ingreso Maquinas'); 'analisis-garantias' = @('HPC Analisis Garantias')
}
# Grupos por PC: un robot nuevo de bodega se agrega aqui y queda en todos los comandos
$GRUPOS = @{ 'bodega' = @('kardex', 'solicitud-repuestos', 'despacho-repuestos', 'auditor-repuestos') }
$PROGRAMAR = @{ 'jefe' = @('programar-tarea.cmd', 'programar-cerebro.cmd', 'programar-escucha.cmd') }
$Robots = $Robots | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim().ToLower() } | Where-Object { $_ } | ForEach-Object { if ($GRUPOS.ContainsKey($_)) { $GRUPOS[$_] } else { $_ } } | Select-Object -Unique
function Ok($t) { Write-Host "  [OK]    $t" -ForegroundColor Green }
function Mal($t) { Write-Host "  [FALTA] $t" -ForegroundColor Red; $script:faltas++ }
function Ojo($t) { Write-Host "  [OJO]   $t" -ForegroundColor Yellow }
$faltas = 0

foreach ($r in $Robots) { if (-not $TAREAS.ContainsKey($r)) { Write-Host "Robot desconocido: $r" -ForegroundColor Red; exit 1 } }

# ── Apagar en la PC anterior ──
if ($Apagar) {
  Write-Host "`nApagando en $env:COMPUTERNAME : $($Robots -join ', ')" -ForegroundColor Cyan
  foreach ($r in $Robots) { foreach ($t in $TAREAS[$r]) {
    schtasks /Query /TN $t *> $null
    if ($LASTEXITCODE -ne 0) { Ojo "$t no existe en esta PC"; continue }
    schtasks /End /TN $t *> $null; schtasks /Change /TN $t /DISABLE *> $null
    if ($LASTEXITCODE -eq 0) { Ok "$t deshabilitada" } else { Mal "$t no se pudo deshabilitar" }
  } }
  if ($Robots -contains 'jefe') {
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*escucha.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Ok 'escucha de Telegram cerrada' }
  }
  Write-Host "`nListo. Ahora en la PC nueva: .\instalar-pc.ps1 -Robots $($Robots -join ',') -Programar" -ForegroundColor Cyan
  exit 0
}

# ── Instalar y revisar ──
Write-Host "`n=== $env:COMPUTERNAME ($env:USERNAME) · $($Robots -join ', ') ===" -ForegroundColor Cyan
Set-Location $raiz
git pull --quiet; if ($LASTEXITCODE -eq 0) { Ok "repo al dia ($(git rev-parse --short HEAD))" } else { Mal 'git pull fallo (revisa la conexion o cambios locales)' }
if (Get-Command node -ErrorAction SilentlyContinue) { Ok "Node $(node -v)" } else { Mal 'Node no esta instalado' }

foreach ($r in $Robots) {
  Write-Host "`n-- $r" -ForegroundColor Cyan
  $dir = Join-Path $raiz $r
  if (-not (Test-Path $dir)) { Mal "no existe la carpeta $dir"; continue }
  Set-Location $dir
  if (Test-Path (Join-Path $dir '.env')) { Ok '.env' } else { Mal ".env  (copialo de la PC anterior a $dir)" }
  if (Test-Path (Join-Path $dir 'package.json')) {
    npm.cmd install --no-audit --no-fund --loglevel=error *> $null
    if ($LASTEXITCODE -eq 0) { Ok 'npm install' } else { Mal 'npm install fallo' }
    if ((Get-Content package.json -Raw) -match 'playwright') {
      npx.cmd playwright install chromium *> $null
      if ($LASTEXITCODE -eq 0) { Ok 'navegador de Playwright' } else { Mal 'npx playwright install chromium fallo' }
    }
  }
  if (Test-Path (Join-Path $dir 'requirements.txt')) {
    if (Get-Command py -ErrorAction SilentlyContinue) {
      py -m pip install --user --quiet -r requirements.txt *> $null
      if ($LASTEXITCODE -eq 0) { Ok 'librerias de Python' } else { Mal 'pip install fallo (Python 64 bits instalado?)' }
    } else { Mal 'Python no esta instalado (py)' }
  }
  switch ($r) {
    'analisis-garantias' {
      if (Get-Command ollama -ErrorAction SilentlyContinue) {
        if ((ollama list) -match 'qwen2.5vl') { Ok 'IA de fotos qwen2.5vl' } else { Ojo 'Falta el modelo de fotos: ollama pull qwen2.5vl:7b (o deja OLLAMA_MODEL vacio en .env)' }
      } else { Ojo 'Sin Ollama: el robot solo revisa fotos duplicadas (OLLAMA_MODEL vacio en .env)' }
      Ojo 'Primera vez en esta PC: correr.cmd --historial (huella de las fotos anteriores)'
    }
    'kardex' { Ojo 'Kardex necesita la app KardexWmsSap.exe instalada, con sesion, y Windows DESBLOQUEADO a las 6:30, 12:30 y 17:30' }
    'correos' { if (Get-Process OUTLOOK -ErrorAction SilentlyContinue) { Ok 'Outlook abierto' } else { Mal 'Outlook clasico no esta abierto (con la cuenta que envia)' } }
    'jefe' {
      if (Get-Command ollama -ErrorAction SilentlyContinue) {
        if ((ollama list) -match 'qwen2.5:3b') { Ok 'IA local qwen2.5:3b' } else { ollama pull qwen2.5:3b; if ($LASTEXITCODE -eq 0) { Ok 'IA local descargada' } else { Mal 'ollama pull qwen2.5:3b fallo' } }
      } else { Mal 'Ollama no esta instalado (ollama.com, sin admin)' }
      node --env-file=.env cerebro.mjs --catalogo
    }
  }
}
Set-Location $raiz

$ram = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
if ($Robots -contains 'jefe' -and $ram -lt 16) { Ojo "esta PC tiene $ram GB de RAM; con el Jefe (IA) se recomiendan 16 GB" } else { Ok "$ram GB de RAM" }

if ($faltas -gt 0) { Write-Host "`n$faltas cosa(s) por resolver. Arreglalas y vuelve a correr este comando." -ForegroundColor Red; exit 1 }

if (-not $Programar) {
  Write-Host "`nTodo listo. Siguiente:" -ForegroundColor Green
  Write-Host "  1. En la PC ANTERIOR:  .\instalar-pc.ps1 -Robots $($Robots -join ',') -Apagar"
  Write-Host "  2. Aqui:               .\instalar-pc.ps1 -Robots $($Robots -join ',') -Programar"
  exit 0
}

# ── Crear las tareas (ocultas, sin admin) ──
$resp = Read-Host "`nYa los APAGASTE en la PC anterior? (si/no)"
if ($resp -notmatch '^s') { Write-Host 'No cree nada. Apagalos primero (dos PCs con el mismo robot = trabajo doble).' -ForegroundColor Yellow; exit 1 }
foreach ($r in $Robots) {
  $archivos = if ($PROGRAMAR.ContainsKey($r)) { $PROGRAMAR[$r] } else { @('programar-tarea.cmd') }
  foreach ($a in $archivos) {
    $ruta = Join-Path (Join-Path $raiz $r) $a
    if (-not (Test-Path $ruta)) { Mal "$r\$a no existe"; continue }
    Push-Location (Join-Path $raiz $r); cmd /c "`"$ruta`" < NUL" *> $null; Pop-Location
  }
  foreach ($t in $TAREAS[$r]) { schtasks /Query /TN $t *> $null; if ($LASTEXITCODE -eq 0) { Ok "tarea $t" } else { Mal "no se creo la tarea $t" } }
}
Write-Host "`nListo. En unos minutos revisa /salud en Telegram y el dungeon." -ForegroundColor Green
