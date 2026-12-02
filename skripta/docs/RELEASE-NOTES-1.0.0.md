# Skripta 1.0.0

Skripta is a simple screenwriting app from the Dokumenti family (OMNITASK d.o.o. Sarajevo). Write a screenplay in
the standard layout with Final Draft's Enter / Tab flow and autocomplete, outline it in the Treatment view with scene
summaries, and export a PDF. Fountain is the native format; Final Draft (`.fdx`) files can be imported and exported.
Interface in English and Bosnian. Free software under the GNU GPL v3; source:
https://github.com/omnitaskba/dokumenti (folder `skripta/`).

## Requirements

- macOS 13 Ventura or later, Apple Silicon or Intel (universal app).
- Windows 10/11 x64: unsigned test build only (see below).

## Install (macOS)

1. Download `Skripta-1.0.0-universal.dmg` and open it.
2. Drag **Skripta** to **Applications**.
3. Start Skripta from Applications. macOS asks once whether to open an app downloaded from the internet; the app is
   signed with a Developer ID and notarised by Apple.

Skripta checks for new versions by itself (switch in Settings) and on request (Skripta ▸ Check for Updates…).

## Windows (test build)

`Skripta-1.0.0-win-x64-setup.exe` installs for the current user only (no administrator rights) and adds Skripta to
"Open with" for `.fountain` and `.fdx` without changing the default app. It is not code-signed, so SmartScreen warns
before it runs. A portable zip is also available.

## Privacy

- Diagnostics are **off** unless you turn them on (Skripta asks once). When on, they never include file names, paths,
  script text, character names, summaries or title-page fields.
- Update checks send only the app name, version, platform and architecture; they can be switched off in Settings.

## Known limits

- Final Draft files follow the published FDX structure but have not been checked in Final Draft itself. Sections,
  stray synopses and notes are not written to `.fdx`; unknown or duplicate title-page keys do not survive a round trip
  through `.fdx` as separate keys.
- A shot has no Fountain syntax and is saved as action in `.fountain` files.
- Blank lines between elements are saved as one; boneyard comments (`/* … */`) are dropped.
- Printing on paper has not been tested; Export as PDF has.
- The page view in the editor approximates paper; the PDF follows the pagination exactly.

## Checksums (SHA-256)

```
<sha256>  Skripta-1.0.0-universal.dmg
<sha256>  Skripta-1.0.0-universal.zip
<sha256>  Skripta-1.0.0-win-x64-setup.exe
```
