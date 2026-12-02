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
