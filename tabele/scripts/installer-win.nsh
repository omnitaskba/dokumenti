; Tabele: per-user "Open with" registration for the NSIS installer (electron-builder `nsis.include`, see
; scripts/installer-win.js). Deliberately NOT electron-builder's `fileAssociations`: that writes the default value of
; HKCU\Software\Classes\.xlsx and can take .xlsx away from Excel. Here Tabele only becomes a candidate:
;   - a ProgID per type (Tabele.xlsx …) with its icon and open command
;   - .<ext>\OpenWithProgids -> listed under "Open with" for that type
;   - Applications\Tabele.exe with SupportedTypes -> listed in the "Open with > Choose another app" dialog
;   - Capabilities + RegisteredApplications -> listed in Settings > Apps > Default apps, where the user may choose it
; SHCTX is HKCU for this per-user installer. Everything is removed again by the uninstaller.

!macro TabeleType EXT DESC
  WriteRegStr SHCTX "Software\Classes\Tabele.${EXT}" "" "${DESC}"
  WriteRegStr SHCTX "Software\Classes\Tabele.${EXT}\DefaultIcon" "" "$INSTDIR\Tabele.exe,0"
  WriteRegStr SHCTX "Software\Classes\Tabele.${EXT}\shell\open\command" "" '"$INSTDIR\Tabele.exe" "%1"'
  WriteRegStr SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "Tabele.${EXT}" ""
  WriteRegStr SHCTX "Software\Classes\Applications\Tabele.exe\SupportedTypes" ".${EXT}" ""
  WriteRegStr SHCTX "Software\OMNITASK\Tabele\Capabilities\FileAssociations" ".${EXT}" "Tabele.${EXT}"
!macroend

!macro TabeleUntype EXT
  DeleteRegKey SHCTX "Software\Classes\Tabele.${EXT}"
  ; only our value: the .<ext> keys themselves may belong to other apps (an empty OpenWithProgids key is harmless)
  DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "Tabele.${EXT}"
!macroend

; Install folder: electron-builder names a one-click per-user install after package.json "name" ("tabele"); a new install
; goes to "<UserProgramFiles>\Tabele" instead. An existing install is left where it is: multiUser.nsh has already put
; its recorded InstallLocation into $INSTDIR, so an upgrade of a "tabele" install still lands there (and the folder
; names differ only in case, which Windows ignores anyway). A /D=… folder given on the command line is kept.
!macro customInit
  ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  !insertmacro GetDParameter $1
  ${GetFileName} $INSTDIR $2
  ${If} $0 == ""
  ${AndIf} $1 == ""
  ${AndIf} $2 S== "${APP_FILENAME}"
    ${GetParent} $INSTDIR $2
    StrCpy $INSTDIR "$2\${PRODUCT_NAME}"
  ${EndIf}
!macroend

!macro customInstall
  ; electron-builder writes InstallLocation only under Software\<guid>; Settings > Apps and winget read it from the
  ; uninstall entry (DisplayIcon, Publisher, DisplayVersion are electron-builder's own)
  WriteRegStr SHCTX "${UNINSTALL_REGISTRY_KEY}" "InstallLocation" "$INSTDIR"
  !insertmacro TabeleType "xlsx" "Excel Workbook"
  !insertmacro TabeleType "xlsm" "Excel Macro-Enabled Workbook"
  !insertmacro TabeleType "xls" "Excel 97-2003 Workbook"
  !insertmacro TabeleType "csv" "CSV Document"
  !insertmacro TabeleType "tsv" "Tab-Separated Values"
  WriteRegStr SHCTX "Software\Classes\Applications\Tabele.exe" "FriendlyAppName" "Tabele"
  WriteRegStr SHCTX "Software\Classes\Applications\Tabele.exe\DefaultIcon" "" "$INSTDIR\Tabele.exe,0"
  WriteRegStr SHCTX "Software\Classes\Applications\Tabele.exe\shell\open\command" "" '"$INSTDIR\Tabele.exe" "%1"'
  WriteRegStr SHCTX "Software\OMNITASK\Tabele\Capabilities" "ApplicationName" "Tabele"
  WriteRegStr SHCTX "Software\OMNITASK\Tabele\Capabilities" "ApplicationDescription" "Open, edit and save Excel files."
  WriteRegStr SHCTX "Software\OMNITASK\Tabele\Capabilities" "ApplicationIcon" "$INSTDIR\Tabele.exe,0"
  WriteRegStr SHCTX "Software\RegisteredApplications" "Tabele" "Software\OMNITASK\Tabele\Capabilities"
  ; SHCNE_ASSOCCHANGED: Explorer re-reads the associations
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  !insertmacro TabeleUntype "xlsx"
  !insertmacro TabeleUntype "xlsm"
  !insertmacro TabeleUntype "xls"
  !insertmacro TabeleUntype "csv"
  !insertmacro TabeleUntype "tsv"
  DeleteRegKey SHCTX "Software\Classes\Applications\Tabele.exe"
  DeleteRegValue SHCTX "Software\RegisteredApplications" "Tabele"
  DeleteRegKey SHCTX "Software\OMNITASK\Tabele"
  DeleteRegKey /ifempty SHCTX "Software\OMNITASK"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

; The app may still be running when this installer starts: the in-app updater (dokumenti-ui/update/win-installer.js)
; starts it while the app is quitting, and an older app version or a slow or hung quit can take a while.
; electron-builder's own check (_CHECK_APP_RUNNING) asks to close a running app straight away; here the installer first
; waits up to 30 s (one check a second) for the app to exit by itself. If it is still running after that,
; electron-builder's check takes over as usual: it asks to close the app (OK / Cancel), ends it, and if that fails asks
; to close it by hand (Retry / Cancel). Cancel leaves the old version installed; the app says so on its next start
; (update-core.js installOutcome). Shared by Tabele, Tekst and Skripta: keep this block identical in their
; scripts/installer-win.nsh.
!include "getProcessInfo.nsh"
Var pid ; electron-builder declares it only without customCheckAppRunning; _CHECK_APP_RUNNING needs it
!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  Push $R9
  StrCpy $R9 0
  dokumentiWaitForApp:
    !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
    ${If} $R0 == 0
    ${AndIf} $R9 < 30
      IntOp $R9 $R9 + 1
      DetailPrint `Waiting for "${PRODUCT_NAME}" to close.`
      Sleep 1000
      Goto dokumentiWaitForApp
    ${EndIf}
  Pop $R9
  !insertmacro _CHECK_APP_RUNNING
!macroend
