Unicode True
!include "MUI2.nsh"
!include "x64.nsh"
Name "Privacy First Agent"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\PrivacyFirstAgent"
RequestExecutionLevel user
SetCompressor zlib
SetDatablockOptimize off
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION Launch
!define MUI_FINISHPAGE_RUN_TEXT "Start agent and connect this PC"
!insertmacro MUI_PAGE_FINISH
!define MUI_UNCONFIRMPAGE_TEXT_TOP "Disconnect this PC and remove agent files. Revoke the device separately in your dashboard."
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!define REG "Software\Microsoft\Windows\CurrentVersion\Uninstall\PrivacyFirstAgent"
!define APP "$INSTDIR\app\PrivacyFirstAgent.exe"
Function .onInit
 StrCpy $INSTDIR "$LOCALAPPDATA\PrivacyFirstAgent"
 ${IfNot} ${RunningX64}
 MessageBox MB_OK 'Windows x64 is required.'
 Abort
 ${EndIf}
FunctionEnd
!macro StopAgent action
 ClearErrors
 StrCpy $0 1
 ExecWait '"${APP}" --${action}' $0
 IfErrors failed
 StrCmp $0 0 stopped
 failed:
 MessageBox MB_OK|MB_ICONSTOP 'Could not ${action}. Check the agent, then retry.' /SD IDOK
 Abort
 stopped:
!macroend
Section
 IfFileExists "${APP}" upgrade fresh
 upgrade:
 !insertmacro StopAgent quit
 fresh:
 RMDir /r "$INSTDIR\new"
 SetOutPath "$INSTDIR\new"
 File /r "payload\*.*"
 SetOutPath "$INSTDIR"
 IfFileExists "$INSTDIR\app\*.*" 0 replace
 ClearErrors
 Rename "$INSTDIR\app" "$INSTDIR\previous"
 IfErrors locked
 replace:
 ClearErrors
 Rename "$INSTDIR\new" "$INSTDIR\app"
 IfErrors 0 installed
 Rename "$INSTDIR\previous" "$INSTDIR\app"
 locked:
 MessageBox MB_OK|MB_ICONSTOP 'Close the agent and retry installation.' /SD IDOK
 Abort
 installed:
 RMDir /r "$INSTDIR\previous"
 WriteUninstaller "$INSTDIR\Uninstall.exe"
 CreateShortcut "$SMPROGRAMS\Privacy First Agent.lnk" "${APP}"
 WriteRegStr HKCU "${REG}" "DisplayName" "Privacy First Agent"
 WriteRegStr HKCU "${REG}" "DisplayVersion" "${VERSION}"
 WriteRegStr HKCU "${REG}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd
Function Launch
 SetOutPath "$INSTDIR\app"
 Exec '"${APP}"'
FunctionEnd
Section "Uninstall"
 StrCpy $INSTDIR "$LOCALAPPDATA\PrivacyFirstAgent"
 !insertmacro StopAgent disconnect
 Delete "$SMPROGRAMS\Privacy First Agent.lnk"
 RMDir /r "$INSTDIR\app"
 Delete "$INSTDIR\Uninstall.exe"
 RMDir "$INSTDIR"
 DeleteRegKey HKCU "${REG}"
SectionEnd
