; Slova (formerly Tekst): per-user NSIS additions (electron-builder `nsis.include`, see scripts/installer-win.js).
;
; The rename: user-visible names are "Slova" (productName: Slova.exe, %LOCALAPPDATA%\Programs\Slova, Slova.lnk, the
; Settings > Apps name). Machine identifiers keep the old name, so that an installed Tekst 1.0.x is upgraded in place
; rather than installed next to: the appId app.omnitask.Tekst (and with it electron-builder's uninstall GUID, the
; Software\<GUID> key and the shortcuts' AppUserModelID), the ProgID Tekst.docx (a .docx default the user chose keeps
; pointing at it), Software\OMNITASK\Tekst and the RegisteredApplications value "Tekst". Settings stay in %APPDATA%\Tekst
; (main.js pins userData; the uninstaller never deletes app data: deleteAppDataOnUninstall false).
;
; Upgrade from Tekst 1.0.x (the old in-app updater starts this setup.exe without arguments):
;   customInit       $INSTDIR is the recorded InstallLocation (...\Programs\Tekst); it becomes ...\Programs\Slova.
;                    Remembers the old folder, and whether the old desktop shortcut and a taskbar pin were there.
;   customCheckAppRunning (shared block below; DOKUMENTI_LEGACY_EXE) also waits for a running Tekst.exe, which
;                    electron-builder's own check cannot see (it looks for Slova.exe / processes under the new folder).
;   electron-builder runs the old "Uninstall Tekst.exe" (same GUID): it removes the old folder, its shortcuts and its
;                    "Open with" registration, then installs Slova and creates Slova.lnk in Start and on the desktop.
;   customInstall    registers "Open with" for Slova.exe, removes the new desktop shortcut if the user had deleted the
;                    old one, points a remaining taskbar pin (Tekst.lnk) at Slova.exe, and removes Tekst.lnk leftovers.
;
; Install folder: electron-builder names the per-user one-click folder after package.json "name" ("tekst"); customInit
; uses the product name instead, so Slova installs to %LOCALAPPDATA%\Programs\Slova (a /D=... path is kept as given).
;
; "Open with" registration for .docx ONLY (Slova for Windows does not open .doc/.rtf/.odt). Deliberately NOT
; electron-builder's `fileAssociations`: that writes the default value of HKCU\Software\Classes\.docx and can take
; .docx away from Word. Here Slova only becomes a candidate:
;   - a ProgID (Tekst.docx, the 1.0.x name, kept) with its icon and open command
;   - .docx\OpenWithProgids -> listed under "Open with" for .docx
;   - Applications\Slova.exe with SupportedTypes -> listed in the "Open with > Choose another app" dialog
;   - Capabilities + RegisteredApplications -> listed in Settings > Apps > Default apps, where the user may choose it
; SHCTX is HKCU for this per-user installer. Everything is removed again by the uninstaller.
;
; InstallLocation: electron-builder writes it only under its own Software\<appId> key, not in the Uninstall entry
; (Settings > Apps, winget and other tools read it there), so customInstall adds it.

; the exe name before the rename: the shared wait block below also waits for it (and asks to close it)
!define DOKUMENTI_LEGACY_EXE "Tekst.exe"
; Tekst 1.0.x's taskbar pin, if the user pinned it (Explorer keeps the pinned shortcut file here)
!define SLOVA_LEGACY_PIN "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\Tekst.lnk"

!ifndef BUILD_UNINSTALLER
Var legacyDir     ; the Tekst 1.0.x folder this install replaces ("" if none)
Var legacyDesktop ; "1" if Tekst 1.0.x's desktop shortcut was there before the upgrade
Var legacyPin     ; "1" if Tekst 1.0.x was pinned to the taskbar before the upgrade
!endif

!macro customInit
  Push $R1
  Push $R2
  StrCpy $legacyDir ""
  StrCpy $legacyDesktop ""
  StrCpy $legacyPin ""
  ; multiUser.nsh has put the recorded InstallLocation into $INSTDIR; Tekst 1.0.x recorded its folder with Tekst.exe
  ReadRegStr $R1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $R1 != ""
  ${AndIf} ${FileExists} "$R1\${DOKUMENTI_LEGACY_EXE}"
    StrCpy $legacyDir $R1
    ; Tekst 1.0.x's shortcut name was always "Tekst"; the old uninstaller deletes both files before customInstall
    ${If} ${FileExists} "$DESKTOP\Tekst.lnk"
      StrCpy $legacyDesktop 1
    ${EndIf}
    ${If} ${FileExists} "${SLOVA_LEGACY_PIN}"
      StrCpy $legacyPin 1
    ${EndIf}
  ${EndIf}
  ; the folder: ...\tekst (electron-builder's default) or ...\Tekst (1.0.x) -> ...\Slova; LogicLib == ignores case.
  ; A /D=... folder given on the command line is kept.
  !insertmacro GetDParameter $R1
  ${If} $R1 == ""
    ${GetFileName} "$INSTDIR" $R2
    ${If} $R2 == "${APP_FILENAME}"
    ${OrIf} $R2 == "Tekst"
      ${GetParent} "$INSTDIR" $R1
      StrCpy $INSTDIR "$R1\${PRODUCT_FILENAME}"
    ${EndIf}
  ${EndIf}
  Pop $R2
  Pop $R1
!macroend

!macro SlovaType EXT DESC
  WriteRegStr SHCTX "Software\Classes\Tekst.${EXT}" "" "${DESC}"
  WriteRegStr SHCTX "Software\Classes\Tekst.${EXT}\DefaultIcon" "" "$INSTDIR\Slova.exe,0"
  WriteRegStr SHCTX "Software\Classes\Tekst.${EXT}\shell\open\command" "" '"$INSTDIR\Slova.exe" "%1"'
  WriteRegStr SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "Tekst.${EXT}" ""
  WriteRegStr SHCTX "Software\Classes\Applications\Slova.exe\SupportedTypes" ".${EXT}" ""
  WriteRegStr SHCTX "Software\OMNITASK\Tekst\Capabilities\FileAssociations" ".${EXT}" "Tekst.${EXT}"
!macroend

!macro SlovaUntype EXT
  DeleteRegKey SHCTX "Software\Classes\Tekst.${EXT}"
  ; only our value: the .<ext> keys themselves belong to other apps (an empty OpenWithProgids key is harmless)
  DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "Tekst.${EXT}"
!macroend

!macro customInstall
  WriteRegStr SHCTX "${UNINSTALL_REGISTRY_KEY}" "InstallLocation" "$INSTDIR"
  !insertmacro SlovaType "docx" "Word Document"
  WriteRegStr SHCTX "Software\Classes\Applications\Slova.exe" "FriendlyAppName" "Slova"
  WriteRegStr SHCTX "Software\Classes\Applications\Slova.exe\DefaultIcon" "" "$INSTDIR\Slova.exe,0"
  WriteRegStr SHCTX "Software\Classes\Applications\Slova.exe\shell\open\command" "" '"$INSTDIR\Slova.exe" "%1"'
  WriteRegStr SHCTX "Software\OMNITASK\Tekst\Capabilities" "ApplicationName" "Slova"
  WriteRegStr SHCTX "Software\OMNITASK\Tekst\Capabilities" "ApplicationDescription" "Open, edit and save Word documents."
  WriteRegStr SHCTX "Software\OMNITASK\Tekst\Capabilities" "ApplicationIcon" "$INSTDIR\Slova.exe,0"
  WriteRegStr SHCTX "Software\RegisteredApplications" "Tekst" "Software\OMNITASK\Tekst\Capabilities"
  ; Tekst 1.0.x's "Open with" entry for its old exe name (its uninstaller removes it; this catches a leftover)
  DeleteRegKey SHCTX "Software\Classes\Applications\Tekst.exe"
  ${If} $legacyDir != ""
    ; the old uninstaller ran (Tekst.exe is gone): its shortcuts must be gone too
    ${IfNot} ${FileExists} "$legacyDir\${DOKUMENTI_LEGACY_EXE}"
      Delete "$DESKTOP\Tekst.lnk"
      Delete "$SMPROGRAMS\Tekst.lnk"
    ${EndIf}
    ; electron-builder has just created Slova.lnk on the desktop; a user who had deleted Tekst's does not get it back
    ${If} $legacyDesktop != 1
      Delete "$newDesktopLink"
    ${EndIf}
    ; best effort: a taskbar pin that is still there is pointed at Slova.exe (same file, same AppUserModelID)
    ${If} $legacyPin == 1
    ${AndIf} ${FileExists} "${SLOVA_LEGACY_PIN}"
      CreateShortCut "${SLOVA_LEGACY_PIN}" "$INSTDIR\Slova.exe" "" "$INSTDIR\Slova.exe" 0
      ClearErrors
      WinShell::SetLnkAUMI "${SLOVA_LEGACY_PIN}" "${APP_ID}"
    ${EndIf}
  ${EndIf}
  ; SHCNE_ASSOCCHANGED: Explorer re-reads the associations
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  !insertmacro SlovaUntype "docx"
  DeleteRegKey SHCTX "Software\Classes\Applications\Slova.exe"
  ; also the old exe name, in case Tekst 1.0.x's entry is left over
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
; (electron-builder's messages.yml has no bs), so the wait text is English.
; An app that was renamed (Slova, formerly Tekst) defines DOKUMENTI_LEGACY_EXE (the old exe name) before this block: the
; old exe runs from the old folder under the old name, so electron-builder's check (processes under the new $INSTDIR,
; or tasklist for the new exe name) cannot see it. The same wait then also counts the old exe as running (tasklist,
; current user, exact name: works with and without PowerShell), and if it is still running after the wait the
; installer asks to close it (Retry / Cancel; a silent install quits) instead of letting the old uninstaller end it
; with unsaved work. Installer only: the uninstaller removes the new app and has nothing to do with the old exe.
; Shared by Tabele, Slova (tekst/) and Skripta: keep this block identical in their scripts/installer-win.nsh.
!include "getProcessInfo.nsh"
!ifdef DOKUMENTI_LEGACY_EXE
  !searchreplace DOKUMENTI_LEGACY_NAME "${DOKUMENTI_LEGACY_EXE}" ".exe" ""
  ; !define drops the backticks: every nsExec::Exec of it must put them back around the define. Unquoted, nsExec
  ; gets the words as separate parameters, runs a bare cmd.exe (exit 0) and the installer always sees the old exe running.
  !define DOKUMENTI_FIND_LEGACY `"$CmdPath" /C tasklist /FI "USERNAME eq %USERNAME%" /FI "IMAGENAME eq ${DOKUMENTI_LEGACY_EXE}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${DOKUMENTI_LEGACY_EXE}\""`
!endif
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
    !ifdef DOKUMENTI_LEGACY_EXE
    !ifndef BUILD_UNINSTALLER
      ${If} $R0 != 0
        nsExec::Exec `${DOKUMENTI_FIND_LEGACY}`
        Pop $R0
      ${EndIf}
    !endif
    !endif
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
  !ifdef DOKUMENTI_LEGACY_EXE
  !ifndef BUILD_UNINSTALLER
    dokumentiCheckLegacy:
      nsExec::Exec `${DOKUMENTI_FIND_LEGACY}`
      Pop $R0
      ${If} $R0 == 0
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION `${DOKUMENTI_LEGACY_NAME} is still running.$\r$\nSave your work and close ${DOKUMENTI_LEGACY_NAME}, then click Retry.` /SD IDCANCEL IDRETRY dokumentiCheckLegacy
        Quit
      ${EndIf}
  !endif
  !endif
  Pop $R9
  Pop $R8
  Pop $R7
  !insertmacro _CHECK_APP_RUNNING
!macroend
