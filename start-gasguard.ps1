# GasGuard AI launcher. Starts the existing FastAPI and Vite services only.
# It never rebuilds the database and never installs packages.
# Everything is pinned to 127.0.0.1: on machines where 'localhost' resolves to ::1 another dev server can answer there.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$backend = Join-Path $root 'backend'
$frontend = Join-Path $root 'frontend'

function Test-Http([string]$url) {
  try {
    $response = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 2
    return ($response.StatusCode -ge 200 -and $response.StatusCode -lt 400)
  } catch {
    return $false
  }
}

function Wait-Http([string]$url, [int]$seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-Http $url) { return $true }
    Start-Sleep -Milliseconds 600
  }
  return $false
}

Write-Host 'GasGuard AI - starting the existing application'
Write-Host "Project: $root"

$python = Get-Command python -ErrorAction SilentlyContinue
if (-not $python) {
  Write-Error 'Python is not on PATH. Install Python 3.11+ and try again.'
  exit 1
}
$npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npm) {
  Write-Error 'npm is not on PATH. Install Node.js 18+ and try again.'
  exit 1
}
if (-not (Test-Path (Join-Path $backend 'requirements.txt'))) {
  Write-Error "Backend folder not found at $backend."
  exit 1
}
if (-not (Test-Path (Join-Path $frontend 'node_modules'))) {
  Write-Error "Frontend dependencies are missing. Run: cd frontend; npm install"
  exit 1
}
Push-Location $backend
python -c "import fastapi, uvicorn" 2>$null
$deps = $LASTEXITCODE
Pop-Location
if ($deps -ne 0) {
  Write-Error 'Backend dependencies are missing. Run: cd backend; python -m pip install -r requirements.txt'
  exit 1
}

if (Test-Http 'http://127.0.0.1:8001/api/health') {
  Write-Host 'Backend already responding on 127.0.0.1:8001 - reusing it.'
} else {
  Write-Host 'Starting backend on 127.0.0.1:8001...'
  Start-Process -FilePath $python.Source `
    -ArgumentList @('-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8001') `
    -WorkingDirectory $backend -WindowStyle Minimized | Out-Null
}

if (Test-Http 'http://127.0.0.1:5173') {
  Write-Host 'Frontend already responding on 127.0.0.1:5173 - reusing it.'
} else {
  Write-Host 'Starting frontend on 127.0.0.1:5173...'
  Start-Process -FilePath $npm.Source `
    -ArgumentList @('run', 'dev') `
    -WorkingDirectory $frontend -WindowStyle Minimized | Out-Null
}

Write-Host 'Waiting for the backend...'
if (-not (Wait-Http 'http://127.0.0.1:8001/api/health' 60)) {
  Write-Error 'Backend did not respond at http://127.0.0.1:8001/api/health. Restore the minimized backend window to read the error.'
  exit 1
}

Write-Host 'Waiting for the frontend...'
if (-not (Wait-Http 'http://127.0.0.1:5173' 90)) {
  Write-Error 'Frontend did not respond at http://127.0.0.1:5173. Restore the minimized Vite window to read the error.'
  exit 1
}

Write-Host 'Opening http://127.0.0.1:5173'
Start-Process 'http://127.0.0.1:5173'

Write-Host ''
Write-Host 'GasGuard AI is running.'
Write-Host 'Stop both services with:'
Write-Host '  Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 8001,5173 -State Listen | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }'
