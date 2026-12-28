Unicode True
!include "x64.nsh"
!include "LogicLib.nsh"
!define PROGID "Classy.Editor.Markdown"
!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\ClassyEditor"
!define WEBVIEW "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
Name "Classy Editor"
OutFile "Classy-Editor.exe"
Icon "classy.ico"
InstallDir "$LOCALAPPDATA\Programs\Classy Editor"
RequestExecutionLevel user
SetCompressor /SOLID lzma
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "Classy Editor requires 64-bit Windows." /SD IDOK
    Abort
  ${EndIf}
  ; The Evergreen runtime may be installed for this user or for the machine.
  SetRegView 32
  ReadRegStr $0 HKCU "${WEBVIEW}" "pv"
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    ReadRegStr $0 HKLM "${WEBVIEW}" "pv"
    ${If} $0 == ""
    ${OrIf} $0 == "0.0.0.0"
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "Install Microsoft Edge WebView2 Runtime, then run this installer again. Open the download page?" /SD IDCANCEL IDCANCEL done
      ExecShell "open" "https://developer.microsoft.com/microsoft-edge/webview2/"
      done:
      Abort
    ${EndIf}
  ${EndIf}
FunctionEnd

Section "Classy Editor"
  SetRegView 64
  SetOutPath "$INSTDIR"
  File "classy-editor.exe"
  File "classy-sync.exe"
  File "classy-drive.exe"
  File "LICENSE.txt"
  !if /FileExists "WebView2Loader.dll"
    File "WebView2Loader.dll"
  !endif
  WriteUninstaller "$INSTDIR\uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Classy Editor.lnk" "$INSTDIR\classy-editor.exe"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayName" "Classy Editor"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayIcon" "$INSTDIR\classy-editor.exe"
  WriteRegStr HKCU "${UNINSTALL}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "Software\Classes\app.classy.editor" "" "URL:Classy Editor"
  WriteRegStr HKCU "Software\Classes\app.classy.editor" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\app.classy.editor\shell\open\command" "" '"$INSTDIR\classy-editor.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\${PROGID}" "" "Markdown document"
  WriteRegStr HKCU "Software\Classes\${PROGID}\shell\open\command" "" '"$INSTDIR\classy-editor.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\${PROGID}\DefaultIcon" "" '"$INSTDIR\classy-editor.exe",0'
  WriteRegStr HKCU "Software\Classes\.md\OpenWithProgids" "${PROGID}" ""
  WriteRegStr HKCU "Software\Classes\.markdown\OpenWithProgids" "${PROGID}" ""
  WriteRegStr HKCU "Software\Classes\.mdown\OpenWithProgids" "${PROGID}" ""
  System::Call 'shell32::SHChangeNotify(i 0x8000000, i 0, p 0, p 0)'
SectionEnd

Section "Uninstall"
  SetRegView 64
  Delete "$SMPROGRAMS\Classy Editor.lnk"
  DeleteRegValue HKCU "Software\Classes\.md\OpenWithProgids" "${PROGID}"
  DeleteRegValue HKCU "Software\Classes\.markdown\OpenWithProgids" "${PROGID}"
  DeleteRegValue HKCU "Software\Classes\.mdown\OpenWithProgids" "${PROGID}"
  DeleteRegKey HKCU "Software\Classes\${PROGID}"
  ReadRegStr $0 HKCU "Software\Classes\app.classy.editor\shell\open\command" ""
  ${If} $0 == '"$INSTDIR\classy-editor.exe" "%1"'
    DeleteRegKey HKCU "Software\Classes\app.classy.editor"
  ${EndIf}
  DeleteRegKey HKCU "${UNINSTALL}"
  Delete "$INSTDIR\classy-editor.exe"
  Delete "$INSTDIR\classy-sync.exe"
  Delete "$INSTDIR\classy-drive.exe"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\LICENSE.txt"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  System::Call 'shell32::SHChangeNotify(i 0x8000000, i 0, p 0, p 0)'
SectionEnd
