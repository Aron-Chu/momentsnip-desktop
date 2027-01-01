; Installs Momentsnip and Tiltup for one Windows account. No administrator rights.
; Built by build.py, which writes files.nsh from a finished ZIP.
Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetDateSave off
Name "Momentsnip"
OutFile "${OUT}"
BrandingText " "
ShowInstDetails nevershow
ShowUninstDetails nevershow

!include MUI2.nsh
!include LogicLib.nsh
!include FileFunc.nsh
!include x64.nsh
!include nsDialogs.nsh
!include Sections.nsh

!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Momentsnip"
!define HOST "com.momentsnip.preview"
!define HOSTKEY "Software\Google\Chrome\NativeMessagingHosts\${HOST}"
!define UNEXE "Uninstall Momentsnip.exe"

; The check never writes to the real registry or Start menu. It keeps them in a folder.
!ifdef QA
  !macro Reg name value
    WriteINIStr "$INSTDIR\..\registry.ini" uninstall "${name}" "${value}"
  !macroend
  !macro RegSize value
    WriteINIStr "$INSTDIR\..\registry.ini" uninstall EstimatedSize "${value}"
  !macroend
  !macro RegGone
    DeleteINISec "$INSTDIR\..\registry.ini" uninstall
  !macroend
  !macro PlaceRead var
    ReadINIStr ${var} "$INSTDIR\..\registry.ini" uninstall InstallLocation
  !macroend
  !macro HostRead var
    ReadINIStr ${var} "$INSTDIR\..\registry.ini" chrome host
  !macroend
  !macro HostWrite value
    WriteINIStr "$INSTDIR\..\registry.ini" chrome host "${value}"
  !macroend
  !macro HostGone
    DeleteINISec "$INSTDIR\..\registry.ini" chrome
  !macroend
  !macro Places
    StrCpy $Local "$INSTDIR\..\Local"
    StrCpy $Start "$INSTDIR\..\Start"
  !macroend
!else
  !macro Reg name value
    WriteRegStr HKCU "${UNKEY}" "${name}" "${value}"
  !macroend
  !macro RegSize value
    WriteRegDWORD HKCU "${UNKEY}" EstimatedSize ${value}
    WriteRegDWORD HKCU "${UNKEY}" NoModify 1
    WriteRegDWORD HKCU "${UNKEY}" NoRepair 1
  !macroend
  !macro RegGone
    DeleteRegKey HKCU "${UNKEY}"
  !macroend
  !macro PlaceRead var
    ReadRegStr ${var} HKCU "${UNKEY}" InstallLocation
  !macroend
  !macro HostRead var
    ReadRegStr ${var} HKCU "${HOSTKEY}" ""
  !macroend
  !macro HostWrite value
    WriteRegStr HKCU "${HOSTKEY}" "" "${value}"
  !macroend
  !macro HostGone
    DeleteRegKey HKCU "${HOSTKEY}"
  !macroend
  !macro Places
    StrCpy $Local "$LOCALAPPDATA"
    StrCpy $Start "$SMPROGRAMS"
  !macroend
  InstallDirRegKey HKCU "${UNKEY}" "InstallLocation"
!endif
InstallDir "$LOCALAPPDATA\Programs\Momentsnip"

VIProductVersion "${NUMBERS}"
VIAddVersionKey ProductName "Momentsnip"
VIAddVersionKey FileDescription "Momentsnip and Tiltup setup"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey ProductVersion "${VERSION}"
VIAddVersionKey LegalCopyright "See the licences in the Notices folder"

!ifdef SIGN
  !uninstfinalize '${SIGN}' = 0
  !finalize '${SIGN}' = 0
!else ifdef EXPORT_UNINSTALLER
  !uninstfinalize 'cmd.exe /D /C copy /B /Y "%1" "${EXPORT_UNINSTALLER}"' = 0
!else ifdef EMBED_UNINSTALLER
  !uninstfinalize 'cmd.exe /D /C copy /B /Y "${EMBED_UNINSTALLER}" "%1"' = 0
!endif

Var Local
Var Start
Var Dialog
Var ToolsBox
Var DataBox
Var DropTools
Var DropData

!define MUI_ICON "${HERE}\..\icons\icon.ico"
!define MUI_UNICON "${HERE}\..\icons\icon.ico"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${ART}"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${ART}"

!ifdef SIGN | EMBED_UNINSTALLER
  !define TRUST ""
!else
  !define TRUST "$\r$\n$\r$\nThis preview is unsigned. Only carry on if you got it from someone you trust."
!endif
!define MUI_WELCOMEPAGE_TITLE "Momentsnip and Tiltup"
!define MUI_WELCOMEPAGE_TEXT "Save the part of a video you want, then turn it into a finished post.$\r$\n$\r$\nThis installs both for your Windows account only, about ${SIZE} MB. It needs no administrator rights and downloads nothing.${TRUST}"
!insertmacro MUI_PAGE_WELCOME
!define MUI_COMPONENTSPAGE_NODESC
!define MUI_COMPONENTSPAGE_TEXT_TOP "Most people can leave this as it is."
!define MUI_COMPONENTSPAGE_TEXT_COMPLIST "Choose what to add:"
!insertmacro MUI_PAGE_COMPONENTS
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE FolderChosen
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "Momentsnip is ready"
!define MUI_FINISHPAGE_TEXT "Find Momentsnip and Tiltup in the Start menu.$\r$\n$\r$\nThe first time, Momentsnip may ask to set up the video tools it needs. It downloads nothing until you say so."
!define MUI_FINISHPAGE_RUN "$INSTDIR\momentsnip-desktop.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Open Momentsnip"
!define MUI_FINISHPAGE_NOREBOOTSUPPORT
!insertmacro MUI_PAGE_FINISH

UninstPage custom un.AskPage un.AskLeave
!define MUI_UNINSTFILESPAGE_FINISHHEADER_TEXT "Momentsnip is removed"
!define MUI_UNINSTFILESPAGE_FINISHHEADER_SUBTEXT "Your clips and finished videos are still where you saved them."
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

!macro CloseFirst un
; Something running from this folder keeps its file open, so ask for it to be closed.
Function ${un}CloseFirst
  again:
  StrCpy $1 0
  ${If} ${FileExists} "$INSTDIR\momentsnip-desktop.exe"
    ClearErrors
    FileOpen $0 "$INSTDIR\momentsnip-desktop.exe" a
    ${If} ${Errors}
      StrCpy $1 1
    ${Else}
      FileClose $0
    ${EndIf}
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\momentsnip-mcp.exe"
    ClearErrors
    FileOpen $0 "$INSTDIR\momentsnip-mcp.exe" a
    ${If} ${Errors}
      StrCpy $1 1
    ${Else}
      FileClose $0
    ${EndIf}
  ${EndIf}
  ${If} $1 = 1
    MessageBox MB_RETRYCANCEL|MB_ICONINFORMATION "Momentsnip or Tiltup is still open. Finish what you’re doing, close both windows, then choose Retry." /SD IDCANCEL IDRETRY again
    SetErrorLevel 2
    Quit
  ${EndIf}
FunctionEnd
!macroend
!insertmacro CloseFirst ""
!insertmacro CloseFirst "un."

; Only a new or empty folder, or one that already holds Momentsnip, so nothing else is ever mixed in.
Function CheckFolder
  StrCpy $1 ""
  ${If} ${FileExists} "$INSTDIR\${UNEXE}"
    Return
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\*.*"
    ${DirState} "$INSTDIR" $0
    ${If} $0 <> 0
      StrCpy $1 "used"
    ${EndIf}
  ${EndIf}
FunctionEnd

; Windows keeps other accounts out of a person’s own folder, but often not out of one made on a drive.
; Whoever can change the program there could have it do anything the next time it is opened.
; An update goes where Momentsnip already is, without asking again. A silent install (/S) never asks.
Function CheckPrivate
  StrCpy $1 ""
  !insertmacro PlaceRead $0
  ${If} $0 == $INSTDIR
    Return
  ${EndIf}
  System::Call 'kernel32::GetFullPathNameW(w "$INSTDIR", i ${NSIS_MAX_STRLEN}, w .r0, p 0)'
  StrLen $2 "$PROFILE\"
  StrCpy $2 "$0\" $2
  StrLen $3 "$LOCALAPPDATA\"
  StrCpy $3 "$0\" $3
  ${If} $2 != "$PROFILE\"
  ${AndIf} $3 != "$LOCALAPPDATA\"
    StrCpy $1 "shared"
  ${EndIf}
FunctionEnd

Function FolderChosen
  Call CheckFolder
  ${If} $1 != ""
    MessageBox MB_OK|MB_ICONINFORMATION "That folder already has other files in it. Choose a new or empty folder."
    Abort
  ${EndIf}
  Call CheckPrivate
  ${If} $1 != ""
    MessageBox MB_YESNO|MB_DEFBUTTON2|MB_ICONEXCLAMATION "Other people who use this computer may be able to change files in that folder, and so change Momentsnip itself. The folder this setup suggests is private to you.$\r$\n$\r$\nInstall it there anyway?" IDYES anyway
    Abort
    anyway:
  ${EndIf}
FunctionEnd

Section "Momentsnip and Tiltup" Main
  SectionIn RO
  Call CheckFolder
  ${If} $1 != ""
    MessageBox MB_OK|MB_ICONINFORMATION "That folder already has other files in it. Nothing was installed." /SD IDOK
    SetErrorLevel 4
    Quit
  ${EndIf}
  Call CloseFirst
  !insertmacro Places
  SetOverwrite on
  ; An earlier version may have had notices this one doesn’t.
  Delete "$INSTDIR\Notices\*.*"
  !insertmacro PutFiles
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\${UNEXE}"
  CreateDirectory "$Start"
  CreateShortcut "$Start\Momentsnip.lnk" "$INSTDIR\momentsnip-desktop.exe" "" "$INSTDIR\momentsnip-desktop.exe" 0 "" "" "Save part of a video on this computer"
  CreateShortcut "$Start\Tiltup.lnk" "$INSTDIR\momentsnip-desktop.exe" "--tiltup" "$INSTDIR\tiltup.ico" 0 "" "" "Edit a video on this computer"
  !insertmacro Reg DisplayName "Momentsnip"
  !insertmacro Reg DisplayVersion "${VERSION}"
  !insertmacro Reg DisplayIcon "$INSTDIR\momentsnip-desktop.exe"
  !insertmacro Reg Publisher "Momentsnip"
  !insertmacro Reg InstallLocation "$INSTDIR"
  !insertmacro Reg UninstallString '$\"$INSTDIR\${UNEXE}$\"'
  !insertmacro Reg QuietUninstallString '$\"$INSTDIR\${UNEXE}$\" /S'
  !insertmacro RegSize "${KBYTES}"
SectionEnd

Section /o "Connect the private Chrome preview" Chrome
  !insertmacro Places
  !insertmacro HostRead $0
  ${If} $0 != ""
  ${AndIf} $0 != "$INSTDIR\${HOST}.json"
    MessageBox MB_OK|MB_ICONINFORMATION "Chrome is already connected to another copy of Momentsnip, so that was left alone. Disconnect the other copy, then run this setup again." /SD IDOK
  ${Else}
    SetOutPath "$INSTDIR"
    File "${HERE}\${HOST}.json"
    !insertmacro HostWrite "$INSTDIR\${HOST}.json"
  ${EndIf}
SectionEnd

Function .onInit
  SetShellVarContext current
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONINFORMATION "Momentsnip needs 64-bit Windows 11." /SD IDOK
    SetErrorLevel 3
    Quit
  ${EndIf}
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/CHROME" $1
  ${IfNot} ${Errors}
    !insertmacro SelectSection ${Chrome}
  ${EndIf}
FunctionEnd

Function un.onInit
  SetShellVarContext current
  !insertmacro Places
  StrCpy $DropTools 0
  StrCpy $DropData 0
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/TOOLS" $1
  ${IfNot} ${Errors}
    StrCpy $DropTools 1
  ${EndIf}
  ClearErrors
  ${GetOptions} $0 "/DATA" $1
  ${IfNot} ${Errors}
    StrCpy $DropData 1
  ${EndIf}
FunctionEnd

Function un.AskPage
  !insertmacro MUI_HEADER_TEXT "Remove Momentsnip and Tiltup" "Your clips and finished videos stay where you saved them."
  nsDialogs::Create 1018
  Pop $Dialog
  ${If} $Dialog == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 24u "This removes the app and its Start menu entries. The videos, GIFs, sound and pictures you saved are your own files, and none of them are touched."
  Pop $0
  ${NSD_CreateCheckBox} 0 34u 100% 11u "Also remove the &video tools it downloaded"
  Pop $ToolsBox
  ${NSD_CreateLabel} 12u 46u 95% 18u "FFmpeg, yt-dlp and Node.js, in Momentsnip’s Tools folder. They can be downloaded again."
  Pop $0
  ${NSD_CreateCheckBox} 0 72u 100% 11u "Also remove my &library list, Tiltup edits and settings"
  Pop $DataBox
  ${NSD_CreateLabel} 12u 84u 95% 26u "Leave this off if you might come back. Your edits can’t be recovered after this. Finished videos stay."
  Pop $0
  ${If} ${FileExists} "$Local\Momentsnip\Tools\*.*"
    ${NSD_Check} $ToolsBox
  ${Else}
    EnableWindow $ToolsBox 0
  ${EndIf}
  ${IfNot} ${FileExists} "$Local\com.momentsnip.trim\*.*"
    EnableWindow $DataBox 0
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 ${WM_SETTEXT} 0 "STR:&Remove"
  nsDialogs::Show
FunctionEnd

Function un.AskLeave
  ${NSD_GetState} $ToolsBox $0
  StrCpy $DropTools 0
  ${If} $0 = ${BST_CHECKED}
    StrCpy $DropTools 1
  ${EndIf}
  ${NSD_GetState} $DataBox $0
  StrCpy $DropData 0
  ${If} $0 = ${BST_CHECKED}
    StrCpy $DropData 1
  ${EndIf}
FunctionEnd

; Removes a folder of the app’s own. RMDir /r would go through a link to somebody’s files, so this
; takes each thing by itself and only ever removes a link, never what it leads to.
Function un.DropTree
  Exch $0
  Push $1
  Push $2
  Push $3
  FindFirst $1 $2 "$0\*.*"
  ${While} $2 != ""
    ${If} $2 != "."
    ${AndIf} $2 != ".."
      System::Call 'kernel32::GetFileAttributesW(w "$0\$2") i .r3'
      IntOp $3 $3 & 0x410 ; folder 0x10, link 0x400
      ${If} $3 = 0x10
        Push "$0\$2"
        Call un.DropTree
      ${ElseIf} $3 = 0x410
        RMDir "$0\$2"
      ${Else}
        Delete "$0\$2"
      ${EndIf}
    ${EndIf}
    FindNext $1 $2
  ${EndWhile}
  FindClose $1
  RMDir "$0"
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

!macro Drop folder
  System::Call 'kernel32::GetFileAttributesW(w "${folder}") i .r0'
  IntOp $0 $0 & 0x410
  ${If} $0 = 0x10
    Push "${folder}"
    Call un.DropTree
  ${EndIf}
!macroend

Section Uninstall
  Call un.CloseFirst
  !insertmacro Places
  !insertmacro HostRead $0
  ${If} $0 == "$INSTDIR\${HOST}.json"
    !insertmacro HostGone
  ${EndIf}
  Delete "$INSTDIR\${HOST}.json"
  Delete "$Start\Momentsnip.lnk"
  Delete "$Start\Tiltup.lnk"
  !insertmacro DropFiles
  Delete "$INSTDIR\${UNEXE}"
  ; Only when it is empty, so a file that isn’t ours keeps its folder.
  RMDir "$INSTDIR"
  !insertmacro Drop "$Local\Momentsnip\Temp"
  ${If} $DropTools = 1
    !insertmacro Drop "$Local\Momentsnip\Tools"
  ${EndIf}
  RMDir "$Local\Momentsnip"
  ${If} $DropData = 1
    !insertmacro Drop "$Local\com.momentsnip.trim"
  ${EndIf}
  !insertmacro RegGone
SectionEnd
