Unicode true
Name "Kvali"
!include "MUI2.nsh"
!define MUI_ICON "${STAGE}\Kvali.ico"
!define MUI_UNICON "${STAGE}\Kvali.ico"
OutFile "${STAGE}\..\Kvali-Setup-${VERSION}-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\Kvali"
RequestExecutionLevel user
SetCompressor zlib
!include "FileFunc.nsh"
!include "WordFunc.nsh"
!include "upgrade.nsh"
!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\Kvali"
Var ExtractOnly

!define MUI_PAGE_CUSTOMFUNCTION_LEAVE CheckDirectory
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_PAGE_CUSTOMFUNCTION_PRE BeforeFinish
!define MUI_FINISHPAGE_TITLE "Kvali 安装完成"
!define MUI_FINISHPAGE_TEXT "已安装到：$\r$\n$INSTDIR"
!define MUI_FINISHPAGE_RUN "$INSTDIR\Kvali.exe"
!define MUI_FINISHPAGE_RUN_TEXT "立即启动 Kvali"
!define MUI_FINISHPAGE_SHOWREADME
!define MUI_FINISHPAGE_SHOWREADME_TEXT "创建桌面快捷方式"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION CreateDesktopShortcut
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  System::Call 'kernel32::CreateMutexW(p 0,i 0,w "Local\KvaliSetup")p.r0 ?e'
  Pop $1
  StrCmp $1 183 0 +3
  MessageBox MB_ICONEXCLAMATION "另一个 Kvali 安装程序正在运行。" /SD IDOK
  Abort
  ReadRegStr $OldLocation HKCU "${UNINSTALL}" "InstallLocation"
  ReadRegStr $OldVersion HKCU "${UNINSTALL}" "DisplayVersion"
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/UPDATE" $1
  ${IfNot} ${Errors}
    StrCpy $InApp 1
  ${EndIf}
  ClearErrors
  ${GetOptions} $0 "/EXTRACT" $1
  ${IfNot} ${Errors}
    StrCpy $ExtractOnly 1
  ${EndIf}
  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\Kvali" 0 done
  StrCpy $0 $OldLocation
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

; Avoid unpacking application files into a drive root or an unrelated folder.
Function CheckDirectory
  ${If} $InApp == 1
    ${If} $OldLocation != $INSTDIR
    ${OrIfNot} ${FileExists} "$INSTDIR\Kvali.exe"
      MessageBox MB_ICONSTOP "未找到原安装目录，请手动运行安装包。"
      Abort
    ${EndIf}
  ${EndIf}
  ${If} $OldLocation == $INSTDIR
  ${AndIf} $OldVersion != ""
  ${AndIf} ${FileExists} "$INSTDIR\Kvali.exe"
    ${VersionCompare} "$OldVersion" "${VERSION}" $0
    ${If} $0 == 1
      MessageBox MB_ICONSTOP "已安装更新版本的 Kvali，无法降级。" /SD IDOK
      Abort
    ${EndIf}
  ${EndIf}
  ${GetRoot} "$INSTDIR" $0
  StrCmp $INSTDIR "$0" invalid
  StrCmp $INSTDIR "$0\" invalid
  IfFileExists "$INSTDIR\Kvali.exe" 0 scan
  StrCmp $ExtractOnly 1 invalid
  IfFileExists "$INSTDIR\resources\app\web\ops\desktop.mjs" done
scan:
  FindFirst $0 $1 "$INSTDIR\*"
loop:
  StrCmp $1 "" empty
  StrCmp $1 "." next
  StrCmp $1 ".." next
  FindClose $0
invalid:
  MessageBox MB_OK|MB_ICONEXCLAMATION "请选择空文件夹、新建的文件夹或原 Kvali 安装目录。" /SD IDOK
  Abort
next:
  FindNext $0 $1
  Goto loop
empty:
  FindClose $0
done:
  ClearErrors
FunctionEnd

Function BeforeFinish
  ${If} $ExtractOnly == 1
    Abort
  ${EndIf}
FunctionEnd

Function CreateDesktopShortcut
  CreateShortcut "$DESKTOP\Kvali.lnk" "$INSTDIR\Kvali.exe" "" "$INSTDIR\Kvali.ico"
FunctionEnd

Section
  ${If} ${Silent}
    Call CheckDirectory
  ${EndIf}
  SetOutPath "$INSTDIR"
  ClearErrors
  GetTempFileName $Work "$INSTDIR"
  IfErrors stagingFailed
  Delete "$Work"
  CreateDirectory "$Work\old"
  SetOutPath "$Work\new"
  IfErrors stagingFailed
  SetOverwrite on
  SetDetailsPrint listonly
  File /r "${STAGE}\*"
  SetDetailsPrint both
  IfErrors stagingFailed
  IfFileExists "$Work\new\Kvali.exe" 0 stagingFailed
  IfFileExists "$Work\new\resources\app\web\ops\desktop.mjs" 0 stagingFailed
  ${If} $ExtractOnly != 1
    WriteUninstaller "$Work\new\Uninstall.exe"
    IfErrors stagingFailed
  ${EndIf}
  SetOutPath "$INSTDIR"
  Call ReplaceProgram
  Push "$Work"
  Call RemoveTree
  ${If} $ExtractOnly == 1
    Return
  ${EndIf}
  CreateShortcut "$SMPROGRAMS\Kvali.lnk" "$INSTDIR\Kvali.exe" "" "$INSTDIR\Kvali.ico"
  ${If} ${Silent}
  ${AndIf} $InApp != 1
    Call CreateDesktopShortcut
  ${EndIf}
  WriteRegStr HKCU "${UNINSTALL}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayName" "Kvali"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayIcon" "$INSTDIR\Kvali.exe"
  WriteRegStr HKCU "${UNINSTALL}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  ${If} $InApp == 1
    Exec '"$INSTDIR\Kvali.exe"'
  ${EndIf}
  Return
stagingFailed:
  SetOutPath "$TEMP"
  ${If} $Work != ""
    Push "$Work"
    Call RemoveTree
  ${EndIf}
  ${If} $InApp == 1
    MessageBox MB_ICONSTOP "无法解压新版，原程序未修改。请检查磁盘空间和目录权限。"
    Exec '"$INSTDIR\Kvali.exe"'
    Abort
  ${EndIf}
  MessageBox MB_ICONSTOP "无法解压新版。请检查磁盘空间和安装目录权限。" /SD IDOK
  Abort
SectionEnd

Section "Uninstall"
  IfFileExists "$INSTDIR\resources\app\web\ops\desktop.mjs" +2
  Abort
  ReadRegStr $0 HKCU "${UNINSTALL}" "InstallLocation"
  ${If} $0 == $INSTDIR
    Delete "$SMPROGRAMS\Kvali.lnk"
    Delete "$DESKTOP\Kvali.lnk"
    DeleteRegKey HKCU "${UNINSTALL}"
  ${EndIf}
  Delete "$INSTDIR\Uninstall.exe"
  Push "$INSTDIR\resources"
  Call un.RemoveTree
  Push "$INSTDIR\locales"
  Call un.RemoveTree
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
