; Tekst: per-user NSIS additions (electron-builder `nsis.include`, see scripts/installer-win.js).
;
; Install folder: electron-builder names the per-user one-click folder after package.json "name" ("tekst"); customInit
; uses the product name instead, so Tekst installs to %LOCALAPPDATA%\Programs\Tekst (a /D=... path is kept as given).
;
; "Open with" registration for .docx ONLY (Tekst for Windows does not open .doc/.rtf/.odt). Deliberately NOT
; electron-builder's `fileAssociations`: that writes the default value of HKCU\Software\Classes\.docx and can take
; .docx away from Word. Here Tekst only becomes a candidate:
;   - a ProgID (Tekst.docx) with its icon and open command
;   - .docx\OpenWithProgids -> listed under "Open with" for .docx
;   - Applications\Tekst.exe with SupportedTypes -> listed in the "Open with > Choose another app" dialog
;   - Capabilities + RegisteredApplications -> listed in Settings > Apps > Default apps, where the user may choose it
; SHCTX is HKCU for this per-user installer. Everything is removed again by the uninstaller.
;
; InstallLocation: electron-builder writes it only under its own Software\<appId> key, not in the Uninstall entry
; (Settings > Apps, winget and other tools read it there), so customInstall adds it.

!macro customInit
  Push $R1
  Push $R2
  ${GetFileName} "$INSTDIR" $R2
  ${If} $R2 == "${APP_FILENAME}"
    ${GetParent} "$INSTDIR" $R1
    StrCpy $INSTDIR "$R1\${PRODUCT_FILENAME}"
  ${EndIf}
  Pop $R2
  Pop $R1
!macroend

!macro TekstType EXT DESC
  WriteRegStr SHCTX "Software\Classes\Tekst.${EXT}" "" "${DESC}"
  WriteRegStr SHCTX "Software\Classes\Tekst.${EXT}\DefaultIcon" "" "$INSTDIR\Tekst.exe,0"
  WriteRegStr SHCTX "Software\Classes\Tekst.${EXT}\shell\open\command" "" '"$INSTDIR\Tekst.exe" "%1"'
  WriteRegStr SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "Tekst.${EXT}" ""
  WriteRegStr SHCTX "Software\Classes\Applications\Tekst.exe\SupportedTypes" ".${EXT}" ""
  WriteRegStr SHCTX "Software\OMNITASK\Tekst\Capabilities\FileAssociations" ".${EXT}" "Tekst.${EXT}"
!macroend

!macro TekstUntype EXT
  DeleteRegKey SHCTX "Software\Classes\Tekst.${EXT}"
  ; only our value: the .<ext> keys themselves belong to other apps (an empty OpenWithProgids key is harmless)
  DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "Tekst.${EXT}"
!macroend

!macro customInstall
  WriteRegStr SHCTX "${UNINSTALL_REGISTRY_KEY}" "InstallLocation" "$INSTDIR"
  !insertmacro TekstType "docx" "Word Document"
  WriteRegStr SHCTX "Software\Classes\Applications\Tekst.exe" "FriendlyAppName" "Tekst"
  WriteRegStr SHCTX "Software\Classes\Applications\Tekst.exe\DefaultIcon" "" "$INSTDIR\Tekst.exe,0"
  WriteRegStr SHCTX "Software\Classes\Applications\Tekst.exe\shell\open\command" "" '"$INSTDIR\Tekst.exe" "%1"'
  WriteRegStr SHCTX "Software\OMNITASK\Tekst\Capabilities" "ApplicationName" "Tekst"
  WriteRegStr SHCTX "Software\OMNITASK\Tekst\Capabilities" "ApplicationDescription" "Open, edit and save Word documents."
  WriteRegStr SHCTX "Software\OMNITASK\Tekst\Capabilities" "ApplicationIcon" "$INSTDIR\Tekst.exe,0"
  WriteRegStr SHCTX "Software\RegisteredApplications" "Tekst" "Software\OMNITASK\Tekst\Capabilities"
  ; SHCNE_ASSOCCHANGED: Explorer re-reads the associations
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  !insertmacro TekstUntype "docx"
  DeleteRegKey SHCTX "Software\Classes\Applications\Tekst.exe"
  DeleteRegValue SHCTX "Software\RegisteredApplications" "Tekst"
  DeleteRegKey SHCTX "Software\OMNITASK\Tekst"
  DeleteRegKey /ifempty SHCTX "Software\OMNITASK"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

; The app may still be running when this installer starts: the in-app updater (dokumenti-ui/update/win-installer.js)
; starts it while the app is quitting, and an older app version or a slow or hung quit can take a while.
; electron-builder's own check (_CHECK_APP_RUNNING) asks to close a running app straight away; here the installer first
; waits up to 30 s for the app to exit by itself. The wait is measured by the clock (GetTickCount), not by a count of
; checks: each check (FIND_PROCESS, PowerShell or tasklist) itself takes a second or more. While it waits, the one-click
; installer's banner says so (DetailPrint is hidden there: SetDetailsPrint none); the banner text control is found the
; way electron-builder's installSection.nsh finds it to write "$(installing)", and gets that text back afterwards.
; If the app is still running after that, electron-builder's check takes over as usual: it asks to close the app
; (OK / Cancel), ends it, and if that fails asks to close it by hand (Retry / Cancel). Cancel leaves the old version
; installed; the app says so on its next start (update-core.js installOutcome). The installer has no Bosnian strings
; (electron-builder's messages.yml has no bs), so the wait text is English. Shared by Tabele, Tekst and Skripta: keep
; this block identical in their scripts/installer-win.nsh.
!include "getProcessInfo.nsh"
Var pid ; electron-builder declares it only without customCheckAppRunning; _CHECK_APP_RUNNING needs it
!macro customCheckAppRunning
  Push $R7 ; elapsed ms
  Push $R8 ; banner text control ("" until the installer starts waiting)
  Push $R9 ; start tick
  System::Call 'kernel32::GetTickCount() i .R9'
  StrCpy $R8 ""
  !insertmacro IS_POWERSHELL_AVAILABLE
  dokumentiWaitForApp:
    !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
    System::Call 'kernel32::GetTickCount() i .R7'
    IntOp $R7 $R7 - $R9
    ${If} $R0 == 0
    ${AndIf} $R7 < 30000
      ${If} $R8 == ""
        StrCpy $R8 0
        DetailPrint `Waiting for ${PRODUCT_NAME} to close...`
        !ifdef ONE_CLICK
        !ifndef BUILD_UNINSTALLER
          ${IfNot} ${Silent}
          ${AndIf} $hwndparent != 0
            FindWindow $R8 "#32770" "" $hwndparent
            FindWindow $R8 "#32770" "" $hwndparent $R8
            GetDlgItem $R8 $R8 1000
            SendMessage $R8 ${WM_SETTEXT} 0 `STR:Waiting for ${PRODUCT_NAME} to close...`
          ${EndIf}
        !endif
        !endif
      ${EndIf}
      Sleep 1000
      Goto dokumentiWaitForApp
    ${EndIf}
  !ifdef ONE_CLICK
  !ifndef BUILD_UNINSTALLER
    ${If} $R8 != ""
    ${AndIf} $R8 != 0
      SendMessage $R8 ${WM_SETTEXT} 0 "STR:$(installing)"
    ${EndIf}
  !endif
  !endif
  Pop $R9
  Pop $R8
  Pop $R7
  !insertmacro _CHECK_APP_RUNNING
!macroend
