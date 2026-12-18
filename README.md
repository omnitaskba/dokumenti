# Dokumenti

Free desktop apps for everyday office files, by OMNITASK d.o.o. Sarajevo.

| App | What it does | Status |
| --- | --- | --- |
| **Tabele** | Opens, edits and saves Excel spreadsheets (`.xlsx`; imports `.xls`, `.csv`, `.tsv`) | Available |
| **Slova** (formerly Tekst) | Opens, edits and saves Word documents (`.docx`; imports `.doc`) | Available |
| **Skripta** | Writes screenplays in the standard layout; opens and saves Fountain files, imports and exports Final Draft (`.fdx`), exports PDF | Available |
| **XML Prikaz** | Views large XML files as a tree of elements, values and attributes, with search and copying (view only) | Available (Windows: Microsoft Store only) |

The apps are in English and Bosnian.

Slova was called **Tekst** up to version 1.0.6. Installed copies of Tekst are offered Slova as a normal update.

## Download and install

### macOS

Requirements: a Mac (Apple Silicon or Intel) with macOS 13 or later.

1. Download the app you want:
   - [Tabele 1.0.7](https://github.com/omnitaskba/dokumenti/releases/download/tabele-v1.0.7/Tabele-1.0.7-universal.dmg)
   - [Slova 1.1.1](https://github.com/omnitaskba/dokumenti/releases/download/slova-v1.1.1/Slova-1.1.1-universal.dmg)
   - [Skripta 1.1.2](https://github.com/omnitaskba/dokumenti/releases/download/skripta-v1.1.2/Skripta-1.1.2-universal.dmg)
   - [XML Prikaz 1.0.1](https://github.com/omnitaskba/dokumenti/releases/download/xmlviewer-v1.0.1/XMLPrikaz-1.0.1-universal.dmg)

   All versions are on the [releases page](https://github.com/omnitaskba/dokumenti/releases).
2. Open the downloaded file and drag the app onto the **Applications** folder.
3. Open it from Applications or Launchpad.

The apps are signed by OMNITASK d.o.o. Sarajevo and notarised by Apple, so macOS opens them without a security
warning.

To open files with these apps by default: select an `.xlsx` (or `.docx`) file in Finder, press ⌘I, choose Tabele
(or Slova) under "Open with" and click "Change All…".

### Windows

Requirements: Windows 10 or 11, 64-bit.

**Easiest: install from the Microsoft Store.** No warnings, and Windows keeps the app up to date:

- [Tabele in the Microsoft Store](https://apps.microsoft.com/detail/9N4XXQHW7JCB)
- [Slova in the Microsoft Store](https://apps.microsoft.com/detail/9MZWB85HBBD1)
- [Skripta in the Microsoft Store](https://apps.microsoft.com/detail/9P3V3X2WBDMK)
- [XML Prikaz in the Microsoft Store](https://apps.microsoft.com/detail/9PDWGCZ4VXXW) (XML Prikaz for Windows is available only from the Store)

Or install without the Store:

1. Download the installer of the app you want:
   - [Tabele 1.0.7](https://github.com/omnitaskba/dokumenti/releases/download/tabele-v1.0.7/Tabele-1.0.7-win-x64-setup.exe)
   - [Slova 1.1.1](https://github.com/omnitaskba/dokumenti/releases/download/slova-v1.1.1/Slova-1.1.1-win-x64-setup.exe)
   - [Skripta 1.1.2](https://github.com/omnitaskba/dokumenti/releases/download/skripta-v1.1.2/Skripta-1.1.2-win-x64-setup.exe)

   Each release on the [releases page](https://github.com/omnitaskba/dokumenti/releases) also has a portable
   `…-win-x64.zip` (unzip it anywhere and run the `.exe` inside).

The installers downloaded from here are **not yet signed** (the Store versions are signed by Microsoft), so Windows
warns you twice: once when downloading and once when installing. Both warnings are expected. Only continue if you
downloaded the file from the links above.

1. **Download** the `…-setup.exe` file. If the browser says the file "isn't commonly downloaded" or "could harm your
   device", open the downloads list, click the **…** next to the file and choose **Keep**, then **Keep anyway**
   (the wording differs slightly between browsers).
2. **Open** the downloaded file. A blue window appears: **"Windows protected your PC"**.
3. Click **More info** (a small link under the text). The window now shows the app name and "Publisher: Unknown
   publisher".
4. Click **Run anyway**. (This button only appears after you click *More info*.)
5. The installer needs no administrator password. It installs the app for your user account, adds it to the Start
   menu and the desktop, and starts it.

Good to know:

- The apps do not make themselves the default app for any file type. To open a file with one, right-click the file
  and choose **Open with → Tabele** (or Slova, Skripta).
- Slova for Windows opens and saves `.docx` only; it cannot open `.doc` files.
- To remove an app: **Settings → Apps → Installed apps → (the app) → Uninstall**. Your settings are kept.
- If there is no *More info* link or no *Run anyway* button, your organisation's security policy blocks unsigned
  apps; ask your administrator, or wait for the signed version.

### Tabele: what to know before relying on it

- Charts, pivot tables, slicers and macros are **not kept** when Tabele saves a file. Keep a copy of files that
  contain them.
- Images, conditional formatting and data validation are kept in the file but not displayed.
- Tabele saves `.xlsx`. Files opened from `.xls`, `.csv` or `.tsv` are saved as a new `.xlsx` (a sheet can also be
  saved as `.csv`).

### Slova: what to know before relying on it

- Slova saves `.docx`. On macOS a `.doc` file is converted when opened and saved as a new `.docx`.
- Complex documents (text boxes, embedded charts, unusual layouts) may look different than in Word. Keep a copy of
  important files until you have checked the result.
- Page numbers cannot be inserted yet, and dates are inserted as plain text.

## What is in this repository

- `tabele/` — the Tabele app (Electron).
- `tekst/` — the Slova app, formerly Tekst (Electron; the folder keeps its old name).
- `skripta/` — the Skripta app (Electron).
- `xmlviewer/` — the XML Prikaz app, an XML viewer (Electron; the folder keeps its working name `xmlviewer`).
- `server/` — the companion service behind https://dokumenti.omnitask.ba (feedback, opt-in diagnostics, update check).
- `dokumenti-ui/` — the look shared by all Dokumenti apps: colours and sizes (`tokens.json`), components, the icon
  pack, the toolbar layout script and the release scripts. Each app copies what it needs from here when it builds.

## Build from source (developers only)

You do not need any of this to use the apps: the downloads above are complete and need nothing else installed.

You need Node.js 22 or later and macOS.

```
cd tabele          # or: cd tekst, cd skripta, cd xmlviewer
npm install
npm test          # unit tests
npm start         # run in development
npm run build     # packaged app in dist/ (ad-hoc signed, for this Mac)
```

Signed, notarised release builds are described in `dokumenti-ui/docs/RELEASING.md`.

## Licence

Tabele, Skripta, XML Prikaz and the shared `dokumenti-ui` package are free software under the
[GNU General Public License, version 3](LICENSE). Slova is free software under the
[GNU Affero General Public License, version 3](tekst/LICENSE), because it is built on the AGPL-licensed
[SuperDoc](https://github.com/superdoc-dev/superdoc) editor (version 1.47.2). Tabele includes HyperFormula (GPL-3.0), ExcelJS (MIT) and
other open-source components; the full list with licence texts ships inside each app (About ▸ Third-party notices). XML Prikaz ships no third-party runtime packages besides Electron and the Lucide-based icons. The icon pack is based on [Lucide](https://lucide.dev) (ISC).

Copyright © 2026 OMNITASK d.o.o. Sarajevo.
