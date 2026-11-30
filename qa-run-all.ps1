# GasGuard AI - one-click verification. Runs typecheck, production build and the
# existing QA scripts, writing every result to qa-logs\. It never runs build_db.py,
# never touches backend\data\gasguard.db directly and never installs packages.
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$logs = Join-Path $root 'qa-logs'
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$summary = Join-Path $logs 'summary.txt'
"GasGuard QA run $(Get-Date -Format s)" | Set-Content $summary

function Test-Http([string]$url) {
  try { $r = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 3; return ($r.StatusCode -lt 400) } catch { return $false }
}
function Step([string]$name, [string]$dir, [string]$cmd) {
  Write-Host "== $name"
  Push-Location $dir
  cmd /c "$cmd > `"$logs\$name.log`" 2>&1"
  $code = $LASTEXITCODE
  Pop-Location
  "$name exit=$code" | Add-Content $summary
  Write-Host "   exit=$code"
}

$frontend = Join-Path $root 'frontend'
Step 'tsc' $frontend 'npx tsc -b'
$env:NODE_OPTIONS = '--max-old-space-size=8192'
Step 'build' $frontend 'npm run build'
Remove-Item Env:NODE_OPTIONS

if (-not (Test-Http 'http://127.0.0.1:8001/api/health') -or -not (Test-Http 'http://localhost:5173')) {
  Write-Host '== starting services (start-gasguard.ps1)'
  & powershell -ExecutionPolicy Bypass -File (Join-Path $root 'start-gasguard.ps1') *> "$logs\services.log"
}
"backend health=$(Test-Http 'http://127.0.0.1:8001/api/health')" | Add-Content $summary
"vite 5173=$(Test-Http 'http://localhost:5173')" | Add-Content $summary
try { (Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:8001/api/health' -TimeoutSec 5).Content | Set-Content "$logs\api-health.json" } catch {}
try { (Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:8001/api/investigations?limit=3' -TimeoutSec 10).Content | Set-Content "$logs\api-investigations.json" } catch { "investigations error: $_" | Add-Content $summary }

if (-not (Test-Http 'http://127.0.0.1:9223/json/version')) {
  $chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($chrome) {
    Write-Host '== starting headless Chrome on 9223'
    Start-Process -FilePath $chrome -ArgumentList @('--headless=new','--disable-gpu','--enable-unsafe-swiftshader','--use-angle=swiftshader','--remote-debugging-port=9223',"--user-data-dir=$env:TEMP\qa-chrome-explore") | Out-Null
    Start-Sleep -Seconds 4
  } else { 'chrome.exe not found' | Add-Content $summary }
}
"chrome 9223=$(Test-Http 'http://127.0.0.1:9223/json/version')" | Add-Content $summary

Step 'backend-tests' (Join-Path $root 'backend') 'python -m pytest tests -v -p no:cacheprovider -W ignore'
foreach ($qa in 'qa-probe','qa-plume','qa-explore','qa-3d','qa-live','qa-p0','qa-workspace') { Step $qa $root "node $qa.mjs" }

Write-Host ''
Get-Content $summary
Write-Host ''
Write-Host "Logs are in $logs. You can close this window."
