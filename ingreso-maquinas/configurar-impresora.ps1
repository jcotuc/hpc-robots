# Elige la impresora de la hoja de diagnostico del robot de ingreso de maquinas (sin admin).
# Doble clic en configurar-impresora.cmd. Guarda IMPRESORA_DIAGNOSTICO en el .env de esta carpeta.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$archivo = Join-Path $PSScriptRoot '.env'
Write-Host ''
Write-Host '=== Impresora de la hoja de diagnostico - Robot de ingreso de maquinas ===' -ForegroundColor Cyan
if (-not (Test-Path $archivo)) { Write-Host "No existe $archivo. Copia primero el .env del robot a esta carpeta." -ForegroundColor Red; exit 1 }

$lineas = @(Get-Content $archivo -Encoding UTF8)
$actual = ''
foreach ($l in $lineas) { if ($l -match '^IMPRESORA_DIAGNOSTICO=(.*)$') { $actual = $Matches[1].Trim() } }
Write-Host ("Impresora actual: " + $(if ($actual) { $actual } else { '(ninguna)' }))
Write-Host ''

$imps = @(Get-Printer | Sort-Object Name | Select-Object -ExpandProperty Name)
if (-not $imps.Count) { Write-Host 'Windows no tiene impresoras instaladas para este usuario.' -ForegroundColor Red; exit 1 }
for ($i = 0; $i -lt $imps.Count; $i++) {
  $marca = if ($imps[$i] -eq $actual) { '  <- actual' } else { '' }
  Write-Host ("  {0,2}. {1}{2}" -f ($i + 1), $imps[$i], $marca)
}
Write-Host ''
while ($true) {
  $n = Read-Host "Numero de la impresora (1-$($imps.Count)), Enter = dejar la actual"
  if (-not $n) { Write-Host 'Sin cambios.'; exit 0 }
  if ($n -match '^\d+$' -and [int]$n -ge 1 -and [int]$n -le $imps.Count) { break }
  Write-Host '  Numero invalido.' -ForegroundColor Yellow
}
$imp = $imps[[int]$n - 1]

# Reescribe el .env linea por linea (sin -replace: el nombre de la impresora puede traer caracteres especiales)
$nuevas = New-Object System.Collections.Generic.List[string]
$puesta = $false
foreach ($l in $lineas) {
  if ($l -match '^IMPRESORA_DIAGNOSTICO=') { $nuevas.Add("IMPRESORA_DIAGNOSTICO=$imp"); $puesta = $true }
  elseif ($l -match '^SIN_IMPRIMIR=') { $nuevas.Add('SIN_IMPRIMIR=') }
  else { $nuevas.Add($l) }
}
if (-not $puesta) { $nuevas.Add("IMPRESORA_DIAGNOSTICO=$imp") }
[IO.File]::WriteAllLines($archivo, $nuevas, (New-Object System.Text.UTF8Encoding $false))
Write-Host "Guardado: IMPRESORA_DIAGNOSTICO=$imp" -ForegroundColor Green
Write-Host 'La siguiente corrida del robot ya imprime ahi (no hay que reiniciar nada).'

# Prueba opcional: imprime el ultimo PDF guardado en pdfs\ (no toca CSHP)
$pdf = Get-ChildItem (Join-Path $PSScriptRoot 'pdfs') -Filter '*-ingreso.pdf' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($pdf) {
  $r = Read-Host "Imprimir de prueba $($pdf.Name)? (S/N)"
  if ($r -match '^[sS]') {
    $exe = @((Join-Path $PSScriptRoot 'bin\SumatraPDF.exe'), (Join-Path $PSScriptRoot '..\guias\bin\SumatraPDF.exe')) | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $exe) { Write-Host 'No esta SumatraPDF en bin\ : no se pudo imprimir la prueba.' -ForegroundColor Yellow }
    else {
      & $exe -print-to $imp -print-settings fit -silent $pdf.FullName
      Write-Host "Enviada a $imp" -ForegroundColor Green
    }
  }
} else {
  Write-Host 'Para probar: npm.cmd run reimprimir -- LLS21-XXXXXX (una llamada ya ingresada)'
}
