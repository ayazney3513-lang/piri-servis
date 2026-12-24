# Piri Servis - Windows VDS kurulumu
# Node.js'i indirir, sunucuyu C:\PiriServis klasörüne kurar, 8091 portunu açar,
# Windows açılınca otomatik başlamasını ayarlar.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$src  = Split-Path -Parent $PSScriptRoot
$dir  = 'C:\PiriServis'
$port = 8091

function Adim($t) { Write-Host "`n>> $t" -ForegroundColor Cyan }

Adim "Dosyalar $dir klasörüne kopyalanıyor"
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$task = Get-ScheduledTask -TaskName 'PiriServis' -ErrorAction SilentlyContinue
if ($task) { Stop-ScheduledTask -TaskName 'PiriServis' -ErrorAction SilentlyContinue; Start-Sleep 2 }
Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$dir*" } | Stop-Process -Force -ErrorAction SilentlyContinue
foreach ($x in 'server.js','legacy.js','printer.js','fonts','package.json','public','node_modules','kurulum') {
  if (Test-Path "$src\$x") { Copy-Item "$src\$x" $dir -Recurse -Force }
}

if (-not (Test-Path "$dir\node\node.exe")) {
  Adim "Node.js indiriliyor"
  $idx = Invoke-RestMethod 'https://nodejs.org/dist/index.json'
  $v = ($idx | Where-Object { $_.version -like 'v24.*' -and $_.lts } | Select-Object -First 1).version
  if (-not $v) { $v = ($idx | Where-Object { $_.lts } | Select-Object -First 1).version }
  $zip = "$env:TEMP\node.zip"
  Invoke-WebRequest "https://nodejs.org/dist/$v/node-$v-win-x64.zip" -OutFile $zip -UseBasicParsing
  Expand-Archive $zip "$env:TEMP\node-x" -Force
  Move-Item "$env:TEMP\node-x\node-$v-win-x64" "$dir\node" -Force
  Remove-Item $zip, "$env:TEMP\node-x" -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host "Node.js $v kuruldu"
}

Adim "Güvenlik duvarında $port portu açılıyor"
Get-NetFirewallRule -DisplayName 'Piri Servis' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName 'Piri Servis' -Direction Inbound -Protocol TCP -LocalPort $port -Action Allow | Out-Null

Adim "Otomatik başlatma ayarlanıyor"
$action  = New-ScheduledTaskAction -Execute "$dir\node\node.exe" -Argument 'server.js' -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -AtStartup
$princ   = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$set     = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable
Register-ScheduledTask -TaskName 'PiriServis' -Action $action -Trigger $trigger -Principal $princ -Settings $set -Force | Out-Null
Start-ScheduledTask -TaskName 'PiriServis'

Adim "Sunucu kontrol ediliyor"
$ok = $false
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep 1
  try { $r = Invoke-RestMethod "http://localhost:$port/api/ping" -TimeoutSec 3; if ($r.app -eq 'piri-servis') { $ok = $true; break } } catch {}
}
try { $ip = (Invoke-RestMethod 'https://api.ipify.org' -TimeoutSec 5) } catch { $ip = '(bulunamadı)' }

if ($ok) {
  Write-Host "`n==============================================" -ForegroundColor Green
  Write-Host " KURULUM TAMAM - Piri Servis sunucusu çalışıyor" -ForegroundColor Green
  Write-Host " Sunucu adresi:  $ip" -ForegroundColor Yellow
  Write-Host " Tarayıcıdan:    http://${ip}:$port" -ForegroundColor Yellow
  Write-Host " Veriler:        $dir\data" -ForegroundColor Gray
  Write-Host "==============================================" -ForegroundColor Green
  Write-Host " Bu IP adresini Claude'a yazın."
} else {
  Write-Host "`nSunucu başlatılamadı. Ekranın fotoğrafını Claude'a gönderin." -ForegroundColor Red
  & "$dir\node\node.exe" "$dir\server.js"
}
