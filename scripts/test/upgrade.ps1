# Run with PowerShell 7 after pnpm build. Test only the temporary installer and payload.
Set-Location -LiteralPath (Join-Path $PSScriptRoot '../..')
$ErrorActionPreference="Stop"
$base=(New-Item -ItemType Directory -Path '.runtime/update-check' -Force).FullName
$compiler=(Get-Item -LiteralPath '.runtime/nsis/makensis.exe').FullName
$base=Join-Path $base ([guid]::NewGuid().ToString('N').Substring(0,7))
$stage="$base\stage"
$new=New-Item -ItemType Directory -Path "$stage\resources\app\web\ops" -Force
Copy-Item -LiteralPath '.runtime/nsis/Contrib/Graphics/Icons/modern-install.ico' -Destination "$stage\Kvali.ico"
Set-Content -LiteralPath "$new\desktop.mjs" 'new'
Set-Content -LiteralPath "$stage\version" 'new'
Set-Content -LiteralPath "$stage\z-test" 'new'
$stub=@'
Unicode true
RequestExecutionLevel user
SilentInstall silent
OutFile "${STAGE}\Kvali.exe"
Section
  FileOpen $0 "$EXEDIR\started.txt" w
  FileWrite $0 "ok"
  FileClose $0
SectionEnd
'@
Set-Content -LiteralPath "$base\stub.nsi" -Value $stub -Encoding utf8
& $compiler /V2 /INPUTCHARSET UTF8 "/DSTAGE=$stage" "$base\stub.nsi"
if($LASTEXITCODE){throw "stub"}
# Redirect shell integration and enforce the exact destination even if argument parsing fails.
$src=Get-Content -LiteralPath apps/desktop/setup.nsi -Raw -Encoding utf8
$src=$src.Replace('$DESKTOP\Kvali.lnk','$INSTDIR\desktop.lnk').Replace('$SMPROGRAMS\Kvali.lnk','$INSTDIR\menu.lnk')
$src=$src -replace '(?m)^  WriteRegStr .*$',''
$src=$src.Replace('ReadRegStr $OldLocation HKCU "${UNINSTALL}" "InstallLocation"','StrCpy $OldLocation "$INSTDIR"').Replace('ReadRegStr $OldVersion HKCU "${UNINSTALL}" "DisplayVersion"','StrCpy $OldVersion "0.1.4"')
$src=$src.Replace('  SetOutPath "$INSTDIR"', '  StrCmp $INSTDIR "${TARGET}" +2@N  Abort@N  SetOutPath "$INSTDIR"')
$src=$src.Replace('@N',[Environment]::NewLine)
if($src -match 'WriteRegStr|\$DESKTOP|\$SMPROGRAMS' -or !$src.Contains('StrCmp $INSTDIR "${TARGET}" +2')){throw "sandbox"}
Set-Content -LiteralPath "$base\fixture.nsi" -Value $src -Encoding utf8
Copy-Item -LiteralPath apps/desktop/upgrade.nsh -Destination $base
foreach($mode in 'update','rollback','downgrade') {
  $target="$base\测试 $mode"
  $old=New-Item -ItemType Directory -Path "$target\resources\app\web\ops" -Force
  Set-Content -LiteralPath "$old\desktop.mjs" 'old'
  Set-Content -LiteralPath "$target\Kvali.exe" 'old'
  Set-Content -LiteralPath "$target\version" 'old'
  Set-Content -LiteralPath "$target\私人.md" 'notes'
  Set-Content -LiteralPath "$target\resources\old.txt" 'old'
  # Simulate the dependency junctions created when the old renderer runs.
  $external=New-Item -ItemType Directory -Path "$base\$mode-sentinel"
  Set-Content -LiteralPath "$external\sentinel.txt" 'safe'
  $null=New-Item -ItemType Junction -Path "$target\resources\junction" -Target $external.FullName
  $v='0.1.5'
  $installerOptions="/S /D=$target"
  if($mode -eq 'update'){$installerOptions="/S /UPDATE /D=$target"}
  if($mode -eq 'rollback'){Set-Content -LiteralPath "$target\z-test" 'occupied'}
  if($mode -eq 'downgrade'){$v='0.1.3'}
  & $compiler /V2 /INPUTCHARSET UTF8 "/DSTAGE=$stage" "/DVERSION=$v" "/DTARGET=$target" "$base\fixture.nsi"
  if($LASTEXITCODE){throw "compile"}
  $p=Start-Process -FilePath "$base\Kvali-Setup-$v-x64.exe" -ArgumentList $installerOptions -WindowStyle Hidden -PassThru
  if(!$p.WaitForExit(12000)){ $p.Kill();throw "fixture timed out $mode"}
  if($mode -eq 'update'){
    for($i=0; $i -lt 50 -and !(Test-Path -LiteralPath "$target\started.txt"); $i++){Start-Sleep -Milliseconds 100}
  }
  $started=Test-Path -LiteralPath "$target\started.txt"
  $ver=Get-Content -LiteralPath "$target\version"
  $stale=Test-Path -LiteralPath "$target\resources\old.txt"
  $safe=Test-Path -LiteralPath "$external\sentinel.txt"
  $shortcut=Test-Path -LiteralPath "$target\desktop.lnk"
  Write-Output "$mode v=$ver started=$started old=$stale sentinel=$safe shortcut=$shortcut exit=$($p.ExitCode)"
  if($mode -eq 'rollback' -and (Get-Content -LiteralPath "$target\z-test") -ne 'occupied'){throw 'collision overwritten'}
  if(!$safe -or !(Test-Path -LiteralPath "$target\私人.md")){throw "safety"}
  if($mode -eq 'update'){if($p.ExitCode -or !$started -or $stale -or $ver -ne 'new' -or $shortcut){throw "failed $mode"}}
  elseif(!$p.ExitCode -or $started -or !$stale -or $ver -ne 'old'){throw "failed $mode"}
}
