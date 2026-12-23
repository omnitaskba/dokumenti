# Tabele

A very simple macOS (Apple Silicon) spreadsheet app whose one job is to open, edit and save Excel files. Unsigned
Windows x64 test builds are made from the same source (see *Windows* below).

- **Electron** app; the workbook logic (`src/core/book.js`) runs in plain Node in the main process.
- **ExcelJS** workbook is the source of truth and is mutated in place, so anything you don't touch
  (styles, widths, merges, number formats, other sheets, defined names) survives a save.
- **HyperFormula** (GPL v3) evaluates formulas. If it can't evaluate one (unsupported function,
  external reference…), the cached result stored in the file is shown instead.
- **SSF** renders numbers and dates with the cell's number format.
- `.xls`, `.csv` and `.tsv` are imported via SheetJS; `.xlsm` opens but macros are dropped.
  Saving any of these always goes to a new `.xlsx` via Save As.
- **Window chrome** (floating panels on a tinted window background) under the standard macOS title bar
  (file name + edited state via the native window title); New, Open, Save, Save As | Undo, Redo | Bold, Italic are
  icon-only buttons in one panel, with a styled tooltip (name + shortcut, after 0.4 s on hover or
  keyboard focus; `data-tip`/`data-kbd`, no native `title`). The option-group tabs and their card sit to
  the right of it, or wrap below when the window is narrow; the sheet is its own card. All chrome
  colours, radii, shadows, sizes and fonts are CSS variables from the shared Dokumenti package
  `../dokumenti-ui` (`tokens.css` + `components.css`), copied into `src/renderer/generated/` by
  `scripts/sync-ui.js` (run by `npm start` / `npm run build` / `npm run sync-ui`; generated, do not edit;
  `npm test` checks they match byte for byte). `style.css` defines none of those variables itself.
  **Icons** all come from the shared pack (`../dokumenti-ui/icons/icons.js`, copied to `generated/icons.js`,
  global `DokumentiIcons`): `data-dk-icon="name"` + `hydrate()`, or `DokumentiIcons.svg(name, {swatch})`.
  Tabele has no icon path data of its own (`npm test` checks).
- **Quick options bar**: ~150 ms after a selection settles a small bar appears centred above it (below
  it on row 1 / when there is no room; inside the visible grid; never over the active cell) with the 6
  most-used cell commands and "…" for the rest (Bold, Italic, Text/Background colour, Auto-fit, Copy,
  Cut, Paste, Clear, Insert/Delete row/column). Uses are counted from every entry point (toolbar,
  groups, menus, shortcuts, context menus, the bar) and stored debounced in settings.json
  (`commandUsage`); the order (`src/core/quickbar.js`, ties by the initial order) is only recomputed
  when the selection changes. Hidden while editing, scrolling, a popover/context menu is open, the
  window is inactive, or after Escape or its × button (last on the bar; until the selection changes). It never takes keyboard focus.
  Off switch: Settings → *Show quick options on selection* / View → *Show Quick Options on Selection*
  (`quickBar` in settings.json).
- **File menu**: the filled *File / Datoteka* button at the start of the tab row opens it (shared
  `generated/filemenu.js`): New, Open…, Save, Save As… (also CSV) | Print…, Export as PDF… | Settings…, with icons and
  shortcuts; mouse and keyboard (Enter / Space / ↓ open, arrows, Home / End, Escape back to the button). The tab row
  holds only the File button and the tabs (no quick-access icons): every file action is in the File menu and on its
  shortcut.
- **Option groups** (the primary menu): tabs on top of the menu strip (options card); each tab shows its group's options. Groups are the
  `OPTION_GROUPS` array in `src/renderer/app.js`; an option's `type` (`button` by default, or `color`)
  picks its renderer in `OPTION_TYPES`.
  - **Help / Pomoć** (always the last tab; labelled buttons, shared `.dk-labelbtn`): *Report a problem* and *Request a
    feature* (the shared report form with type `problem` / `request` preselected), then *Check for updates…* (the
    updater's manual check, as in the native menu) and *About Tabele*. The file menu has no report item.
  - **Home / Početna** (first, selected at start): undo / redo, font (workbook fonts + installed common fonts) and size
    (list or type-in), underline (⌘U), strikethrough (⇧⌘X), align left/centre/right (⌘L/⌘E/⌘R), top/middle/bottom,
    wrap text, Merge & centre split button (merge, unmerge; warns when values would be dropped), number format
    (General, Number `0.00`, Currency, Percent `0.00%`, Short/Long date, Time `hh:mm`, Text `@`; real Excel codes,
    `src/core/numfmt.js`), more/fewer decimals, thousands separator, and AutoSum (split: Sum, Average, Count,
    Min, Max). Currency follows Settings → *Currency* (`currency`: auto = KM in Bosnian, € otherwise; KM, €, $).
    Bosnian dates use `dd"."mm"."yyyy"."` / `[$-141A]d". "mmmm yyyy"."` (Bosnian month names, also in Excel).
    Controls show the active cell's state. Everything is in Format menu too. One IPC call per action over the
    whole selection (`Book.setStyle` / `adjustNumFmt` / `setBorders` / `mergeCells`), fresh style object per
    cell, one undo step each (merge undo restores dropped values).
  - **View / Prikaz**: *Auto-fit selected columns* and *Auto-fit all columns* (also in the View menu,
    the column-header context menu, and by double-clicking a column's resize edge).
  - **Design / Dizajn**: *Text colour / Boja teksta* and *Background colour / Boja pozadine*, split
    buttons: the main part applies the last-used colour (shown as the bar under the icon, remembered
    in localStorage), the arrow opens a 40-swatch palette (`src/core/palette.js`) with
    *Automatic / Automatski* resp. *No fill / Bez boje* and *More colours… / Više boja…* (native
    colour panel; live changes are coalesced into one undo step). Closes on pick, Escape or an
    outside click; the grid keeps keyboard focus. Also in Format → Text Colour / Background Colour
    (reset, seven named colours, More colours…). Applies to every cell of the selection, empty cells
    included, in one IPC call (`Book.setColor`, ~0.3 s for 100,000 cells): `font.color = {argb}` /
    `fill = solid pattern`; reset removes the colour key (the rest of the font stays) or the fill.
    Each cell gets a fresh style object (ExcelJS shares them). One undo step per apply.
    *Borders / Ivice* (split): all, outside, thick outside, bottom, top, left, right, none — written on the
    correct edge cells (merged areas included) and drawn in the grid.
- **Data / Podaci** group (between Home and View) and Data menu:
  - **Sort A→Z / Z→A** (`Book.sort`, `src/core/sort.js`) by the active cell's column: the selection when it has more than one
    row, otherwise the data block around the active cell (the filter range inside a filtered list). Title rows of merged cells
    above the list and a totals row below it (a formula over every row above) stay put; the header row is detected (text over
    numbers/dates, or a bold/filled first row). Whole rows of the list move with their formats (style objects are moved, never
    mutated). Order: numbers (and dates) < text < TRUE/FALSE < errors, blanks always last; descending reverses it except blanks;
    text by `Intl.Collator('bs', {numeric})` (č ć dž đ š ž, "Item 2" < "Item 10"). Formulas: a reference to the formula's own
    row inside the sorted columns follows the row (cut/paste semantics); references outside the sorted rows, to other sheets, to
    whole columns or covering all sorted rows stay. A formula that refers to *other* rows of the list (running totals…) makes the
    sort **refuse** with a message naming the cell; merged cells inside the rows refuse too. One undo step. 50,000 rows ≈ 0.7 s.
  - **Filter** (⇧⌘L): dropdown buttons on the header row (active columns drawn filled with the filter icon); each dropdown has
    sort, search, a checklist of distinct values with (Blanks), Select all / Clear, OK / Cancel. Rows are hidden; row numbers stay
    real. Saved as the worksheet `autoFilter` + hidden rows (Excel opens it filtered; ExcelJS cannot write filter criteria, so
    Excel shows the hidden rows but no ticked-off values). A file that arrives filtered shows its dropdowns; its hidden rows stay
    hidden, and values that only occur in hidden rows show unticked. **Clear filter** (all rows, buttons stay) and **Remove filter**.
    Copy from a filtered list copies the visible rows only (internal paste keeps formats/formulas). Every filter change is one undo step.
  - **Find and replace** (⌘F, ⌥⌘F, ⌘G / ⇧⌘G): a panel at the top right of the sheet; Return / ⇧Return next / previous, match count,
    match case, whole cell, look in values (displayed text) or formulas, this sheet or the whole workbook. Replace / Replace all
    work on cell contents (with "values", formula cells are left alone), one undo step across sheets, and report the count
    (⌘Z in the panel undoes the replacement). Escape closes it and returns to the grid.
- **View / Prikaz** additions: **Freeze panes** (top row, first column, at selection, unfreeze): frozen rows/columns are drawn a
  second time in overlays inside the scrolling layer (selection, fill handle and references copied into them) and hit-testing,
  the editor and the quick bar know about them; merged cells across the boundary are clipped per pane. **Zoom** 50–200 % (−/value/+
  in the group, ⌘= ⌘− ⌘0, and −/100%/+ in the status bar), per sheet: geometry and fonts are scaled, everything stays in sheet
  px underneath. **Hide / Unhide** rows and columns (also header context menus, ⌃9 / ⌃0; unhide = select across the gap; hidden
  ones leave a marker on the next header). **Row height…** (points; 0 hides) and **AutoFit row height**. Wrap text, editing a cell,
  font size and column resizes grow (or shrink back) rows whose height was not set by hand (`src/core/rowheight.js`; Excel's
  15 pt per 11 pt line). All stored in the worksheet (`views` state frozen + xSplit/ySplit, `zoomScale`, hidden flags, heights).
- **File menu**: **Open Recent** (own list in settings.json `recentFiles`, last 10, Clear Menu; temp and smoke files skipped;
  `src/core/recent.js`), **Print… (⌘P)** and **Export as PDF… (⇧⌘E; Ctrl+Shift+E on Windows)**: a panel (orientation, 100 % / fit to page width, whole sheet /
  selection, gridlines, file name + page n of m) and a print-clean A4 rendering of the used range (`src/core/print.js`: real
  styles, borders, merges, widths/heights, hidden rows/columns omitted; paginated here so rows are never cut and a frozen top row
  repeats on every page), printed or saved via Chromium's `printToPDF`. **Save As** offers CSV UTF-8 (active sheet, BOM, `;` in
  Bosnian / `,` in English, CRLF; one notice per document); the document then stays on the .csv and ⌘S rewrites it.
- **Menu strip rows** (shared `generated/toolbar.js`): option groups are built from shared `.dk-cluster`s (the separator belongs
  to the end of a cluster, so a wrapped row never starts with one; a cluster that ends a row hides its separator). The strip's
  height follows the selected tab: one to three balanced rows, a group never splits; beyond three rows the lowest-priority
  groups (Home: `drop` in `OPTION_GROUPS`) go into a *More / Više* button. The File button and the tab row never move; the
  sheet below follows the strip (a ResizeObserver redraws the grid and re-places the quick bar).
- **Fill handle**: the square at the selection's bottom-right; drag down/up/right/left to fill (one undo step):
  numbers from 2+ cells continue (least-squares step), a single number is copied, dates step by days (or the
  detected day/month step), "Item 1" → "Item 2", day/month names in English and Bosnian (case kept), formulas
  with relative references shifted (`$` kept; off-sheet → `#REF!`), formats copied (`src/core/fill.js`,
  `Book.fill`). Double-click fills down to the end of the neighbouring column's data.
- **Formula entry**: while typing a formula (cell or formula bar), clicking / dragging cells inserts or replaces the
  reference at the caret (`Sheet!A1` on another sheet: switching tabs keeps the edit open; Return goes back);
  arrow keys point right after `=`, an operator, `(` or `,`. References are coloured in the editor and outlined
  on the grid. Function autocomplete after `=`/operators (descriptions for 41 common functions in both
  languages, all HyperFormula functions listed), Tab/Return accepts; an argument hint inside the parentheses
  (`src/core/formula.js`).
- **AutoSum**: column block → totals below (or in its empty last row), row block → to the right, a single empty
  cell → guesses the numbers above/left and opens the editor with `=SUM(range)` for confirmation (⇧⌘T).
- **Status bar** (right of the sheet tabs): Average, Count, Sum of a multi-cell selection, formatted with the
  active cell's number format; click a value to copy it.
- **Auto-fit** fits a column to its widest displayed (formatted) text, measured with the cell's own
  font via canvas `measureText`, plus padding. Merged cells spanning several columns are ignored;
  wrapped cells count at most ~60 characters; widths are clamped; empty columns go back to the
  default width. Rows beyond 5,000 are sampled (a 50,000-row sheet fits in ~30 ms). The width is
  written to the ExcelJS column (px = chars × 7 + 5, the same rule used for rendering) and saved
  with the file. Like manual resizing, it is not undoable.
- **Languages**: English and Bosnian (`src/i18n/en.json`, `src/i18n/bs.json`, flat keys, English
  is the fallback). Choose in Tabele → Settings… (⌘,); the choice is stored in
  `~/Library/Application Support/Tabele/settings.json` (`{ "language": "bs" }`) and applies
  immediately (menus, toolbar, dialogs, window titles). The first-run default is Bosnian when the
  system language is bs/hr/sr, otherwise English. Cell contents and number formats are not localised.

## Commands

```sh
npm install
npm test          # core round-trip tests (plain Node, no Electron)
npm start         # run in development
npm run build     # -> dist/Tabele-darwin-arm64/Tabele.app (arm64, ad-hoc signed)
npm run release   # signed + notarised dist/Tabele-<version>-arm64.dmg (see Release builds below)
npm run store:mac # Mac App Store .pkg (needs the App Store profile); store:mac:sandbox-test runs here (see Mac App Store)
node scripts/build.js --install   # build + install to /Applications/Tabele.app (see below)
npm run smoke     # packaged app: edit/recalc/save, auto-fit, colours, chrome layout, tooltips, language switch,
                  # quick bar, Home group / borders / merge / fill handle / formula point mode / AutoSum / status bar,
                  # primary menu per tab at 1200/830/620 px, File menu, Data/View/File features (sort, filter, find/replace, freeze,
                  # zoom, hide/unhide, wrap growth, PDF export, Save As CSV),
                  # save-all, exit
                  # (it runs dist/Tabele-darwin-arm64; after `npm run release -- --universal` run the same command on
                  # dist/Tabele-darwin-universal/Tabele.app/Contents/MacOS/Tabele --smoke-test sample.xlsx)
                  # TABELE_SMOKE_AUTOFIT_FILE=<file> opens one more workbook; save-all then saves it in place too and
                  # its saved-count check fails, so use it on a copy and not for the release smoke
npm run sample    # regenerate sample.xlsx
npm run icon      # regenerate build/icon.icns
```

The smoke test is `Tabele.app/Contents/MacOS/Tabele --smoke-test <file.xlsx>`; it prints
`SMOKE OK: …` and exits 0. It runs with a temporary userData directory, so your settings are never
touched. Besides the edit/recalculate/save check it runs *Auto-fit all columns* (reports widths
before/after and after save + re-read) and switches the language to Bosnian and back through the
real Settings window, checking aria-labels, the styled tooltip (the status bar's Zoom in) (also switching language while it
is shown), group, File menu and native menu labels. It checks the tab row (File button and tabs only, at 1200 / 830 /
620 / 560 px), the File menu by mouse and keyboard, the strip per tab (rows, no split group, the tab row and the strip's
top never move, the sheet follows; screenshots to TABELE_TOOLBAR_SHOTS), and the quick bar (above a cell, flipped below on row 1,
hidden while editing, Bold from the bar keeps grid focus, Copy moves earlier after repeated use,
Escape, the × button, the setting). It drives the Design group
with real mouse/key events sent to its own webContents (select B5:E6, background + text colour from
the palette, Escape/outside click, main button, menu reset + undo; checks computed cell styles, then
the saved file), and sends `--save-all-and-quit` from a second process to itself (dirty .xlsx with an
uncommitted edit, dirty CSV import next to an existing `.xlsx`, dirty untitled document; checks the
files on disk). Optional extras (dev checks):
`TABELE_SMOKE_INTERACTIVE=1` drives the UI with real key and mouse events (typing, Tab/Enter,
F2, Esc, copy/paste, undo/redo, bold, drag-select, double-click, column resize). This overwrites
the system clipboard. `TABELE_SMOKE_PERF=1` scrolls the last sheet and reports frame times.
`TABELE_SMOKE_SCREENSHOT=/path.png` saves a screenshot; `TABELE_SMOKE_SCREENSHOT_DIR=/dir` saves
main and Settings windows in both languages (plus a 560px-wide Bosnian one, the Design group with the background palette open,
the chrome at 1200/640 px, a tooltip, and the quick bar above a cell and on row 1).
`TABELE_SMOKE_AUTOFIT_FILE=big.xlsx` times auto-fit on that file's last sheet
(`node scripts/make-sample.js big.xlsx --big 50000`).

The Mac App Store screenshots (`docs/appstore/en`, `docs/appstore/bs`, 2560×1600) come from the app itself, with a
made-up workbook (`src/main/store-shots.js`): `TABELE_STORE_SHOTS_DIR=<dir> TABELE_STORE_SHOTS_SIZE=1280x800
TABELE_STORE_SHOTS_OUT=2560x1600 node_modules/electron/dist/Electron.app/Contents/MacOS/Electron . --store-shots`
(runs like the smoke test: throwaway profile, windows shown inactive). The listing texts are in
`docs/APP-STORE-LISTING.md`.

## Updating a running app (`--save-all-and-quit`)

`Tabele.app/Contents/MacOS/Tabele --save-all-and-quit [--result out.json]` forwards to the running
instance (single-instance lock in the userData dir; normal second launches with files open them in
the running instance). Without any dialog it commits an in-progress cell edit, saves every document
with unsaved changes — an `.xlsx` in place; untitled documents as `~/Documents/Untitled
<YYYY-MM-DD HHmmss>.xlsx`; `.csv`/`.tsv`/`.xls`/`.xlsm` as `<name>.xlsx` next to the original; never
overwriting (` 2`, ` 3`… suffixes, `src/core/savetarget.js`) — writes
`{ saved: [{from, to}], open: [...], errors: [] }` and quits. If a save fails it stays open and
reports the error. With nothing running it exits 0 with empty lists.
`node scripts/build.js --install` uses this: it asks the running Tabele to save and quit, waits up to
30 s (aborting the install on an error or timeout), replaces `/Applications/Tabele.app`, relaunches
it with the documents that were open and prints what was saved where. It refuses to touch a running
build that predates the flag. Note: `npm start` shares the userData dir with the installed app, so
it forwards to an installed Tabele that is already running.

## Windows (x64, unsigned test builds)

```sh
npm run build:win       # dist/Tabele-win32-x64/ + portable dist/Tabele-<version>-win-x64.zip (unzip, run Tabele\Tabele.exe)
npm run installer:win   # the same + per-user installer dist/Tabele-<version>-win-x64-setup.exe
npm run icon:win        # regenerate build/icon.ico (plain Node)
```

Both work on macOS (cross-build) and on Windows (`ci-windows.draft.yml`: a GitHub Actions draft for the monorepo, not
enabled). Nothing is signed: Windows SmartScreen warns on first start (More info → Run anyway).

- **Package**: `@electron/packager` (`platform: 'win32'`) downloads the Windows Electron and writes Tabele.exe's icon
  and version resource itself with `resedit` (pure JS, no wine): ProductName Tabele, CompanyName OMNITASK d.o.o.
  Sarajevo, ProductVersion = package.json version, FileVersion `<version>.0`, copyright. `build/icon.ico` (16–256 px) is
  drawn by `scripts/make-icon.js --ico` from the same shapes as the Mac icon, with less margin. LICENSE,
  THIRD-PARTY-NOTICES.txt, SOURCE.txt, LICENSE.electron.txt, LICENSES.chromium.html and `build-number.txt` (shown in
  About) go into `resources\`.
- **Installer** (`scripts/installer-win.js`): electron-builder's NSIS target on the already packaged folder
  (`prepackaged`; it does not touch Tabele.exe). It downloads its own NSIS + 7-Zip into its cache on first use (on Apple
  Silicon its makensis runs under Rosetta 2). One click, per user (`%LOCALAPPDATA%\Programs\Tabele` for a new install; an existing install, also an older lowercase `tabele` one, is upgraded where it is; no admin), Start
  menu + desktop shortcut, uninstaller in Settings → Apps, settings kept on uninstall. `scripts/installer-win.nsh`
  adds `InstallLocation` to the uninstall entry and registers Tabele for .xlsx/.xlsm/.xls/.csv/.tsv as an **Open with** candidate (ProgIDs, OpenWithProgids,
  Applications\Tabele.exe, RegisteredApplications) and never as the default app; the uninstaller removes exactly that.
- **Platform differences** (all `process.platform` checks; macOS behaviour unchanged): no app menu on Windows — Settings…
  (Ctrl+,) and Exit are at the end of File, About in a Help menu, no Window menu, no Mac-only roles, `&` doubled in
  labels (`src/main/menu.js`, a pure function of the platform). Files arrive in `process.argv` (Explorer) or via
  `second-instance` (already running) instead of macOS's `open-file` (`src/main/platform.js`). Closing the last window
  quits. Window titles follow Windows' convention, `book.xlsx - Tabele` and `*book.xlsx - Tabele` with unsaved changes (macOS: `book.xlsx — Edited`; `windowTitle` in `src/main/platform.js`). Tooltips show `Ctrl+Shift+S` instead of `⇧⌘S` (`src/core/shortcuts.js`); Windows uses Ctrl+Y for Redo
  (Ctrl+Shift+Z still works), Ctrl+H for Replace (Ctrl+Alt+F is AltGr+F, "[" on Bosnian keyboards) and has no
  shortcut for Actual size (Ctrl+0 hides the column, as in Excel). Copy puts CRLF between rows. Settings live in
  `%APPDATA%\Tabele\settings.json`; untitled documents saved by save-all go to Documents.

## Release builds (`npm run release`)

`node scripts/build.js --release` uses the shared `../dokumenti-ui/scripts/release.js`; the full procedure, one-time
notary setup (keychain profile `dokumenti-notary`, Apple ID or App Store Connect API key) and the pre-flight checklist
are in **`../dokumenti-ui/docs/RELEASING.md`**. In short: preflight (certificate + notary credentials; stops before
building), notices, package (Info.plist from package.json: bundle id, version, build number `YYYYMMDDHHmm`,
copyright, `LSMinimumSystemVersion` from Electron), sign inside-out with the hardened runtime, notarise and staple the
**app**, build `dist/Tabele-<version>-arm64.dmg` from the stapled app, sign, notarise and staple the DMG, Gatekeeper
checks, path + size + sha256. `-- --skip-notarize` signs only; `-- --dry-run` prints the commands; `-- --universal`
builds an arm64 + x86_64 app (`dist/Tabele-<version>-universal.dmg`). It never installs.

## Mac App Store (`npm run store:mac`)

`node scripts/build.js --mas` builds Electron's Mac App Store variant through the shared
`../dokumenti-ui/scripts/store-mac.js` (the procedure, inputs and checklist: `../dokumenti-ui/docs/RELEASING.md`
"Mac App Store"): universal `dist/Tabele-mas-universal/Tabele.app`, sandboxed, signed with Apple Distribution and the
App Store provisioning profile, and `dist/Tabele-<version>-mas.pkg` for App Store Connect. Bundle id
`app.omnitask.Tabele` (package.json `bundleId`), team 22FX9VSZ3M. `-- --dry-run` checks every input first.
`npm run store:mac:sandbox-test` builds `dist/Tabele-mas-arm64/Tabele.app` signed with Apple Development, which runs here.

Entitlements: `build/entitlements.mas.plist` (app-sandbox, files.user-selected.read-write, files.bookmarks.app-scope,
network.client, print; the build adds the application group and the identifier keys) and
`build/entitlements.mas.inherit.plist` (helpers). In the app, a Mac App Store copy (`process.mas`, `MAS` in
`src/main/main.js`; file-access rules in the shared `../dokumenti-ui/mas/mas-files.js`):

- **Save writes in place** (`Book.save(file, { inPlace: true })`): the sandbox grants the picked or opened file, not its
  folder, so the usual hidden temporary file next to it cannot be created. The whole file is built in memory first, then
  written over the target in one call (same file, so its bookmark, Finder tags and permissions stay). A failure while
  building leaves the file untouched; only a failure during that last write (disk full, disk removed) can leave it
  incomplete, and the document then stays unsaved in its window.
- **Bookmarks**: the Open and Save dialogs ask for security-scoped bookmarks. A document opened or saved through them
  holds its file's access until its window closes, so a later Save can write it, also after reopening it from Open
  Recent after a restart. Open Recent lists only files with a bookmark (settings.json `bookmarks`, never sent to a page) and
  checks a file inside its bookmark's access. Files opened from the Finder or the Dock icon work (granted until quit)
  but get no bookmark, so they go on the system's recent list (Dock menu) only. Tabele's window has no drop target.
- **No single-instance lock, no `--save-all-and-quit`** (the updater's and installer's path), and the shared updater is
  off (`update-core.js isStoreCopy`); About shows "Installed from the Mac App Store".
- **Untitled documents are never saved without a dialog**: save-all saves only `.xlsx` files in place and reports the
  others (`savetarget.js` `mas`); nothing in a store copy calls save-all today. Closing or quitting asks per unsaved
  document as everywhere, with the Save dialog, which starts in the folder it last used (the container's Documents
  folder, where `app.getPath('documents')` points, is hidden from the user). Export as PDF does the same.
- Settings, print files and the smoke run's files are inside the container (`~/Library/Containers/app.omnitask.Tabele/`),
  apart from the direct-download copy's.

Sandbox smoke run (the file must come through LaunchServices, as from the Finder; a command-line path is not granted):
`open -n -g -W --stdout out.log -a dist/Tabele-mas-arm64/Tabele.app <dir>/tabele-smoke-mas.xlsx --args --smoke-test`
with a copy of `sample.xlsx` (it is edited and saved). It checks: sandboxed, the file's folder is not writable, Save in
place (edit read back, same file), Export as PDF, updater off, About's install source, access released with the
window, and prints `SMOKE OK: Mac App Store copy: …`. The full smoke run is not possible there (local stub servers need
incoming connections; save-all needs a second instance).

## Licence, About, public release

- **Tabele is GPL-3.0-only (because it bundles HyperFormula, GPLv3)** (`LICENSE`, official text from gnu.org). package.json: `license`, `author` and `copyright`
  (OMNITASK d.o.o. Sarajevo), `bundleId` (the one place for the bundle identifier; **must be final before the first
  public release**) and `repository.url`.
- **TODO before a public release: fill in package.json `repository.url`** with the public source of the released
  version. While it is empty, the About window and `SOURCE.txt` say "Source code: available on request from OMNITASK
  d.o.o. Sarajevo" (a written offer, valid for three years).
- `scripts/notices.js` (run by every build) writes `THIRD-PARTY-NOTICES.txt` from the production dependency tree (what ends up in app.asar), with each licence text,
  plus Electron/Chromium and Lucide; a licence outside the allow-list or without a text fails the build (reviewed
  decisions: `scripts/licence-review.json`). Build output copies `LICENSE`, `THIRD-PARTY-NOTICES.txt`, `SOURCE.txt`,
  `LICENSE.electron.txt` and `LICENSES.chromium.html` into `Tabele.app/Contents/Resources`.
- **About** (app menu → About Tabele, the shared Dokumenti About window): version + build, copyright, licence line,
  source line, Licence / Third-party notices views. Checked by the smoke test.
- Licence notes: `buffers@0.1.1` (via exceljs → unzipper) declares no licence at all; it is listed as MIT by assumption
  (see licence-review.json). HyperFormula is used under GPLv3 (`licenseKey: 'gpl-v3'`).

## Layout

```
src/core/      book.js (workbook model), style.js (style → CSS), importers.js (xls/csv), numfmt.js (number
               formats), fill.js (fill series), formula.js (formula tokens / point mode / autocomplete),
               autosum.js (AutoSum + status bar), sort.js (sort order, current region, header detection, formulas
               in sorted rows), rowheight.js (row height maths, shared with the renderer), csv.js, recent.js,
               print.js (print/PDF HTML + pagination), pdfcheck.js (page count / text of a PDF, for the checks),
               autofit.js (fit-width maths) and palette.js (colours), both shared with the renderer,
               savetarget.js (where save-all saves), quickbar.js (quick bar candidates + ranking),
               xlsxread.js (reads .xlsx/.xlsm through ExcelJS after repairing packages it cannot take, and
               leaves out a feature it still throws on), openreport.js (failed open/save -> opt-in error report)
build/         icons, entitlements.mac.plist (Developer ID release), entitlements.mas*.plist (Mac App Store)
src/i18n/      en.json, bs.json (strings), t.js (t() helper, main + renderer), index.js (main side)
src/main/      main.js (windows, menus, file IO, IPC), settings.js (settings.json), preload.js
src/renderer/  index.html, style.css, app.js (virtualised grid), settings.html/.js (Settings window),
               generated/ (tokens.css, components.css copied from ../dokumenti-ui)
scripts/       build.js, sync-ui.js, notices.js + licence-review.json, make-icon.js, make-sample.js
test/run.js    npm test
```

## Known limitations

- Undo covers cell edits, clears, pastes, fills, AutoSum, every formatting command, merges, borders, sort, filter changes,
  replace, hide/unhide and the row height dialog / AutoFit row height. Freeze panes and zoom (view settings), automatic row growth
  after wrap/edit, and Save As CSV are not undoable. Inserting/deleting rows or columns and
  deleting a sheet cannot be undone and clear the undo history; adding/renaming sheets, column
  resizes and auto-fit are not undoable either.
- Row/column insert/delete moves cells, styles, merges, row heights, column widths and defined
  names, and rewrites formula references (via HyperFormula). Conditional formatting, data
  validation, charts and images are not shifted.
- Hidden-sheet state, images, conditional formatting and data validation are kept in the file (as far as ExcelJS preserves
  them) but not displayed. Split (not frozen) panes are shown unsplit. Filter criteria are not written (ExcelJS limitation).
- ExcelJS does not round-trip charts, pivot tables, slicers or macros: they are lost on save.
- Rows read from a file with a stored height count as set by hand (ExcelJS does not read `customHeight`), so they do not grow
  automatically; AutoFit row height fits them.
- Number-format shortcuts (⌃⇧$ etc.) are not bound; use the Format menu or the Home group.
- Cut + paste moves the values but does not rewrite other formulas that point at the moved cells.
- Text overflows into empty cells on the right only for left-aligned text.
- Native items that macOS itself provides (Services submenu contents, "Start Dictation" / "Emoji &
  Symbols" in Edit, buttons inside the system Open/Save panels) follow the macOS language, not the
  in-app language.
