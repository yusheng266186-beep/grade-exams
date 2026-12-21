Unicode True
!include "MUI2.nsh"
!include "x64.nsh"
Name "自动阅卷"
SetFont "SimSun" 9
OutFile "${DEST}"
BrandingText "自动阅卷  ·  ${VERSION}"
InstallDir "$LOCALAPPDATA\Programs\AutoGrading"
RequestExecutionLevel user
SetCompressor zlib
ShowInstDetails nevershow
ShowUninstDetails nevershow
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "自动阅卷"
VIAddVersionKey "FileDescription" "自动阅卷安装程序"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "yusheng266186-beep"
!define MUI_ICON "${ICONFILE}"
!define MUI_UNICON "${ICONFILE}"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${ARTDIR}/welcome.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${ARTDIR}/welcome.bmp"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP "${ARTDIR}/banner.bmp"
!define MUI_HEADERIMAGE_UNBITMAP "${ARTDIR}/banner.bmp"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "安装自动阅卷"
!define MUI_WELCOMEPAGE_TEXT "安装包包含阅卷引擎、Node.js、独立阅卷窗口、豆包 CLI 和 CodeBuddy CLI。$\r$\n$\r$\n安装时无需联网。使用在线阅卷或模型服务时，请登录对应账号。$\r$\n$\r$\n本程序仅安装到当前用户目录。升级前请先关闭已运行的自动阅卷。"
!define MUI_FINISHPAGE_RUN "$INSTDIR\AutoGrading.exe"
!define MUI_FINISHPAGE_RUN_TEXT "打开自动阅卷"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\AutoGrading"
Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "此版本需要 64 位 Windows。"
    Abort
  ${EndIf}
FunctionEnd
Section "安装"
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File /r "${APPDIR}/*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortCut "$SMPROGRAMS\自动阅卷.lnk" "$INSTDIR\AutoGrading.exe" "" "$INSTDIR\AutoGrading.exe" 0
  CreateShortCut "$DESKTOP\自动阅卷.lnk" "$INSTDIR\AutoGrading.exe" "" "$INSTDIR\AutoGrading.exe" 0
  WriteRegStr HKCU "${KEY}" "DisplayName" "自动阅卷"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\AutoGrading.exe"
  WriteRegStr HKCU "${KEY}" "Publisher" "yusheng266186-beep"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
SectionEnd
Section "Uninstall"
  SetShellVarContext current
  Delete "$SMPROGRAMS\自动阅卷.lnk"
  Delete "$DESKTOP\自动阅卷.lnk"
  DeleteRegKey HKCU "${KEY}"
  !include "${UNINSTALL}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
