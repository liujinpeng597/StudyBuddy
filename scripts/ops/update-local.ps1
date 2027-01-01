$ErrorActionPreference = 'Stop'
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1" -Force
Get-Command Get-FileHash -ErrorAction Stop | Out-Null
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$version = (Get-Content -Raw -LiteralPath "$root\package.json" | ConvertFrom-Json).version
$setup = Get-Item -LiteralPath "$root\dist\Kvali-Setup-$version-x64.exe"
$registry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Kvali'
$installed = Get-ItemProperty -LiteralPath $registry
$dir = Get-Item -LiteralPath $installed.InstallLocation
$dest = $dir.FullName
$manifest = "$dest\resources\app\package.json"
$data = Join-Path $env:LOCALAPPDATA 'Kvali'
if ($dir.LinkType -or !(Test-Path -LiteralPath "$dest\Kvali.exe") -or
    (Get-Content -Raw -LiteralPath $manifest | ConvertFrom-Json).name -ne 'Kvali' -or
    [version]$installed.DisplayVersion -gt [version]$version -or
    $dest.StartsWith($data + '\',[StringComparison]::OrdinalIgnoreCase) -or
    $data.StartsWith($dest + '\',[StringComparison]::OrdinalIgnoreCase) -or $dest -eq $data) {
    throw 'Unexpected installation or downgrade'
}
function Assert-KvaliClosed {
    if (Get-Process -Name Kvali -ErrorAction SilentlyContinue) {
        throw 'Save your work and exit Kvali before updating. No process was killed.'
    }
}
function Get-KvaliSnapshot([string]$folder) {
    Get-ChildItem -LiteralPath $folder -Recurse -File -Force | ForEach-Object {
        $_.FullName.Substring($folder.Length) + ' ' + (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
    }
}
Assert-KvaliClosed
if (Test-Path -LiteralPath $data) {
    if ((Get-Item -LiteralPath $data).LinkType -or (Get-ChildItem -LiteralPath $data -Recurse -Force -Attributes ReparsePoint)) {
        throw 'Unexpected link in data directory'
    }
    $backup = Join-Path $env:LOCALAPPDATA ("Kvali-Backups\" + $installed.DisplayVersion + '-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    New-Item -ItemType Directory -Path $backup | Out-Null
    robocopy.exe $data $backup /E /XJ /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw 'Backup failed' }
    $before = @(Get-KvaliSnapshot $data)
    if ($before.Count -and (Compare-Object $before @(Get-KvaliSnapshot $backup))) { throw 'Backup mismatch' }
    Write-Output "Verified backup $backup ($($before.Count) files)"
}
Assert-KvaliClosed
# Run outside the source tree, like a downloaded update. Verify the staged copy first.
$stage = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ("Kvali-" + [guid]::NewGuid()))
$copy = Join-Path $stage.FullName $setup.Name
try {
    Copy-Item -LiteralPath $setup.FullName -Destination $copy
    if ((Get-FileHash -LiteralPath $copy).Hash -ne (Get-FileHash -LiteralPath $setup.FullName).Hash) {
        throw 'Installer copy mismatch'
    }
    Assert-KvaliClosed
    $process = Start-Process -FilePath $copy -WorkingDirectory $stage.FullName -ArgumentList "/S /D=$dest" -PassThru -Wait -WindowStyle Hidden
} finally {
    if (Test-Path -LiteralPath $copy) { Remove-Item -LiteralPath $copy }
    Remove-Item -LiteralPath $stage.FullName
}
if ($process.ExitCode -ne 0 -or (Get-ItemProperty -LiteralPath $registry).DisplayVersion -ne $version -or
    (Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json).version -ne $version) { throw 'Upgrade failed' }
if ($before.Count -and (Compare-Object $before @(Get-KvaliSnapshot $data))) { throw "Data changed. Backup $backup" }
Write-Output "Verified Kvali $version in $dest and unchanged data"
exit 0
