param(
    [string]$PythonPath,
    [ValidateRange(1, 65535)][int]$Port = 8000,
    [switch]$Build
)

$ErrorActionPreference = 'Stop'
$projectRoot = $PSScriptRoot
$frontendPath = Join-Path $projectRoot 'frontend'
$backendPath = Join-Path $projectRoot 'backend'

$occupied = Get-NetTCPConnection -State Listen -LocalPort $Port -LocalAddress '127.0.0.1','0.0.0.0' -ErrorAction SilentlyContinue
if ($occupied) {
    throw "Port $Port is already in use. Stop the current server before restarting the workspace."
}

if (-not $PythonPath) {
    $localPython = Join-Path $backendPath '.venv/Scripts/python.exe'
    if (Test-Path -LiteralPath $localPython -PathType Leaf) {
        $PythonPath = $localPython
    } else {
        $pythonCommand = Get-Command python.exe -All -ErrorAction SilentlyContinue |
            Where-Object Source -NotLike '*\WindowsApps\*' | Select-Object -First 1
        if ($pythonCommand) { $PythonPath = $pythonCommand.Source }
    }
}

if (-not $PythonPath) { throw 'Select a Python 3.12 interpreter with -PythonPath.' }

if ($Build -or -not (Test-Path -LiteralPath (Join-Path $frontendPath 'dist/index.html'))) {
    Push-Location -LiteralPath $frontendPath
    try {
        & pnpm.cmd run build
        if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }
    } finally {
        Pop-Location
    }
}

Push-Location -LiteralPath $backendPath
try {
    & $PythonPath -B -m uvicorn app.main:app --host 127.0.0.1 --port $Port
    if ($LASTEXITCODE -ne 0) { throw 'The API server failed to start.' }
} finally {
    Pop-Location
}
