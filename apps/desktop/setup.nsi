Unicode true
Name "Kvali"
Icon "${STAGE}\Kvali.ico"
UninstallIcon "${STAGE}\Kvali.ico"
OutFile "${STAGE}\..\Kvali-Setup-${VERSION}-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\Kvali"
RequestExecutionLevel user
SetCompressor zlib
!include "FileFunc.nsh"
!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\Kvali"

Function .onInit
  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\Kvali" 0 done
  ReadRegStr $0 HKCU "${UNINSTALL}" "InstallLocation"
  StrCmp $0 "" fresh
  IfFileExists "$0\Kvali.exe" 0 fresh
  StrCpy $INSTDIR "$0"
  Return
fresh:
  IfFileExists "D:\*.*" 0 done
  IfFileExists "D:\Kvali\*.*" done
  StrCpy $INSTDIR "D:\Kvali"
done:
FunctionEnd

Section
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /r "${STAGE}\*"
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/EXTRACT" $1
  IfErrors +2
  Return
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Kvali.lnk" "$INSTDIR\Kvali.exe" "" "$INSTDIR\Kvali.ico"
  CreateShortcut "$DESKTOP\Kvali.lnk" "$INSTDIR\Kvali.exe" "" "$INSTDIR\Kvali.ico"
  WriteRegStr HKCU "${UNINSTALL}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayName" "Kvali"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayIcon" "$INSTDIR\Kvali.exe"
  WriteRegStr HKCU "${UNINSTALL}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd

Section "Uninstall"
  IfFileExists "$INSTDIR\resources\app\web\ops\desktop.mjs" +2
  Abort
  Delete "$SMPROGRAMS\Kvali.lnk"
  Delete "$DESKTOP\Kvali.lnk"
  DeleteRegKey HKCU "${UNINSTALL}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\locales"
  Delete "$INSTDIR\Kvali.ico"
  Delete "$INSTDIR\Kvali.exe"
  Delete "$INSTDIR\*.dll"
  Delete "$INSTDIR\*.pak"
  Delete "$INSTDIR\*.bin"
  Delete "$INSTDIR\icudtl.dat"
  Delete "$INSTDIR\vk_swiftshader_icd.json"
  Delete "$INSTDIR\LICENSE"
  Delete "$INSTDIR\LICENSES.chromium.html"
  Delete "$INSTDIR\version"
  RMDir "$INSTDIR"
SectionEnd
