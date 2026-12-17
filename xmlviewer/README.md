# XML Prikaz

A fast viewer for large, deeply nested XML files: the document as a tree with the columns **Element**, **Value** and
**Attributes**, with search, depth control and copying. **View only**: it never changes or saves a file. Part of the
Dokumenti family (with Tabele, Slova and Skripta), by OMNITASK d.o.o. Sarajevo. Free software under the GNU GPL v3
(`LICENSE`). Interface in English and Bosnian; light and dark appearance follow the system.

The internal key is `xmlviewer` (this folder, `package.json` name, release tag `xmlviewer-v…`, update and report app
id). "XML Prikaz" is the product name everywhere the user sees it.

**Platforms.** macOS 13 or later, Apple Silicon and Intel: a signed and notarised universal DMG on the GitHub releases
page (tag `xmlviewer-v…`, files `XMLPrikaz-<version>-universal.dmg` / `.zip`). Windows 10/11 x64: the Microsoft Store
(Store ID `9PDWGCZ4VXXW`), the only way it is distributed on Windows; the build also makes a portable zip and a
per-user installer, which are not published.

- **Electron 45**: native menu, one window per file, single instance, File ▸ Open Recent, drag a file onto a window or
  the Dock icon, "Open with" for `.xml` (never the default app on either platform).
- **Parser: `src/shared/xml.js`** (own code, no dependencies) builds a compact array model in a Worker; the window
  draws only the rows in view (plus one viewport above and below), so a 5 MB file with ~100,000 elements opens in
  well under a second on a recent Mac and Expand All stays instant.
- **Tree operations: `src/shared/tree.js`** (paths, rows, search, highlighting, Copy XML), plain CommonJS, tested in
  Node.
- **Look: the shared Dokumenti style** (`../dokumenti-ui`, copied by `scripts/sync-ui.js` into
  `src/renderer/generated/` and `src/main/generated/`; generated, never edit them).
- The windows never load anything from the network; the only network traffic is the shared report form, the opt-in
  diagnostics and the update check (as in the other Dokumenti apps, see Skripta's README), never in Store copies'
  updater, which is off there.

## What it shows

| | |
|---|---|
| Tree | Element names (with prefixes), values flattened to one line (⏎ for line breaks, at most 1000 characters; the full text in the tooltip), comments, CDATA and processing instructions where they are. |
| Attributes | A third column, only when the document has at least one attribute: `name="value"` pairs in document order (namespace declarations included), names dimmed; the tooltip lists one per line. The column dividers drag; the widths are remembered. |
| Depth | Expand / collapse one element (click the triangle, ← →), to depth 1–4, Expand All, Collapse All; Expand Children / Collapse Children in the context menu. |
| Search | Case-insensitive over names, attributes and values; shows only the matches with their ancestors (and the matches' subtrees), highlights them, "N of M matches", next / previous. Escape clears it and keeps the selection. |
| Path | The status bar shows the selected element's path, e.g. `/catalog/products/product[3]/price` (`[n]` only among same-named siblings). |
| Copy | A value, an element as pretty-printed XML (4-space indent), its path, its attributes (one per line). |
| Errors | A file that is not well-formed opens with the reason and its line and column; nothing is guessed. |
| Encodings | UTF-8 (with or without BOM), UTF-16 LE/BE with BOM, and any encoding the XML declaration names that the platform decodes (ISO-8859-1, windows-1250, …). Files up to 512 MB. |

## Shortcuts

| Action | macOS | Windows |
|---|---|---|
| Open / Close | ⌘O / ⌘W | Ctrl+O / Ctrl+W |
| Find / next / previous | ⌘F / ⌘G / ⇧⌘G (or Return / ⇧Return in the field) | Ctrl+F / F3 / Shift+F3 |
| Expand All / Collapse All | ⌘E / ⇧⌘E | Ctrl+E / Ctrl+Shift+E |
| Expand to depth 1–4 | ⌘1 … ⌘4 | Ctrl+1 … Ctrl+4 |
| Copy (value or XML) / Copy Path | ⌘C / ⌥⌘C | Ctrl+C / Ctrl+Shift+C |
| Move / open / close | ↑ ↓ → ← | ↑ ↓ → ← |
| Settings | ⌘, | Ctrl+, |

## Building from source

Lives in the `xmlviewer/` folder of the Dokumenti repository and needs its siblings `dokumenti-ui/` (shared look,
About, report form, updater, Store packaging) and, for a few consistency tests, `skripta/`. Node.js 22 or later.

```sh
npm ci
npm test              # copies the shared files, fetches Electron's binary, runs the plain-Node tests
npm start             # bundle the renderer and run in development
npm run build         # macOS: dist/XML Prikaz-darwin-arm64/XML Prikaz.app (ad-hoc signed; local use)
npm run smoke         # drives the packaged app (below)
npm run release -- --universal   # signed, notarised: dist/XMLPrikaz-<v>-universal.dmg + .zip (../dokumenti-ui/docs/RELEASING.md)
npm run build:win     # Windows x64 (also on a Mac): dist/XML Prikaz-win32-x64 and dist/XMLPrikaz-<v>-win-x64.zip
npm run installer:win # the same plus the per-user installer dist/XMLPrikaz-<v>-win-x64-setup.exe (unsigned)
npm run store:win     # on Windows: dist/XMLPrikaz-<v>-win-x64-store.appx (../dokumenti-ui/docs/RELEASING.md)
npm run sample        # samples/big-report.xml, the ~5 MB timing file (not committed)
npm run icon          # build/icon.icns (icon:win: build/icon.ico)
```

Download file names use the product name without the space (`XMLPrikaz-…`); the app, exe and data folder keep it
(`XML Prikaz.app`, `XML Prikaz.exe`, `~/Library/Application Support/XML Prikaz`, `%APPDATA%\XML Prikaz`).

`npm run smoke` runs the packaged app's hidden `--smoke-test` mode in a throwaway profile, in a transparent window
that never takes focus; every key, wheel and mouse event goes to the app's own window, never to the system; the
clipboard is saved and restored. It checks opening, depth, search, copying, the column dividers, wheel scrolling (the
viewport is always covered and only entering rows are rebuilt), languages, dark mode, a malformed file, About, the
report form and the updater against local stubs, and prints timings. By default it uses only generated and fixture
files (`scripts/make-big-sample.js`, `scripts/make-demo-files.js`, `test/fixtures/catalog-schema.xsd`).
`XMLVIEWER_SAMPLE`, `XMLVIEWER_SMOKE_SAMPLE_TERM` and `XMLVIEWER_XSD` point it at your own files instead (read only;
copies are used); `npm test` also takes `XMLVIEWER_SAMPLE`, `XMLVIEWER_SAMPLE2` and `XMLVIEWER_XSD` for extra checks.

The Microsoft Store screenshots (`docs/store/en`, `docs/store/bs`, 1920×1080) come from the app itself:
`XMLVIEWER_STORE_SHOTS_DIR=<dir> "<app exe>" --store-shots <catalog.xml> <large.xml>` with files from
`node scripts/make-demo-files.js <dir> [--products n]` (made-up data only). The Mac App Store screenshots
(`docs/appstore/en`, `docs/appstore/bs`, 2560×1600) use the same mode with `XMLVIEWER_STORE_SHOTS_SIZE=1280x800
XMLVIEWER_STORE_SHOTS_OUT=2560x1600`; the listing texts are in `docs/APP-STORE-LISTING.md`.

## Layout

```
src/main/      main.js (windows, menu, IPC), open-file.js, settings, recent files, smoke.js, store-shots.js
src/renderer/  index.html, style.css, src/app.js (virtual tree view), src/parse-worker.js
src/shared/    xml.js (parser), tree.js (rows, search, paths, copy), shortcuts.js
src/i18n/      en.json, bs.json
scripts/       build, bundle, sync-ui, notices, icons, installer-win(.nsh), sample generators
test/          run.js (npm test), smoke.js (npm run smoke), fixtures/
mac-native/    the original native macOS viewer this app was ported from (behaviour reference, not shipped)
```

## Known limitations

- View only: no editing, no saving, no validation against a schema, no XPath queries.
- DTDs are not loaded; only the internal subset's simple entities are expanded. External entities are never fetched.
- Very large files are held in memory as text and as a tree; 512 MB is the hard limit.
- The Windows setup.exe and zip are unsigned and not published; Windows users get the Store package (signed by
  Microsoft). Release notes: `docs/RELEASE-NOTES-<version>.md`.
