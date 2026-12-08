# Verifies that a running API does not emit unique-constraint errors while the
# demo database is seeded and the database-backed scheduler keeps ticking.
$ErrorActionPreference = 'Stop'
$env:NODE_OPTIONS = '--dns-result-order=ipv4first'

$out = Join-Path $env:TEMP 'spp-api-out.log'
$err = Join-Path $env:TEMP 'spp-api-err.log'
Set-Content -Path $out -Value ''
Set-Content -Path $err -Value ''

$proc = Start-Process -FilePath 'cmd.exe' `
  -ArgumentList '/c', 'npx tsx backend/src/server.ts' `
  -WorkingDirectory (Get-Location).Path `
  -PassThru -WindowStyle Hidden `
  -RedirectStandardOutput $out -RedirectStandardError $err

try {
  $healthy = $false
  for ($i = 0; $i -lt 60; $i++) {
    try {
      $health = Invoke-RestMethod -Uri 'http://localhost:4000/health' -TimeoutSec 2
      if ($health.status -eq 'ok') { $healthy = $true; break }
    } catch { Start-Sleep -Milliseconds 500 }
  }
  if (-not $healthy) { throw 'API did not become healthy' }
  Write-Host '[ok] API healthy'

  npm run seed | Out-Null
  Write-Host '[ok] reseeded while API was running'
  Start-Sleep -Seconds 5

  $logs = @()
  if (Test-Path $out) { $logs += Get-Content $out -Raw }
  if (Test-Path $err) { $logs += Get-Content $err -Raw }
  $combined = $logs -join "`n"
  $matches = @('Unique constraint failed', 'prisma:error', '[scheduler]', 'EADDRINUSE') | Where-Object { $combined.Contains($_) }
  if ($matches.Count -gt 0) {
    Write-Host "ERRORS FOUND: $($matches -join ', ')"
    Write-Host ($combined.Substring(0, [Math]::Min(4000, $combined.Length)))
    exit 1
  }
  Write-Host '[ok] no scheduler or unique-constraint errors in API log'
} finally {
  taskkill /PID $proc.Id /T /F 2>$null | Out-Null
}
