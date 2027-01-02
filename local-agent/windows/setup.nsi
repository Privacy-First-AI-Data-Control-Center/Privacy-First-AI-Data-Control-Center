Unicode True
!include "MUI2.nsh"
!include "x64.nsh"
Name "Privacy First Agent (Preview)"
OutFile "PrivacyFirstAgent-Setup-x64.exe"
InstallDir "$LOCALAPPDATA\PrivacyFirstAgent"
RequestExecutionLevel user
SetCompressor /SOLID lzma
!define MUI_WELCOMEPAGE_TEXT "Install the local agent for this Windows account. Node.js is included. No administrator access or automatic startup is required.$\r$\n$\r$\nYou will need your trusted backend URL and a one-time device code. This preview does not install AI tool hooks."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION Launch
!define MUI_FINISHPAGE_RUN_TEXT "Start agent and connect this PC"
!insertmacro MUI_PAGE_FINISH
!define MUI_UNCONFIRMPAGE_TEXT_TOP "Close the agent first. Uninstall removes the local pairing and queued records. Revoke the device separately in your dashboard."
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!define REG "Software\Microsoft\Windows\CurrentVersion\Uninstall\PrivacyFirstAgent"
Function .onInit
 StrCpy $INSTDIR "$LOCALAPPDATA\PrivacyFirstAgent"
 ${IfNot} ${RunningX64}
 MessageBox MB_OK 'Windows x64 is required.'
 Abort
 ${EndIf}
FunctionEnd
Section
 SetOutPath "$INSTDIR\app"
 File /r "payload\*.*"
 WriteUninstaller "$INSTDIR\Uninstall.exe"
 CreateShortcut "$SMPROGRAMS\Privacy First Agent.lnk" "$INSTDIR\app\node.exe" '--no-warnings "$INSTDIR\app\windows\launcher.mjs"'
 WriteRegStr HKCU "${REG}" "DisplayName" "Privacy First Agent (Preview)"
 WriteRegStr HKCU "${REG}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd
Function Launch
 SetOutPath "$INSTDIR\app"
 Exec '"$INSTDIR\app\node.exe" --no-warnings "$INSTDIR\app\windows\launcher.mjs"'
FunctionEnd
Section "Uninstall"
 StrCpy $INSTDIR "$LOCALAPPDATA\PrivacyFirstAgent"
 Delete "$SMPROGRAMS\Privacy First Agent.lnk"
 RMDir /r "$INSTDIR\app"
 Delete "$INSTDIR\state\device.dpapi"
 Delete "$INSTDIR\state\*.key"
 Delete "$INSTDIR\state\queue-win-*.db*"
 RMDir "$INSTDIR\state"
 Delete "$INSTDIR\Uninstall.exe"
 RMDir "$INSTDIR"
 DeleteRegKey HKCU "${REG}"
SectionEnd
