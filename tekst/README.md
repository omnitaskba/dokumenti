# Tekst

A very simple macOS (Apple Silicon) word processor whose one job is to open, edit and save
Microsoft Word (`.docx`) files. A Windows x64 build exists as an unsigned test build (see *Windows* below).

- **Electron 45** shell (same structure as the sibling app Tabele): native menu, one document per
  window, title shows the file name plus “— Edited” and the close-button dot when there are unsaved
  changes, save prompt on close, `open-file` handling (also before `ready`) and paths on argv.
- **Editing engine: [SuperDoc](https://www.npmjs.com/package/superdoc) 1.47.2 (AGPL-3.0)**, pinned
  exactly (see *Built on SuperDoc 1.x* below). It edits the OOXML itself and exports a real `.docx`,
  so parts it does not touch come back out unchanged. It runs fully offline in the renderer: it is
  bundled with esbuild into `src/renderer/build/`, telemetry is switched off, and the main process
  cancels every http(s)/ws request (the smoke test checks that none were attempted).
- `.doc`, `.rtf` and `.odt` open through macOS `textutil -convert docx` (into a temp file).
  They are always saved as a new `.docx` via Save As; the original is never overwritten.
- Interface in **English or Bosnian** (Tekst ▸ Settings…, ⌘,). Chosen language is stored in
  `~/Library/Application Support/Tekst/settings.json` as `{ "language": "en" | "bs", "spelling": true, "recent": [...] }`. On first
  run the default is Bosnian when the system language starts with bs, hr or sr, otherwise
  English. Switching applies right away, without a restart, and the open documents stay open.
- **Look: the shared “Dokumenti” style** (`../dokumenti-ui`, shared with Tabele and Prezentacije).
  `scripts/sync-ui.js` (run by every bundle, so by `npm start` and `npm run build`) copies its
  `tokens.css` and `components.css` into `src/renderer/generated/`; those copies are generated
  (git-ignored, never edit them; `npm test` checks they match the source byte for byte). The root is
  `<html class="dk-root dk-window" data-app="tekst">` (indigo accent). The top is the shared **primary menu**
  (`components.css` `.dk-tabrow`, `toolbar.js`, `filemenu.js`): a filled **File / Datoteka** button opens the
  **file menu** (New, Open…, Save, Save As… | Print…, Export as PDF… | Settings…, with shortcuts), then the tabs
  **Type / Insert / Page / Review / Help** (Tekst / Umetni / Stranica / Pregled / Pomoć); nothing
  else is in the tab row (every file action is in the file menu and on its shortcut). Below the tabs is the
  selected tab's **strip** (a `dk-panel dk-toolbar__options` per tab): its groups (`dk-cluster`s) wrap into one to three
  balanced rows, never splitting a group; a tab that would need a fourth row puts its lowest-priority groups
  (`data-dk-drop`) into a "More / Više" button. The strip's height follows the tab (the File button, the tab row and
  the strip's top never move); the document area and the find bar follow it. Help holds labelled buttons
  (`.dk-labelbtn`): Report a problem, Request a feature (the shared report form with that type preselected), then
  Check for Updates… and About Tekst, as in the native Help menu. The Type strip holds SuperDoc's own controls: its
  toolbar is mounted out of sight (`#toolbar`, hidden) and app.js moves each item container into Tekst's groups
  (`HOME_GROUPS`: undo/redo, style, font + size, B/I/U/S + sub/superscript, colours, alignment + spacing, lists, table,
  format painter); after a SuperDoc remount (every window resize) the new containers are adopted. A status
  bar runs along the bottom. `style.css` uses token variables only, and themes SuperDoc through
  its public `--sd-ui-*` CSS variables and `uiDisplayFallbackFont`. SuperDoc 1.x draws the caret and
  the selection with inline colours, so their painted overlay elements
  (`.presentation-editor__selection-caret`, `__selection-rect`) are recoloured to the accent by class.
- **Icons** come from the suite's pack (`../dokumenti-ui/icons/icons.js`, copied to
  `src/renderer/generated/` by `scripts/sync-ui.js`, global `DokumentiIcons`): Tekst's markup only
  names them (`data-dk-icon`), and SuperDoc's toolbar gets the same outline icons through its public
  `modules.toolbar.icons` option (`src/renderer/src/icons.js` maps SuperDoc 1.x's icon ids, e.g.
  `alignLeft`, `tableActions`, `addRowBefore`, `paintbrush` for the style picker, to pack names).
  Not replaceable through SuperDoc 1.x's config, so still SuperDoc's own glyphs: the dropdown carets
  (1.x reads them from its built-in icon set, not from the config), the icons inside the alignment
  dropdown, the colour swatches' check mark, the font list's previews and the link popover.
  SuperDoc 1.x lays its toolbar items out in its own order (the config only filters them); the order
  is Tekst's `HOME_GROUPS` (the containers are moved into those groups); the style picker is kept icon-only.

## Features and where they come from

Everything goes through SuperDoc's public surfaces (config, the UI controller from
`createSuperDocUI()` in `superdoc/ui`, the Document API at `superdoc.activeEditor.doc`), wrapped where
1.x differs by `src/renderer/src/sd1.js`; nothing in SuperDoc (or in `node_modules`) is patched. One
call uses the typed but legacy `editor.commands` surface (page break, see the table).

| Feature | How |
|---|---|
| Type: styles, font, size, bold/italic/underline/strikethrough, colours, alignment, line spacing, lists, indent, table actions, format painter, clear formatting | SuperDoc's toolbar (`ui.toolbar.items`) |
| Type: subscript, superscript (toggle, pressed state), paragraph spacing before/after | Tekst buttons → `doc.format.vertAlign`, `doc.format.paragraph.setSpacing`; the current state is read from the painted text (`sd1.js` `readFormat`: `ui.viewport.getRect` + the painted run's computed style), since 1.x has no `doc.format.readSelection` |
| Insert: page break (⌘↩) | at the caret, an inline `<w:br w:type="page"/>`: the editor's `insertPageBreak` command (what SuperDoc's own Mod-Enter runs; 1.x's Document API inserts breaks only between blocks), falling back to `doc.insert` of a break after the paragraph |
| Insert: table (grid picker), image (file picker), link (⌘K) | Tekst popovers → toolbar command `table-insert`; `doc.create.image` inline at the caret (`inParagraph`); `doc.hyperlinks.insert` (link with its own text) or the `link` command on a selection |
| Insert: horizontal line | a new empty paragraph with a bottom border (`create.paragraph` + `format.paragraph.setBorder`), as Word does for `---` |
| Insert: date | today's date as **text** in the language's format (1.x does not evaluate `DATE` fields and refuses a cached result) |
| Insert: symbol | a small set of common characters, `doc.insert` text |
| Page: paper size (A4, Letter), orientation, margins (Normal, Narrow, Wide) | `doc.sections.setPageSetup` / `setPageMargins` on every section (written to `w:sectPr`) |
| New document's paper | A **new** document is A4, or US Letter when the system region (`app.getLocaleCountryCode()`: macOS Region, Windows regional format; falling back to the system locale's country) is a Letter country (`src/shared/paper.js`: US, CA, MX, PH, CL, CO, VE, CR, GT, PA, DO, PR, SV, NI). The renderer takes SuperDoc's own blank template (public `BlankDOCX` export), sets `w:pgSz` in its `w:sectPr` (margins unchanged) and loads it with `isNewFile: true`, as SuperDoc does with its blank. Opened documents keep their own size |
| Save errors | the dialog's detail is a short localised explanation by error code (`src/main/save-error.js`: no permission / read-only, open in another program, disk full, folder gone, otherwise generic), with only the file name; the raw error goes to the console |
| Review: comments (new comment, panel shown/hidden) | Tekst's small composer → `ui.comments.createFromCapture` (1.x has no public call that opens its own composer); the comment cards, replies and resolve are SuperDoc's panel. Hiding the panel hides SuperDoc's sidebar (`modules.comments.displayMode` is read only at start); highlights stay |
| Review: Editing / Track Changes, accept/reject current or all, previous/next change | `setDocumentMode('suggesting')`, command `track-changes-accept-selection`, `ui.trackChanges.acceptAll/rejectAll`, `ui.trackChanges.navigate*` |
| Review: spelling on/off, word count | see Spelling; word count dialog from the status bar counts |
| Find and replace (⌘F, ⌥⌘F, ⌘G, ⇧⌘G, Edit menu) | Tekst's find bar; `sd1.js` searches with `superdoc.search()` / `goToSearchResult()` and replaces through `doc.query.match` + `doc.replace` (match case, next/previous, replace, replace all) |
| Print… (⌘P), Export as PDF… (⇧⌘E) | the exported .docx is rendered in a hidden print view (SuperDoc, all pages painted, no chrome) and printed with `webContents.print` / `printToPDF`; each page keeps its own size (named `@page` rules) |
| Status bar | page X of Y (caret page; the painted pages), word count (selection count when selected; characters on hover/click), zoom 50–200 % (⌘= ⌘- ⌘0) through `ui.zoom` |
| Spelling | Electron's spellchecker (macOS system checker and languages) feeds SuperDoc's proofing engine (`proofing.provider`), which underlines misspelt words in its page layout. Right-click: native menu (main-process `context-menu`) with suggestions, Add to Dictionary, Cut/Copy/Paste; the word is found under the pointer in the painted page, and a suggestion replaces the occurrence whose painted rectangle holds the pointer (`ui.viewport.getRect`) |
| Open Recent | File ▸ Open Recent (last 10, Clear Menu) from `settings.json` (`recent`), plus `app.addRecentDocument` for the Dock; temp/smoke files are skipped |

**Removed in the 1.x port:** Insert ▸ *Page Number*. SuperDoc 1.x's Document API can create a
paragraph in a header/footer story but cannot address it afterwards (`fields.insert` and
`format.paragraph.*` find no block there, and structural field inserts are gated behind an untyped
internal option), so no page-number field can be placed through public API. Page numbers already in
a document are kept and shown.

State kept when the editor is rebuilt (language change, spelling toggle): selected group, zoom,
comments panel, Editing/Track Changes mode, open find bar.
- Licence: **AGPL-3.0-only** (to match SuperDoc).

## Commands

```sh
npm install
npm test          # plain-Node tests: sample, docx checker, textutil, i18n (all keys used exist), icons, word counts, Open Recent
npm start         # bundle the renderer and run in development
npm run build     # -> dist/Tekst-darwin-arm64/Tekst.app (arm64, ad-hoc signed, verified)
npm run release   # signed + notarised dist/Tekst-<version>-arm64.dmg (see Release builds below)
node scripts/build.js --install   # build + replace /Applications/Tekst.app (saves and reopens open documents, see below)
npm run smoke     # packaged app: look checks, open sample.docx, type, switch language, save, check the saved file
npm run probe     # dev check: what survives an unchanged open → save (comments, tracked changes, …)
npm run sample    # regenerate sample.docx (uses the docx package)
npm run icon      # regenerate build/icon.icns
npm run icon:win  # regenerate build/icon.ico (plain Node, any OS)
npm run build:win      # -> dist/Tekst-win32-x64/ + dist/Tekst-<version>-win-x64.zip (UNSIGNED, cross-built on the Mac)
npm run installer:win  # the same + dist/Tekst-<version>-win-x64-setup.exe (per-user NSIS installer, UNSIGNED)
```

`npm run smoke` runs `Tekst.app/Contents/MacOS/Tekst --smoke-test sample.docx --smoke-out <tmp>`.
Besides the checks below, `src/main/smoke-features.js` drives the new features through the app's own
webContents (real clicks and key events, never OS-level input): the four groups, ⇧⌘X, the superscript
button, ⌘E/L/R/J, ⇧⌘7/8, ⌘B/I/U, ⌘Z/⇧⌘Z, ⌘A, ⌘K, ⌘↩ page break, Insert ▸ Table, Page ▸ Landscape, a
comment through Tekst's composer (shown in SuperDoc's panel), a tracked insertion, status-bar counts (against an independent
count of sample.docx), ⌘F / ⌥⌘F replace all, the spelling right-click menu, zoom and Export as PDF; the
UI state across the language rebuild is checked too. Node then checks the saved file (strike,
superscript, page break, table, landscape `w:pgSz`, comment, `w:ins`, replaced text) and the PDF (page
count, page size, extractable text, via pdf.js: `pdfjs-dist`, a devDependency used only by this
check, not bundled).
The app opens the file, waits for the pages to render, checks key text (including header and
footer) is in the DOM, checks the Dokumenti look (`data-app="tekst"`, `--accent` = indigo, the filled
File button, no quick-access icons, a hovered tooltip (the status bar's Zoom In) showing name + shortcut
in both languages), the primary menu at 1200 / 830 / 640 px (the minimum window width) on every tab in English and Bosnian (tab row
and strip top never move, one to three rows, no split group, separators only between groups on a row,
rows balanced, the document area right below the strip, SuperDoc's controls adopted, the File menu inside
the window), the File menu by mouse and keyboard, a SuperDoc dropdown opening and closing on its trigger,
and that no Tekst window became the focused window (test input goes to the page only: `focusOnWebView`,
windows shown inactive); it saves screenshots to `<tmp>/shots/` (`<w>-type`, `<w>-help`, `<w>-filemenu`,
a dropdown open, Settings, …),
clicks at the end of the last paragraph and types a marker sentence with
real input events (`čćžšđ ČĆŽŠĐ` included), switches the UI to Bosnian and back (checking the
File button and menu, SuperDoc's tooltips and the native menu), then saves through the normal Save As code
path. It also checks the save prompt when closing a dirty window, with the dialog stubbed to
answer Cancel and then Don't Save. It prints one `SMOKE OK: …` line and exits 0, or
`SMOKE FAIL: …` and exits 1 on any failure or renderer console error. Node then unzips the
saved file and checks the marker text, the original text, the table, the image (media part
present and referenced), list numbering, heading styles, the header and footer parts and run
formatting. Smoke runs use a temporary profile, so your real settings are never touched.

The smoke run then tests `--save-all-and-quit`: a second app instance with its own temporary
profile and Documents folder (so its single-instance lock never meets your running Tekst) opens a
copy of sample.docx, an `.rtf` (next to an existing `Letter.docx`) and an untitled window and
types into each; a second process sends `--save-all-and-quit`, and Node checks the result JSON and
the files (edit in the .docx's `word/document.xml`, `Letter 2.docx`, `Untitled <date time>.docx`); the host runs with `TEKST_REGION=BA`, honoured only in test mode, so the
untitled file must be A4). The hidden-window repeat runs with `TEKST_REGION=US`: its untitled file must be Letter and
the opened A4 sample must stay A4.
It repeats that with the host's windows **hidden, minimised and covered** by another window (a dirty
`.docx` and a dirty untitled document each time; the host checks that the pages report
`visibilityState` `hidden` first), because that is where Tekst is when the installer runs.

## Save all and quit (used by `--install`)

Tekst is single-instance: launching it again forwards files to the running instance.
`Tekst.app/Contents/MacOS/Tekst --save-all-and-quit [--result <file.json>]` asks the running
instance to save every document with unsaved changes without any dialog — a `.docx` in place; a
converted `.doc`/`.rtf`/`.odt` as `<name>.docx` next to the original; an untitled one as
`~/Documents/Untitled <YYYY-MM-DD HHmmss>.docx`; a new file never overwrites an existing one
(`" 2"`, `" 3"`, … is appended). It then writes
`{ "saved": [{ "from", "to" }], "open": [paths], "errors": [] }` (`from` is `null` for an untitled
document) to the result file, prints it, and quits. If a save fails it stays open and reports the
error (exit 1). With no instance running it exits 0 with empty lists.

It works while Tekst is in the background. SuperDoc's DOCX export waits for animation frames, and
Chromium stops those in a window that is hidden, minimised, fully covered or on another Space, so an
export started there never finished (the cause of `save timed out` during `--install`). Every
export (save, save-all, the close prompt's Save, Print, Export as PDF) therefore turns background
throttling off for its window while it runs (`keepAwake` in main.js, requested by the renderer's
`exportBytes()`). The window does not appear and does not take focus. A save that still stalls is
reported with its stage: `renderer not responding`, `stage: export` or `stage: write` (60 s each
document, `TEKST_SAVE_TIMEOUT_MS` to change it). `--install` prints these errors.
`node scripts/build.js --install` uses it when the installed Tekst is running: it waits up to 30 s
for the app to exit (and aborts the install on an error or timeout, leaving the build in `dist/`),
replaces the app, and reopens it with the documents that were open.

Test runs (smoke and the save-all host) use fully transparent windows that let clicks through
(`TEKST_TEST_VISIBLE=1` shows them), so they do not appear over your work; the "covered" save-all case
puts its windows under a small opaque cover window in the bottom-right corner for a few seconds.

Dev extras: `TEKST_PROBE=<file.js>` (smoke mode) runs a script in the renderer, prints the result and
exits; `TEKST_SMOKE_FEATURES_ONLY=1` / `TEKST_SMOKE_SKIP_LAYOUT=1` shorten a smoke run.
`TEKST_SMOKE_INTERACTIVE=1` also tests ⌘B, ⌘Z, ⇧⌘Z, copy/paste (this overwrites the
clipboard) and ⌘F with real key events. `TEKST_SMOKE_SCREENSHOT=/path.png` saves a screenshot.
`--smoke-plain` opens and saves without editing.

## Windows (x64, unsigned test build)

Built on the Mac (`npm run installer:win`; nothing macOS-specific runs for `--win`), ported the same way as the
sibling app Tabele. Test checklist for the Windows tester: **`docs/WINDOWS-TESTING.md`**.

- **Packaging:** `scripts/build.js --win` bundles the renderer and cross-packages `win32-x64` with
  `@electron/packager` (exe icon from `build/icon.ico` + version resource: product Tekst, OMNITASK d.o.o. Sarajevo,
  FileVersion `<version>.0`), puts the legal files into `resources\` (notices worded for Windows) plus
  `resources\build-number.txt` (shown in About), and zips it as `Tekst\…` with jszip.
  `--installer` adds `scripts/installer-win.js`: electron-builder **26.18.1** (pinned devDependency, MIT; only its
  NSIS target on the prepackaged folder; it downloads NSIS/7-Zip into its own cache on first use). One-click, per
  user, `%LOCALAPPDATA%\Programs\Tekst`, Start menu + desktop shortcuts, `InstallLocation` in the Uninstall entry,
  settings kept on uninstall. `scripts/installer-win.nsh` registers **.docx only** as an "Open with" candidate
  (ProgID, `OpenWithProgids`, `Applications\Tekst.exe`, Capabilities); it never becomes the default app.
- **Formats:** `.doc`/`.rtf`/`.odt` use macOS `textutil`, so Tekst for Windows **opens .docx only** (owner's
  decision): the Open dialog offers .docx, the installer registers .docx, and such a file passed on the command line
  (Explorer, a second start) gets a localised message "Tekst for Windows opens .docx files only". Tekst has no
  drag-and-drop onto its window on either platform.
- **Platform code** (pure and unit-tested): `src/main/platform.js` (formats and Open filters, argv files with
  Windows paths, case-insensitive same-file check, window title `Name - Tekst` / `*Name - Tekst`, spell-checker
  languages), `src/main/menu.js` (the menu per platform: no app menu on Windows, Settings… and Exit at the end of
  File, About / Check for Updates… / Report a problem… in Help, no Window menu, `&` doubled), `src/shared/shortcuts.js`
  (tooltip labels ⌘ → Ctrl+…, and the renderer's key table: Ctrl on Windows, redo Ctrl+Y, find and replace Ctrl+H,
  never Ctrl+Alt because that is AltGr on Bosnian/Croatian keyboards), `src/main/recent.js` (drive paths, case).
- **Main process on Windows:** `setAppUserModelId(bundleId)`; closing the last window quits; single instance with
  the second start's argv/cwd forwarded as additionalData (files open in the running app, `--save-all-and-quit`
  works the same); `setDocumentEdited`/`setRepresentedFilename` and `/usr/bin/id` only on macOS (author name on
  Windows: the account name).
- **Spelling:** on macOS the system checker. On Windows Electron uses Hunspell dictionaries that it downloads from
  Google's CDN by default (Electron docs: spellchecker tutorial, `ses.setSpellCheckerDictionaryDownloadURL`). Tekst
  stays offline: the download URL points at a closed loopback port, so no dictionary is fetched and spelling marks
  nothing (no false underlines; right-click shows Cut/Copy/Paste). A `.bdic` already in `%APPDATA%\Tekst\Dictionaries`
  is used (languages: English (US) plus Croatian for a Bosnian/Croatian/Serbian UI or system).
- **Fonts:** Windows has Calibri, Cambria, Arial, Times New Roman and Segoe UI, so Word documents render in their own
  fonts there (the UI font stack ends in Segoe UI). SuperDoc's bundled substitute font pack is not configured.
- **Updates:** the shared updater's Windows path (download the `Tekst-<v>-win-x64-setup.exe`, save every document
  with Tekst's `saveAllDocs()`, quit, start the installer) is wired; Check for Updates… is in Help.

## Release builds (`npm run release`)

`node scripts/build.js --release` uses the shared `../dokumenti-ui/scripts/release.js`; the full procedure, one-time
notary setup (keychain profile `dokumenti-notary`, Apple ID or App Store Connect API key) and the pre-flight checklist
are in **`../dokumenti-ui/docs/RELEASING.md`**. In short: preflight (certificate + notary credentials; stops before
building), notices, package (Info.plist from package.json: bundle id, version, build number `YYYYMMDDHHmm`,
copyright, `LSMinimumSystemVersion` from Electron), sign inside-out with the hardened runtime, notarise and staple the
**app**, build `dist/Tekst-<version>-arm64.dmg` from the stapled app, sign, notarise and staple the DMG, Gatekeeper
checks, path + size + sha256. `-- --skip-notarize` signs only; `-- --dry-run` prints the commands; `-- --universal`
builds an arm64 + x86_64 app (`dist/Tekst-<version>-universal.dmg`). It never installs.

## Licence, About, public release

- **Tekst is AGPL-3.0-only (because it bundles SuperDoc, AGPLv3)** (`LICENSE`, official text from gnu.org). package.json: `license`, `author` and `copyright`
  (OMNITASK d.o.o. Sarajevo), `bundleId` (the one place for the bundle identifier; **must be final before the first
  public release**) and `repository.url`.
- **TODO before a public release: fill in package.json `repository.url`** with the public source of the released
  version. While it is empty, the About window and `SOURCE.txt` say "Source code: available on request from OMNITASK
  d.o.o. Sarajevo" (a written offer, valid for three years).
- `scripts/notices.js` (run by every build) writes `THIRD-PARTY-NOTICES.txt` from the packages in the esbuild bundle (metafile), with each licence text,
  plus Electron/Chromium and Lucide; a licence outside the allow-list or without a text fails the build (reviewed
  decisions: `scripts/licence-review.json`). Build output copies `LICENSE`, `THIRD-PARTY-NOTICES.txt`, `SOURCE.txt`,
  `LICENSE.electron.txt` and `LICENSES.chromium.html` into `Tekst.app/Contents/Resources`.
- **About** (app menu → About Tekst, the shared Dokumenti About window): version + build, copyright, licence line,
  source line, Licence / Third-party notices views. Checked by the smoke test.
- **Open source only.** Everything Tekst ships is under an allow-listed open-source licence; `licence-review.json`
  has no exceptions, so a public-release notices build passes without `DOKUMENTI_ALLOW_BLOCKED_LICENCES`. Two
  packages ship without a licence file (`@hocuspocus/provider`, `@hocuspocus/common`, MIT): their text is the
  `LICENSE.md` of their repository at the published commit (npm `repository` + `gitHead`; holder überdosis GbR),
  recorded with its source in `licence-review.json`. `npm test` fails if `@superdoc/docx-engine` appears in
  package.json, the lockfile, `node_modules` or the bundle, or if `superdoc` is not exactly 1.47.2.

## Built on SuperDoc 1.x

Tekst uses **SuperDoc 1.47.2**, the last release (npm dist-tag `legacy`) before SuperDoc 2.x, which
depends on `@superdoc/docx-engine`: a **proprietary** component (Harbour Enterprises, Inc. d/b/a
SuperDoc) that may not be redistributed. Shipping it would make Tekst not open source and not
distributable under the AGPL, so Tekst was ported back to 1.x (December 2026).

What that means for maintenance:
- **Pinned:** `superdoc` is `"1.47.2"` exactly. Do not upgrade to 2.x (the test suite fails if
  the engine appears); 1.x releases after 1.47.2 must be checked for the same dependency first.
- **No new SuperDoc features or fixes** reach Tekst unless the 1.x line gets them; security or
  rendering fixes in 2.x have to be judged case by case. The AGPL source of 1.47.2 stays available.
- **Where 1.x differs**, `src/renderer/src/sd1.js` adapts it: no `ui.search` (search state machine
  over `superdoc.search()`), no `doc.format.readSelection` (formatting read from the painted page),
  no `applyAndWait` (`selectTarget` via `ui.selection.restore`), no composer API (Tekst's composer),
  no runtime comments-layout switch (the panel is hidden by CSS), toolbar config under
  `modules.toolbar` with 1.x item and icon names, ids from `viewport.positionAt` that do not match
  `query.match` (geometry decides).
- **DOM-level couplings** (may break with any SuperDoc update, checked by the smoke test): the
  toolbar item containers (`.sd-toolbar-item-ctn`, `data-item`; moved into the Type strip's groups), the style picker
  (`.sd-toolbar-item--linked-styles`), the comments sidebar (`.superdoc__right-sidebar`), the
  hidden ProseMirror host (`.presentation-editor__hidden-host`, for "the document has focus"), the
  caret/selection overlay classes, and painted runs (`.superdoc-text-run`) for formatting reads.
- **Other 1.x workarounds in Tekst's code**: a package without `word/styles.xml` (what `textutil` writes for
  converted `.rtf`/`.doc`/`.odt`) gets a minimal styles part before loading, because 1.x's export throws
  without one (`ensureStylesPart` in `sd1.js`); an export that 1.x reports as failed through
  `onException` is treated as failed instead of saving the unedited original; the print view hides
  1.x's hidden editor host, selection overlay and live region and clears its inline stack height, which
  otherwise add empty sheets to Print / Export as PDF; `goToSearchResult` focuses the editor, so the
  find bar takes the focus back while the user types in it.
- **Export** runs in the page's main thread in 1.x (2.x used a worker from the engine); background
  saves still need the window kept awake (`keepAwake`), which the smoke test checks with hidden,
  minimised and covered windows.

## Layout

```
src/main/      main.js (windows, menu, file IO, conversion, IPC), preload.js, settings.js, smoke.js
src/main/      … recent.js (Open Recent list), smoke-features.js, platform.js + menu.js (per-platform, pure)
src/renderer/  index.html, style.css, src/app.js (SuperDoc host), src/sd1.js (SuperDoc 1.x adapter), src/spelling.js (proofing provider), src/icons.js
               -> build/ (esbuild output); generated/ (shared CSS + icon pack copies)
src/shared/    text-stats.js (word/character counts), shortcuts.js (shortcut labels + key table per platform)
src/i18n/      en.json, bs.json, index.js (t(key, vars), English fallback)
scripts/       build.js, installer-win.js + installer-win.nsh, bundle.js, notices.js + licence-review.json, sync-ui.js, make-sample.js, make-icon.js, png.js, fidelity-probe.js
test/          run.js (npm test), smoke.js (npm run smoke), docx-check.js
```

## What was checked about fidelity

`npm run probe` builds a document with comments, tracked insertions and deletions, a footnote,
a hyperlink, a bookmark, an AUTHOR field, a TOC, a page break and a second landscape section.
It opens and saves that document in the packaged app without editing it. Every one of those
features was still in the XML afterwards. The probe checks XML markers only: it does not check
that Word renders the result the same way, and edits near those features were not tested.

## Known limitations

- **SuperDoc's page text is not an editable text field**, so Chromium's own spellchecker cannot see it;
  Tekst asks the same system checker word by word and SuperDoc draws the underlines. After **Add to
  Dictionary** the underline stays until that paragraph is checked again (next edit). Turning
  spelling off or on rebuilds the editor (undo history is lost, as on a language change).
- **Page setup applies to every section** (Word's "Whole document"); there is no per-section choice.
- **No header/footer entry button**: SuperDoc has no public command to start header/footer editing
  (double-clicking the header or footer area is SuperDoc's own way in).
- **Print…** opens the system print dialog for the print view; it was not exercised by the smoke
  test (that would show a dialog). Export as PDF is tested. Links print as their text.
- **Comments**: Tekst's composer is localised; the reply box and comment cards are SuperDoc's own UI
  and stay in English. The author name is the macOS full name. SuperDoc 1.x also shows its own small
  comment bubble beside a selection.
- **Undo inside tables (SuperDoc 1.x bug)**: after a formatting change inside a table cell, the next
  ⌘Z can also take that change back together with later typing, and ⇧⌘Z then has nothing to redo.
  Undo/redo of ordinary text works (checked by the smoke test).
- **Formatting state in table cells**: SuperDoc 1.x reports Bold as active inside table cells whose
  table style is bold-capable (its own toolbar state), even when the text is not bold: such runs carry
  an explicit "off" (`<w:b w:val="false"/>`) that 1.x imports as an active mark. ⌘B/⌘I/⌘U/⇧⌘X and the
  B/I/U/S buttons compare that state with the painted text and toggle twice when they disagree, so one
  press turns the formatting on, as in Word.
- **Horizontal scrolling**: landscape pages, or the comments sidebar next to a page, can be wider than
  the window; the document then scrolls sideways (use zoom).

- **Conversion of `.doc`, `.rtf` and `.odt` is lossy, because `textutil` is lossy.** Its .docx
  writer emits neither tables (cells become separate paragraphs) nor real list numbering
  (bullets become plain text, and sometimes disappear for .rtf). Images in such files were not
  tested. Text, bold, italic, headings and Bosnian characters do come through.
- **`.dotx` is not supported.**
- **Changing the language rebuilds the editor** from the current document, because SuperDoc
  reads its UI strings only when the editor is created. The text and the “Edited” state are kept,
  but the undo history and the cursor position are lost.
- **The “Edited” state does not clear on undo.** Undoing back to the saved state still shows the
  document as edited.
- **Fonts:** only fonts installed on the computer are used. A document that uses Calibri on a Mac
  without Office is shown in a fallback font, but the font name in the file is not changed.
- **Toolbar width:** SuperDoc's ⋮ overflow menu would hide controls in narrower windows
  (`hideButtons: false` keeps them all visible); in narrow windows the Type strip's groups wrap onto
  up to three rows, then go into the strip's More button.
- **Theming limits:** SuperDoc's toolbar icons are its own filled glyphs (not the Dokumenti stroke
  icons), its tooltips are its own component (styled through its variables, but with an arrow and
  no shortcut), the colour pickers' swatches, the right-click menu and the link/image dialogs keep
  SuperDoc's layout, and the macOS dialogs (save prompt, alerts) are native.
- **Parts of the interface stay in English** in Bosnian mode. These are parts of SuperDoc that
  have no label-override API: accessibility (aria) labels on toolbar buttons, dropdown option
  names (alignment, line height, zoom), the right-click context menu, the link and image
  dialogs, the comment cards and composer, and loading or error overlays. Style and font names come
  from the document and are not translated.
- The `--install` copy and file associations use `LSHandlerRank = Alternate`, so Tekst appears
  under “Open With” without taking over as the default app.
