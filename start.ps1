[CmdletBinding()]
param(
  [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$projectRoot = $PSScriptRoot
$appUrl = "http://localhost:3000"

Set-Location -LiteralPath $projectRoot

function Test-LocalPort {
  param(
    [Parameter(Mandatory = $true)]
    [int]$Port
  )

  $client = [System.Net.Sockets.TcpClient]::new()
  try {
    $connection = $client.ConnectAsync("127.0.0.1", $Port)
    return $connection.Wait(400) -and $client.Connected
  } catch {
    return $false
  } finally {
    $client.Dispose()
  }
}

if (Test-LocalPort -Port 3000) {
  Write-Host "Kvali is already running: $appUrl" -ForegroundColor Green
  if (-not $NoBrowser) {
    Start-Process $appUrl
  }
  return
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "Node.js was not found. Install Node.js 24 or newer."
}

$nodeVersion = (& node --version).Trim()
$nodeMajor = [int]($nodeVersion.TrimStart("v").Split(".")[0])
if ($nodeMajor -lt 24) {
  Write-Warning "Node.js $nodeVersion detected. Node.js 24 or newer is recommended."
}

$pnpmCommand = Get-Command pnpm -ErrorAction SilentlyContinue
if ($pnpmCommand) {
  $pnpmExecutable = $pnpmCommand.Source
  $pnpmArguments = @()
} else {
  $corepackCommand = Get-Command corepack -ErrorAction SilentlyContinue
  if (-not $corepackCommand) {
    throw "pnpm and corepack were not found. Install Node.js 24 and retry."
  }

  Write-Host "pnpm is not on PATH. Using corepack pnpm without changing the Node.js install..." -ForegroundColor Cyan
  & $corepackCommand.Source prepare pnpm@11.19.0 --activate 2>$null | Out-Null
  $localBin = Join-Path $projectRoot ".runtime\bin"
  $pnpmShim = Join-Path $localBin "pnpm.cmd"
  New-Item -ItemType Directory -Path $localBin -Force | Out-Null
  @(
    "@echo off"
    "`"$($corepackCommand.Source)`" pnpm %*"
  ) | Set-Content -LiteralPath $pnpmShim -Encoding Ascii
  $env:PATH = "$localBin;$env:PATH"
  $pnpmExecutable = $pnpmShim
  $pnpmArguments = @()
  & $pnpmExecutable @pnpmArguments --version 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "Unable to launch pnpm through corepack. Run 'corepack pnpm --version' in this folder to diagnose."
  }
}

if (-not (Test-Path -LiteralPath (Join-Path $projectRoot ".env"))) {
  Write-Host "Creating .env from .env.example..." -ForegroundColor Cyan
  Copy-Item -LiteralPath (Join-Path $projectRoot ".env.example") -Destination (Join-Path $projectRoot ".env")
}

if (-not (Test-Path -LiteralPath (Join-Path $projectRoot "node_modules"))) {
  Write-Host "Installing dependencies for the first run..." -ForegroundColor Cyan
  & $pnpmExecutable @pnpmArguments install
  if ($LASTEXITCODE -ne 0) {
    throw "Dependency installation failed."
  }
}

if (Test-LocalPort -Port 3100) {
  Write-Warning "Worker port 3100 is already in use. Stop the old worker if startup fails."
}

Write-Host ""
Write-Host "Starting Kvali..." -ForegroundColor Green
Write-Host "Web: $appUrl"
Write-Host "Worker: http://localhost:3100/health"
Write-Host "Press Ctrl+C to stop all services."
Write-Host ""

& $pnpmExecutable @pnpmArguments dev
if ($LASTEXITCODE -ne 0) {
  throw "Kvali failed to start. Review the log above."
}
