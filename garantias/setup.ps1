# Configura el robot de garantias manuales en esta PC (Windows, sin admin).
# Doble clic en setup.cmd (o: powershell -ExecutionPolicy Bypass -File setup.ps1)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
Write-Host ''
Write-Host '=== Robot Garantias NDC -> CSHP: configuracion ===' -ForegroundColor Cyan

try { $v = (node --version) } catch { $v = $null }
if (-not $v) { Write-Host 'Node.js no esta instalado. Descargalo de https://nodejs.org (LTS).' -ForegroundColor Red; exit 1 }
if ([int]($v.TrimStart('v').Split('.')[0]) -lt 20) { Write-Host "Node $v es muy viejo (minimo 20)." -ForegroundColor Red; exit 1 }
Write-Host "[1/3] Node $v OK" -ForegroundColor Green

Write-Host '[2/3] Instalando dependencias y Chromium...'
npm.cmd install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { Write-Host 'Fallo npm install' -ForegroundColor Red; exit 1 }
npx.cmd playwright install chromium
if ($LASTEXITCODE -ne 0) { Write-Host 'Fallo la instalacion de Chromium' -ForegroundColor Red; exit 1 }
Write-Host '[2/3] Dependencias OK' -ForegroundColor Green

if (Test-Path .env) { Write-Host '[3/3] .env ya existe (se conserva).' -ForegroundColor Green }
else {
  Copy-Item .env.example .env
  Write-Host '[3/3] Se creo .env: llenalo con notepad .env antes de correr.' -ForegroundColor Yellow
}
