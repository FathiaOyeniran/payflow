# Starts the embedded PostgreSQL, API, and Vite dev server in detached processes.
# Safe to re-run: services whose ports are already listening are left alone.
$ErrorActionPreference = 'Stop'
$env:NODE_OPTIONS = '--dns-result-order=ipv4first'
$root = (Get-Location).Path
$tmp = Join-Path $root '.tmp'
New-Item -ItemType Directory -Force -Path $tmp | Out-Null

$pids = @{}
$pidFile = Join-Path $tmp 'start-all.pids.json'
if (Test-Path $pidFile) {
  try { $pids = Get-Content $pidFile -Raw | ConvertFrom-Json -AsHashtable } catch { $pids = @{} }
}

function Test-Port([int] $Port) {
  return [bool] (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
}

function Start-Service([string] $Name, [string[]] $Arguments, [int] $Port) {
  if (Test-Port $Port) {
    Write-Host "[skip] $Name already listening on $Port"
    return
  }
  $out = Join-Path $tmp "$Name.log"
  $err = Join-Path $tmp "$Name.err.log"
  $proc = Start-Process -FilePath 'cmd.exe' `
    -ArgumentList (@('/d', '/c') + $Arguments) `
    -WorkingDirectory $root `
    -PassThru -WindowStyle Hidden `
    -RedirectStandardOutput $out -RedirectStandardError $err
  $pids[$Name] = $proc.Id
  Write-Host "[start] $Name pid=$($proc.Id) port=$Port"
}

Start-Service 'dev-db' @('npx tsx scripts/dev-db.ts') 55432

# The TCP port can open before PostgreSQL accepts queries; wait for a real
# connection before starting the API so it never races database startup.
& npx tsx scripts/wait-for-db.ts

Start-Service 'api' @('npm run dev:api') 4000
Start-Service 'web' @('npm run dev:web') 5173

$pids | ConvertTo-Json -Depth 4 | Set-Content $pidFile

function Wait-For([string] $Name, [scriptblock] $Check, [int] $Seconds = 60) {
  for ($i = 0; $i -lt $Seconds * 2; $i++) {
    if (& $Check) { Write-Host "[ok] $Name ready"; return }
    Start-Sleep -Milliseconds 500
  }
  throw "$Name did not become ready within $Seconds seconds"
}

Wait-For 'database' { Test-Port 55432 }
Wait-For 'API' {
  $code = & curl.exe -s -o NUL -w '%{http_code}' --max-time 3 'http://127.0.0.1:4000/health' 2>$null
  return $code -eq '200'
}
Wait-For 'frontend' {
  $code = & curl.exe -s -o NUL -w '%{http_code}' --max-time 3 'http://127.0.0.1:5173' 2>$null
  return $code -eq '200'
}

Write-Host ''
Write-Host 'Backend:  http://localhost:4000  (health: /health)'
Write-Host 'Frontend: http://localhost:5173'
Write-Host 'Demo login: payer@demo.spp.local / Demo1234! / PIN 1234'
Write-Host "Logs: $tmp"
