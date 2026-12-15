$ErrorActionPreference = "Stop"
$projectRoot = $PSScriptRoot
Set-Location -LiteralPath $projectRoot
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

if (-not (Test-Path -LiteralPath (Join-Path $projectRoot "node_modules"))) {
  Write-Host "Installing dependencies for the first run..." -ForegroundColor Cyan
  & $pnpmExecutable @pnpmArguments install
  if ($LASTEXITCODE -ne 0) {
    throw "Dependency installation failed."
  }
}

& $pnpmExecutable @pnpmArguments dev
if ($LASTEXITCODE -ne 0) {
  throw "Kvali failed to start. Review the log above."
}
