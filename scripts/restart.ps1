# Restarts the running app without cutting off a generation: waits until none is running, then stops only the
# node process listening on port 3456 (tailscaled listens on that port too) and starts the server again.
param([int]$MaxWaitMinutes = 15)
$root = Split-Path $PSScriptRoot -Parent
$deadline = (Get-Date).AddMinutes($MaxWaitMinutes)
while ($true) {
  try { $running = (Invoke-RestMethod http://127.0.0.1:3456/api/health -TimeoutSec 5).running } catch { $running = 0 }
  if ($running -eq 0) { break }
  if ((Get-Date) -gt $deadline) { Write-Output "Still $running generation(s) running after $MaxWaitMinutes min; not restarting."; exit 1 }
  Write-Output "Waiting: $running generation(s) running…"
  Start-Sleep -Seconds 10
}
Get-NetTCPConnection -LocalPort 3456 -State Listen -ErrorAction SilentlyContinue |
  ForEach-Object { Get-Process -Id $_.OwningProcess } | Where-Object ProcessName -eq node | Stop-Process -Confirm:$false
Start-Process -FilePath node -ArgumentList "server/index.js" -WorkingDirectory $root -WindowStyle Hidden `
  -RedirectStandardOutput "$root\server.log" -RedirectStandardError "$root\server.err.log"
Start-Sleep -Seconds 3
try { Invoke-WebRequest http://127.0.0.1:3456/ -UseBasicParsing -TimeoutSec 5 | Out-Null; Write-Output "Restarted." } catch { Write-Output "Did not come back up; see server.err.log"; exit 1 }
