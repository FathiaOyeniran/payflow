# End-to-end smoke test against a running API and seeded demo data.
# Usage: powershell -ExecutionPolicy Bypass -File scripts/smoke.ps1
$ErrorActionPreference = 'Stop'
$base = 'http://localhost:4000'
$dir = Join-Path $env:TEMP 'spp-smoke'
New-Item -ItemType Directory -Force -Path $dir | Out-Null

function Invoke-Api {
  param(
    [string] $Method,
    [string] $Path,
    [string] $CookieJar,
    [object] $Body
  )
  $bodyFile = Join-Path $dir 'body.json'
  if ($null -ne $Body) {
    ($Body | ConvertTo-Json -Depth 10 -Compress) | Set-Content -Path $bodyFile -NoNewline -Encoding utf8
  }
  $curlArgs = @('-s', '-X', $Method, '-b', $CookieJar, '-c', $CookieJar)
  if ($null -ne $Body) {
    $curlArgs += @('-H', 'Content-Type: application/json', '--data-binary', "@$bodyFile")
  }
  $curlArgs += "$base$Path"
  $raw = & curl.exe @curlArgs
  if ($LASTEXITCODE -ne 0) { throw "curl failed for $Method $Path" }
  $parsed = $raw | ConvertFrom-Json
  if (-not $parsed.success) { throw "$Method $Path failed: $raw" }
  return $parsed.data
}

function Wait-ForApi {
  for ($i = 0; $i -lt 40; $i++) {
    try {
      $health = Invoke-RestMethod -Uri "$base/health" -TimeoutSec 2
      if ($health.status -eq 'ok') { return }
    } catch { Start-Sleep -Milliseconds 500 }
  }
  throw 'API did not become healthy'
}

Wait-ForApi
Write-Host '[ok] health'

$payerJar = Join-Path $dir 'payer.txt'
$adminJar = Join-Path $dir 'admin.txt'
$approverJar = Join-Path $dir 'approver.txt'

$payer = Invoke-Api -Method POST -Path '/api/auth/login' -CookieJar $payerJar -Body @{
  email = 'payer@demo.spp.local'; password = 'Demo1234!'
}
Write-Host "[ok] login payer $($payer.user.email)"

$before = Invoke-Api -Method GET -Path '/api/wallet' -CookieJar $payerJar
$funded = Invoke-Api -Method POST -Path '/api/wallet/fund' -CookieJar $payerJar -Body @{
  amount = '1000.00'; method = 'MOCK'
}
Write-Host "[ok] funded wallet: $($funded.wallet.available) kobo"

$beneficiaries = Invoke-Api -Method GET -Path '/api/beneficiaries' -CookieJar $payerJar
$beneficiaryId = $beneficiaries[0].id
$transfer = Invoke-Api -Method POST -Path '/api/transfers' -CookieJar $payerJar -Body @{
  beneficiaryId = $beneficiaryId; amount = '10.00'; pin = '1234'; description = 'Smoke transfer'
}
Write-Host "[ok] transfer $($transfer.payment.reference): $($transfer.payment.status)"

$start = (Get-Date).AddDays(2).ToUniversalTime().ToString('o')
$schedule = Invoke-Api -Method POST -Path '/api/schedules' -CookieJar $payerJar -Body @{
  beneficiaryId = $beneficiaryId; title = 'Smoke schedule'; amount = '5.00'
  frequency = 'DAILY'; interval = 1; maxOccurrences = 2; startDate = $start
  timezone = 'Africa/Lagos'; reserveFunds = $true
}
Write-Host "[ok] schedule created: $($schedule.id)"

$notifications = Invoke-Api -Method GET -Path '/api/notifications?pageSize=5' -CookieJar $payerJar
Write-Host "[ok] notifications: $($notifications.Count) recent"

$admin = Invoke-Api -Method POST -Path '/api/auth/login' -CookieJar $adminJar -Body @{
  email = 'admin@demo.spp.local'; password = 'Demo1234!'
}
Write-Host "[ok] login admin $($admin.user.email)"

Invoke-Api -Method POST -Path '/api/dev/reset-time' -CookieJar $adminJar -Body @{} | Out-Null
Invoke-Api -Method POST -Path '/api/dev/advance' -CookieJar $adminJar -Body @{ days = 3 } | Out-Null
$tick = Invoke-Api -Method POST -Path '/api/dev/trigger' -CookieJar $adminJar -Body @{}
Write-Host "[ok] scheduler claimed=$($tick.claimed) skipped=$($tick.skipped)"

$ledger = Invoke-Api -Method GET -Path '/api/dev/ledger-check' -CookieJar $adminJar
Write-Host "[ok] ledger balanced=$($ledger.balanced) discrepancies=$($ledger.discrepancies.Count)"

$recon = Invoke-Api -Method POST -Path '/api/admin/reconciliation/run' -CookieJar $adminJar -Body @{}
Write-Host "[ok] reconciliation total=$($recon.summary.total) ledgerBalanced=$($recon.summary.ledgerBalanced)"

$approver = Invoke-Api -Method POST -Path '/api/auth/login' -CookieJar $approverJar -Body @{
  email = 'approver@demo.spp.local'; password = 'Demo1234!'
}
Write-Host "[ok] login approver $($approver.user.email)"

$batches = Invoke-Api -Method GET -Path '/api/bulk-payments?pageSize=10' -CookieJar $approverJar
$pending = $batches | Where-Object { $_.status -eq 'PENDING_APPROVAL' } | Select-Object -First 1
if ($null -ne $pending) {
  $approved = Invoke-Api -Method POST -Path "/api/bulk-payments/$($pending.id)/approve" -CookieJar $approverJar -Body @{ note = 'Smoke approval' }
  Write-Host "[ok] bulk approval processed=$($approved.processed)"
} else {
  Write-Host '[skip] no pending bulk batch'
}

$after = Invoke-Api -Method GET -Path '/api/wallet' -CookieJar $payerJar
Write-Host "[ok] wallet after: available=$($after.availableBalance) reserved=$($after.reservedBalance) verified=$($after.ledgerVerified)"
Write-Host 'SMOKE TEST COMPLETE'
