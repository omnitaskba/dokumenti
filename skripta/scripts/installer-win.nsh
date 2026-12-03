; Skripta: per-user "Open with" registration for the NSIS installer (electron-builder `nsis.include`, see
; scripts/installer-win.js), as Tabele's. Deliberately NOT electron-builder's `fileAssociations`: that writes the
; default value of HKCU\Software\Classes\.fountain / .fdx and could take the type from another app. Skripta only
; becomes a candidate:
;   - a ProgID per type (Skripta.fountain, Skripta.fdx) with its icon and open command
;   - .<ext>\OpenWithProgids -> listed under "Open with" for that type
;   - Applications\Skripta.exe with SupportedTypes -> listed in the "Open with > Choose another app" dialog
;   - Capabilities + RegisteredApplications -> listed in Settings > Apps > Default apps, where the user may choose it
; SHCTX is HKCU for this per-user installer. Everything is removed again by the uninstaller.

!macro SkriptaType EXT DESC
  WriteRegStr SHCTX "Software\Classes\Skripta.${EXT}" "" "${DESC}"
  WriteRegStr SHCTX "Software\Classes\Skripta.${EXT}\DefaultIcon" "" "$INSTDIR\Skripta.exe,0"
  WriteRegStr SHCTX "Software\Classes\Skripta.${EXT}\shell\open\command" "" '"$INSTDIR\Skripta.exe" "%1"'
  WriteRegStr SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "Skripta.${EXT}" ""
  WriteRegStr SHCTX "Software\Classes\Applications\Skripta.exe\SupportedTypes" ".${EXT}" ""
  WriteRegStr SHCTX "Software\OMNITASK\Skripta\Capabilities\FileAssociations" ".${EXT}" "Skripta.${EXT}"
!macroend

!macro SkriptaUntype EXT
  DeleteRegKey SHCTX "Software\Classes\Skripta.${EXT}"
  ; only our value: the .<ext> keys themselves may belong to other apps (an empty OpenWithProgids key is harmless)
  DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "Skripta.${EXT}"
!macroend

; Install folder: electron-builder names a one-click per-user install after package.json "name" ("skripta"); a new
; install goes to "<UserProgramFiles>\Skripta" instead (as Tabele). An existing install is left where it is:
; multiUser.nsh has already put its recorded InstallLocation into $INSTDIR, so an upgrade still lands there. A /D=…
; folder given on the command line is kept.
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
  !insertmacro SkriptaType "fountain" "Fountain Screenplay"
  !insertmacro SkriptaType "fdx" "Final Draft Document"
  WriteRegStr SHCTX "Software\Classes\Applications\Skripta.exe" "FriendlyAppName" "Skripta"
  WriteRegStr SHCTX "Software\Classes\Applications\Skripta.exe\DefaultIcon" "" "$INSTDIR\Skripta.exe,0"
  WriteRegStr SHCTX "Software\Classes\Applications\Skripta.exe\shell\open\command" "" '"$INSTDIR\Skripta.exe" "%1"'
  WriteRegStr SHCTX "Software\OMNITASK\Skripta\Capabilities" "ApplicationName" "Skripta"
  WriteRegStr SHCTX "Software\OMNITASK\Skripta\Capabilities" "ApplicationDescription" "Write screenplays; open and save Fountain and Final Draft files."
  WriteRegStr SHCTX "Software\OMNITASK\Skripta\Capabilities" "ApplicationIcon" "$INSTDIR\Skripta.exe,0"
  WriteRegStr SHCTX "Software\RegisteredApplications" "Skripta" "Software\OMNITASK\Skripta\Capabilities"
  ; SHCNE_ASSOCCHANGED: Explorer re-reads the associations
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  !insertmacro SkriptaUntype "fountain"
  !insertmacro SkriptaUntype "fdx"
  DeleteRegKey SHCTX "Software\Classes\Applications\Skripta.exe"
  DeleteRegValue SHCTX "Software\RegisteredApplications" "Skripta"
  DeleteRegKey SHCTX "Software\OMNITASK\Skripta"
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
