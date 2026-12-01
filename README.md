# Dokumenti

Free desktop apps for everyday office files, by OMNITASK d.o.o. Sarajevo.

| App | What it does | Status |
| --- | --- | --- |
| **Tabele** | Opens, edits and saves Excel spreadsheets (`.xlsx`; imports `.xls`, `.csv`, `.tsv`) | Available |
| **Tekst** | Word documents (`.docx`) | In development |

The apps are in English and Bosnian.

## Download and install Tabele

Requirements: a Mac with Apple Silicon (M1 or newer) and macOS 13 or later.

1. Download `Tabele-<version>-arm64.dmg` from the [latest release](https://github.com/omnitaskba/dokumenti/releases/latest).
2. Open the downloaded file and drag **Tabele** onto the **Applications** folder.
3. Open Tabele from Applications or Launchpad.

The app is signed by OMNITASK d.o.o. Sarajevo and notarised by Apple, so macOS opens it without a security warning.

To open Excel files with Tabele by default: select an `.xlsx` file in Finder, press ⌘I, choose Tabele under
"Open with" and click "Change All…".

### What to know before relying on it

- Charts, pivot tables, slicers and macros are **not kept** when Tabele saves a file. Keep a copy of files that
  contain them.
- Images, conditional formatting and data validation are kept in the file but not displayed.
- Tabele saves `.xlsx`. Files opened from `.xls`, `.csv` or `.tsv` are saved as a new `.xlsx` (a sheet can also be
  saved as `.csv`).

## What is in this repository

- `tabele/` — the Tabele app (Electron).
- `dokumenti-ui/` — the look shared by all Dokumenti apps: colours and sizes (`tokens.json`), components, the icon
  pack, the toolbar layout script and the release scripts. Each app copies what it needs from here when it builds.

## Build from source

You need Node.js 22 or later and macOS on Apple Silicon.

```
cd tabele
npm install
npm test          # unit tests
npm start         # run in development
npm run build     # packaged app in tabele/dist (ad-hoc signed, for this Mac)
```

Signed, notarised release builds are described in `dokumenti-ui/docs/RELEASING.md`.

## Licence

Tabele and the shared `dokumenti-ui` package are free software under the
[GNU General Public License, version 3](LICENSE). Tabele includes HyperFormula (GPL-3.0), ExcelJS (MIT) and
other open-source components; the full list with licence texts ships inside the app (Tabele ▸ About Tabele ▸
Third-party notices). The icon pack is based on [Lucide](https://lucide.dev) (ISC).

Copyright © 2026 OMNITASK d.o.o. Sarajevo.
