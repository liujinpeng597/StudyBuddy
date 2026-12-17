; Keep the staging area on the installation volume so moves do not copy files.
Var Work
Var InApp
Var OldVersion
Var OldLocation

; NSIS 3.04 RMDir /r follows Windows junctions. Old pnpm links can point
; into the replacement installation. Unlink reparse points without walking them.
!macro SafeRemove PREFIX
Function ${PREFIX}RemoveTree
  Exch $R0
  Push $R1
  Push $R2
  Push $R3
  System::Call 'kernel32::GetFileAttributesW(w R0)i.R3'
  StrCmp $R3 -1 end
  IntOp $R1 $R3 & 0x10
  IntCmp $R1 0 file
  IntOp $R1 $R3 & 0x400
  IntCmp $R1 0 walk remove remove
walk:
  FindFirst $R1 $R2 "$R0\*"
loop:
  StrCmp $R2 "" close
  StrCmp $R2 "." next
  StrCmp $R2 ".." next
  Push "$R0\$R2"
  Call ${PREFIX}RemoveTree
next:
  FindNext $R1 $R2
  Goto loop
close:
  FindClose $R1
remove:
  RMDir "$R0"
  Goto end
file:
  Delete "$R0"
end:
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd
!macroend
!insertmacro SafeRemove ""
!insertmacro SafeRemove "un."

Function CloseKvali
  ; Only ask the window belonging to this installation to close. Electron
  ; handles unsaved documents, and we never terminate a process by name.
  StrCpy $0 0
loop:
  System::Call 'user32::FindWindowExW(p 0,p r0,w "Chrome_WidgetWin_1",p 0)p.r0'
  StrCmp $0 0 done
  System::Call 'user32::GetWindowThreadProcessId(p r0,*i .r1)'
  System::Call 'kernel32::OpenProcess(i 0x1000,i 0,i r1)p.r2'
  StrCmp $2 0 loop
  StrCpy $3 ""
  System::Call 'kernel32::QueryFullProcessImageNameW(p r2,i 0,w .r3,*i ${NSIS_MAX_STRLEN})i.r4'
  System::Call 'kernel32::CloseHandle(p r2)'
  StrCmp $4 0 loop
  StrCmp $3 "$INSTDIR\Kvali.exe" 0 loop
  System::Call 'user32::IsWindowVisible(p r0)i.r4'
  StrCmp $4 0 loop
  System::Call 'kernel32::OpenProcess(i 0x100000,i 0,i r1)p.r2'
  System::Call 'user32::PostMessageW(p r0,i ${WM_CLOSE},p 0,p 0)'
  StrCmp $2 0 done
  System::Call 'kernel32::WaitForSingleObject(p r2,i 20000)i.r4'
  System::Call 'kernel32::CloseHandle(p r2)'
  StrCmp $4 0 done
  Push "$Work"
  Call RemoveTree
  MessageBox MB_ICONEXCLAMATION "Kvali 仍在运行，本次更新已取消。请保存笔记后重试。" /SD IDOK
  Abort
done:
FunctionEnd

; Use an explicit list for older releases which did not ship a file manifest.
; Never glob unrelated files in a directory chosen by the user.
!macro SaveItem ITEM
  ${If} ${FileExists} "$INSTDIR\${ITEM}"
    ClearErrors
    Rename "$INSTDIR\${ITEM}" "$Work\old\${ITEM}"
    IfErrors restore
  ${EndIf}
!macroend

; Restore every item that actually made it into the backup.
Function RestorePrevious
  FindFirst $0 $1 "$Work\old\*"
loop:
  StrCmp $1 "" done
  StrCmp $1 "." next
  StrCmp $1 ".." next
  ClearErrors
  Rename "$Work\old\$1" "$INSTDIR\$1"
  IfErrors failed
next:
  FindNext $0 $1
  Goto loop
failed:
  FindClose $0
  MessageBox MB_ICONSTOP "无法完整还原旧版。请保留备份目录并关闭 Kvali 后重试。$\r$\n$Work\old"
  Abort
done:
  FindClose $0
FunctionEnd

Function ReplaceProgram
  IfFileExists "$INSTDIR\Kvali.exe" 0 install
  DetailPrint "正在等待 Kvali 保存笔记并退出…"
  Call CloseKvali
  StrCpy $5 150
wait:
  ClearErrors
  Rename "$INSTDIR\Kvali.exe" "$Work\old\Kvali.exe"
  IfErrors 0 backup
  Sleep 100
  IntOp $5 $5 - 1
  IntCmp $5 0 restore restore wait
backup:
  !insertmacro SaveItem "resources"
  !insertmacro SaveItem "locales"
  !insertmacro SaveItem "Kvali.ico"
  !insertmacro SaveItem "Uninstall.exe"
  !insertmacro SaveItem "chrome_100_percent.pak"
  !insertmacro SaveItem "chrome_200_percent.pak"
  !insertmacro SaveItem "d3dcompiler_47.dll"
  !insertmacro SaveItem "dxcompiler.dll"
  !insertmacro SaveItem "dxil.dll"
  !insertmacro SaveItem "electron_wer.dll"
  !insertmacro SaveItem "ffmpeg.dll"
  !insertmacro SaveItem "icudtl.dat"
  !insertmacro SaveItem "libEGL.dll"
  !insertmacro SaveItem "libGLESv2.dll"
  !insertmacro SaveItem "LICENSE"
  !insertmacro SaveItem "LICENSES.chromium.html"
  !insertmacro SaveItem "resources.pak"
  !insertmacro SaveItem "snapshot_blob.bin"
  !insertmacro SaveItem "v8_context_snapshot.bin"
  !insertmacro SaveItem "version"
  !insertmacro SaveItem "vk_swiftshader_icd.json"
  !insertmacro SaveItem "vk_swiftshader.dll"
  !insertmacro SaveItem "vulkan-1.dll"
install:
  DetailPrint "正在替换程序文件…"
  Push ""
  FindFirst $0 $1 "$Work\new\*"
loop:
  StrCmp $1 "" done
  StrCmp $1 "." next
  StrCmp $1 ".." next
  StrCmp $1 "Kvali.exe" next
  ClearErrors
  Rename "$Work\new\$1" "$INSTDIR\$1"
  IfErrors undo
  Push $1
next:
  FindNext $0 $1
  Goto loop
done:
  FindClose $0
  ; Publish the executable last, when all dependencies are present.
  ClearErrors
  Rename "$Work\new\Kvali.exe" "$INSTDIR\Kvali.exe"
  IfErrors rollback
discard:
  Pop $1
  StrCmp $1 "" success discard
success:
  Return
undo:
  FindClose $0
rollback:
  Pop $1
  StrCmp $1 "" restore
  ClearErrors
  Rename "$INSTDIR\$1" "$Work\new\$1"
  IfErrors 0 rollback
  MessageBox MB_ICONSTOP "还原失败，原始文件已保留在 $Work\old"
  Abort
restore:
  Call RestorePrevious
  Push "$Work"
  Call RemoveTree
  ${If} $InApp == 1
    MessageBox MB_ICONEXCLAMATION "更新未完成，已还原原版本。请稍后重试。"
    Exec '"$INSTDIR\Kvali.exe"'
  ${Else}
    MessageBox MB_ICONEXCLAMATION "安装未完成，已保留原版本。请保存笔记、退出 Kvali 并检查目录权限后重试。" /SD IDOK
  ${EndIf}
  Abort
FunctionEnd
