# dokumenti-ui

Shared look for the Dokumenti apps (Tabele, Slova, Skripta, Prezentacije).

- `tokens.json` — the source of truth for colours (light and dark), type, spacing, radii, shadows and sizes.
- `tokens.css` — generated from it (`python3 build-tokens.py`). Light values on `:root`; dark values apply only under `[data-theme="dark"]`, which no app sets yet.
- `components.css` — the shared components (`dk-` classes): window, panels, primary menu (tab row, File button, menu strip, More), file menu, icon button, label button (`.dk-labelbtn`: icon + text, same states as the icon button), tooltip, group tabs, option button, quick bar, button, field.
- `toolbar.js` — the primary menu's strip layout (global `DokumentiToolbar`); `filemenu.js` — the File button's dropdown (global `DokumentiFileMenu`); see below. Tests: `node toolbar.test.js`.

Each app sets `data-app` on its root element to pick its accent: none for Tabele (emerald), `tekst` (indigo, Slova; the key keeps the app's former name), `prezentacije` (plum), `skripta` (terracotta). Apps copy these files in at build time; do not edit the copies.

The browsable style guide with previews and usage rules is the "Dokumenti" design system artifact.

## Toolbar: file menu and primary menu (`filemenu.js`, `toolbar.js`, `components.css`)

Two parts. The **file menu** is the dropdown of the filled File / Datoteka button that starts the tab row. The
**primary menu** is the tab row (tabs, Help last) plus the **menu strip** (options card) the tabs are attached to; the
strip shows the selected tab's controls. There is no separate file panel any more: file actions are in the file menu,
editing actions (undo, redo, bold, …) in the strip (the first tab's, undo / redo first).

Markup:

```html
<div class="dk-toolbar">                                   <!-- column: tab row, then strip -->
  <div class="dk-tabrow">
    <button class="dk-filebtn" type="button"><span data-dk-icon="file"></span><span>File</span><span class="dk-filebtn__chev" data-dk-icon="chevron-down"></span></button>
    <div class="dk-tabs" role="tablist"><button class="dk-tab" role="tab" aria-selected="true">Home</button>…</div>
  </div>
  <div class="dk-panel dk-toolbar__options" role="toolbar">     <!-- the strip: one .dk-cluster per group -->
    <span class="dk-cluster" data-dk-drop="2">…</span> …
  </div>
</div>
```

The tab row holds only the File button and the tabs, and never changes with the selected tab; the tabs scroll sideways
(no scrollbar) when the row is too narrow and never cover the File button. File actions live only in the file menu
(and their keyboard shortcuts); there are no quick-access icons. Keep the selected tab scrolled into view after a
switch (the app does it; see Tabele `renderGroups`).

**File menu** — `const fm = DokumentiFileMenu.attach(fileButton, { items, t, onSelect, icon?, shortcutLabel?, returnFocus?, ariaLabel? })`

- `items`: array or function returning `{ id (or cmd), icon, labelKey (or label), shortcut?, disabled? (boolean or
  function), separatorBefore? }` in order: New, Open…, Save, Save as… | Print…, Export… | Settings…. Every action the app's
  old file panel had must be here or in the strip. `shortcut` in macOS glyphs; `shortcutLabel(s)` converts for display
  (Windows `Ctrl+…`). `t(labelKey)` translates; `onSelect(id, item)` runs after the menu closed and focus is back.
- Sets `aria-haspopup="menu"`, `aria-expanded`, `aria-controls` on the button; builds `.dk-menu[role=menu]` with
  `.dk-menu__item[role=menuitem]` (icon, label, `<kbd>`), `.dk-menu__sep` between groups, appended to `<body>`
  (position fixed, kept inside the window, scrolls when the window is short), rebuilt on every open (so labels and
  `disabled` are current). Disabled items: `aria-disabled="true"`, dimmed, skipped by the arrows, not activatable.
- Keys: Enter / Space / ArrowDown on the button open it with the first item focused (ArrowUp: last); a click opens it
  with the menu focused (arrows then start at the first / last item). ArrowUp / ArrowDown (wrapping), Home / End,
  Enter / Space activate, Escape or Tab close and focus the File button; a click outside, a window blur or resize close
  it. The button's mousedown is prevented, so a mouse user's focus (a grid, an editor) is restored after a choice.
- `fm.open({ focus })`, `fm.close()`, `fm.isOpen`, `fm.element`, `fm.refresh()` (after a language change, when open),
  `fm.destroy()`. Pure helpers (unit-tested): `normalize(items, t)`, `nextIndex(items, from, dir)`, `place(...)`.

**Menu strip** — `const layout = DokumentiToolbar.attach(stripEl, { maxRows = 3, moreLabel, icon?, keepOpen? })`

- The strip's height may differ per tab: one, two or three rows. Groups (`.dk-cluster`, or any child element) never
  split across rows. Rows are balanced: the strip is filled at the narrowest width that still needs the same number of
  rows (toolbar.js narrows the content box with an inline `padding-right`), so no row holds a lone stray group that
  could move down. A tab that would need a fourth row at this width puts its lowest-priority groups (`data-dk-drop="n"`,
  higher leaves first; none = 0; ties: the later group) into a labelled **More** button at the end of the last row
  (`moreLabel`: string or function, e.g. `() => t('toolbar.more')` = More / Više). The groups are moved into its popover
  (`.dk-more__pop`, inside the strip, so delegated listeners still work; a comment marks their place) and back on the
  next evaluation. `keepOpen`: selector of the app's popovers that may open from a control inside More without closing
  it (default `[role=menu], [role=listbox], [role=dialog]`).
- Stable: the decision uses only the strip's width and the groups' widths (never its own output), so one tab at one
  width always gets one layout and applying it cannot flip it back. The File button, the tab row and the strip's top do
  not move on a tab switch; the strip's bottom (and everything below it) does. Apps must re-lay out what is below on a
  size change (Tabele: a ResizeObserver on the grid's scroller redraws the cells and re-places its quick bar).
- Writes: inline `padding-right` on the strip (only while it wraps), `data-rows="n"`, `data-more` while groups are in
  More, `.dk-eol` on each group that ends a visual row (its separator turns transparent, keeps its width), the More
  element. Re-evaluated on resize, size and content changes (ResizeObserver / MutationObserver) and font loading, in the
  next frame; call `layout.refresh()` right after rendering another tab or relabelling. `layout.rows`, `layout.hidden`,
  `layout.moreOpen`, `layout.closeMore()` (call it before re-rendering the strip), `layout.destroy()`.
- `DokumentiToolbar.plan({ items: [{ w, sep, drop }], gap, available, maxRows, moreWidth })` is the decision as a pure
  function (`rows`, `hidden`, `width`); `greedy(items, width, gap)` is a plain flex wrap. Tests: `node toolbar.test.js`.
- Apps must not set `padding-right`, `flex-wrap` or `align-content` on the strip with `#id` rules that outrank the
  inline style / shared rules, and an app's `#strip button` / `#strip svg` rules also hit `.dk-more__btn`: restyle it
  (Tabele `style.css` shows how).

## Release builds (`scripts/release.js`), notices (`scripts/notices.js`)

Full guide, one-time credential setup and the pre-flight checklist: **`docs/RELEASING.md`**.

`scripts/release.js` is the shared signed + notarised release path, called by each app's `scripts/build.js --release`
(`npm run release`). Node built-ins and Apple's CLI tools only. In order: preflight (exactly one `Developer ID
Application: … (22FX9VSZ3M)` identity; working notary credentials: the keychain profile `dokumenti-notary`, stored
with an Apple ID or an App Store Connect API key, or `DOKUMENTI_NOTARY_KEY`/`_KEY_ID`/`_ISSUER`), package without the
ad-hoc signature, sign inside-out with the hardened runtime, verify (signature, runtime flag, `lipo -archs`), zip the
app → notarise → staple the app, `dist/<App>-<version>-<arm64|universal>.zip` of the stapled app for the in-app updater
(`ditto -c -k --sequesterRsrc --keepParent`), build `dist/<App>-<version>-<arm64|universal>.dmg` from the stapled app, sign,
notarise and staple the DMG, Gatekeeper checks, print paths + sizes + sha256 of the DMG and the ZIP + submission IDs.
Publishing (tag `<app>-v<semver>`, upload `.dmg` + `.zip`, Windows `.exe` + its `sha256(...)=` line): RELEASING.md.

- `--skip-notarize` signs and builds the DMG only; `--dry-run` packages nothing and prints every command against the
  bundle already in `dist/`; `--universal` builds an arm64 + x86_64 app (@electron/packager `arch: 'universal'`).
- `release.bundleMetadata(pkg, root)` gives the packager its Info.plist values from package.json (`bundleId`,
  `version`, `copyright`), a strictly increasing `CFBundleVersion` and Electron's `LSMinimumSystemVersion`.
- Env: `DOKUMENTI_TEAM_ID`, `DOKUMENTI_NOTARY_PROFILE`, `DOKUMENTI_SIGN_IDENTITY` (SHA-1, when several identities match).
- Self-test (step order, credentials, universal, build numbers): `node scripts/release.js --self-test [App.app …]`.

`scripts/notices.js` builds THIRD-PARTY-NOTICES.txt and SOURCE.txt from the packages an app ships (each app's
`scripts/notices.js` says which), fails on a licence outside the allow-list or without a licence text, and copies
LICENSE, the notices, SOURCE.txt and Electron's `LICENSE` / `LICENSES.chromium.html` into `Contents/Resources` (a Windows
packager folder: `resources\`; `generate({ platform: 'win32' })` words the header for it).
Self-test: `node scripts/notices.js --self-test`.

## About window (`about/`)

`about.html` + `about.js` (renderer, copied to `src/renderer/generated/`) and `about-main.js` + `about-preload.js`
(main process, copied to `src/main/generated/`) by each app's `scripts/sync-ui.js`. App menu → About <App>: name,
version (build), copyright, licence line, "Source code: <package.json repository.url>" or the written offer while it is
empty, and buttons that open the bundled LICENSE and THIRD-PARTY-NOTICES.txt in a scrollable window. Strings are the
app's `about.*` i18n keys (listed at the top of `about-main.js`); `about.smokeCheck()` is used by the apps' smoke tests.

## Icons (`icons/`)

One icon set for every Dokumenti app: 24×24 grid, outline only, round caps and joins, `stroke="currentColor"`; stroke width 1.7 at the suite's 19px (`--size-icon`), set by CSS, never in the SVG. Based on [Lucide](https://lucide.dev) (ISC licence, `icons/LICENSE-lucide.txt`; keep it with any copy of the pack); icons Lucide has no fitting glyph for are drawn in the same style and marked `"source": "custom"`.

- `icons/icons.json` — the source of truth: `{ "<name>": { "body": "<path …/>…", "source": "lucide:<name>" | "custom", "tags": [ … ], "note"?: "…" } }`, sorted by name. Bodies are bare elements (`path`, `circle`, `ellipse`, `rect`, `line`, `polyline`, `polygon`) with geometry only; the one exception is `fill="currentColor"` on a dot of at most 5×5.
- `icons/icons.js`, `icons/sprite.svg` — generated by `node scripts/build-icons.js`, which also validates the JSON (markup parses, allowed elements/attributes only, no ids or stroke attributes, no duplicate names, sorted, everything inside 0–24). `--check` only verifies that the generated files are current. Tests: `node icons/test.js`.
- `icons/preview.html` — every icon at 19px and 30px on the panel and window surfaces (open it from disk; `?q=custom` filters).
- `icons/MIGRATION.md` — how Tabele and Slova (formerly Tekst; including SuperDoc's toolbar) move onto the pack.

**Consuming.** Each app's `scripts/sync-ui.js` copies `icons/icons.js` (and `sprite.svg` if wanted) next to `tokens.css` and `components.css`; the renderer loads it with `<script src="generated/icons.js">` (global `DokumentiIcons`; `require()` works in Node). Then either

- markup: `<span data-dk-icon="bold"></span>` (optional `data-dk-icon-label`, `-size`, `-class`), and `DokumentiIcons.hydrate(root)` after rendering. It is idempotent: call it again after any DOM update; it only touches elements whose attributes changed, and keeps an element's other content (the icon becomes its first child); or
- script: `DokumentiIcons.svg('bold', {label, size, className, swatch, standalone})` → `<svg class="dk-icon" viewBox="0 0 24 24" aria-hidden="true">…`. With `label` it is `role="img"` + `aria-label` instead (for icons that carry meaning on their own; icon buttons usually put the name on the button). `swatch: css` adds the colour bar for `text-color`, `highlight`, `fill-color` (their glyphs stay above y=17 for it). `standalone: true` inlines the stroke style for hosts whose CSS would otherwise fill the outlines (SuperDoc's toolbar). `has(name)`, `names()`, `info(name)` → `{source, tags}`.
- sprite: `<svg class="dk-icon"><use href="sprite.svg#dk-bold"/></svg>`.

Unknown names throw in Node; in the browser they render a dashed placeholder box and warn once in the console. CSS: `.dk-icon` (19px, stroke style), `.dk-icon--sm` (16px); inside `.dk-iconbtn`, `.dk-labelbtn` and `.dk-option` the component rules size and colour the icon.

**Rules.**

- Apps never embed their own icon paths (no inline `<path d>` in HTML, templates, CSS or JS). Everything comes from the pack by name; a missing icon is added here first.
- Names are the API: kebab-case, describing the action or object (`insert-row`, `align-left`), not the drawing (`plus-box`). Never rename or remove one; add a new name instead. Variants put the qualifier last (`insert-row-below`, `more-vertical`).

**Adding an icon.** Look for a Lucide icon first (`npm install lucide-static` in a scratch directory, not here; browse lucide.dev). Copy the inner elements of `icons/<name>.svg` into `icons.json` without the `<svg>` wrapper or any stroke/fill attributes, with `"source": "lucide:<lucide name>"` and a few tags. If nothing fits, draw it on the 24 grid in the same style: content within about 2–22, Lucide's corner radii (2 on frames, 1 on small bars), round ends, dots as zero-length segments (`M12 12h.01`), and `"source": "custom"`. Keep the names sorted, run `node scripts/build-icons.js` and `node icons/test.js`, then look at it in `icons/preview.html` next to its neighbours at 19px.

## Report a problem, opt-in diagnostics (`support/`)

Help ▸ "Report a problem or request a feature…" (also a button in the About window) opens a small shared window that
posts to dokumenti-server's `POST /api/feedback` from the main process (15 s timeout; on 429 "try again later"; on a
network error / 5xx "Open in browser instead" opens a pre-filled GitHub "new issue" URL; the text is never lost). Opt-in
diagnostics (default off; a one-time prompt a few seconds after launch, never in test mode) queue `start`, `error`,
`usage` and `file` events in `<userData>/diagnostics-queue.json` (max 200 events / 256 KB) and send them per
`dokumenti/server/API.md`; while off the module is inert. Server: `https://dokumenti.omnitask.ba`, or `DOKUMENTI_SERVER`
(a local stub in tests; test runs never touch the network without it).

- Main process (→ `src/main/generated/`): `support-main.js` (entry point; usage at its top), `support-preload.js`,
  `support-server.js`, `feedback-core.js`, `diagnostics-core.js`, `report-core.js`, `file-fingerprint.js`,
  `support-strings.json` (en + bs, shared),
  `stub-server.js` and `support-smoke.js` (used by the apps' smoke runs).
- Renderer (→ `src/renderer/generated/`): `support.html` + `support.js` (the two windows), `support-settings.js`
  (global `DokumentiSupport`: the Settings "Diagnostics" section, renderer error forwarding, usage counters).
- File events: `support.fileEvent({ action: 'open', format: file, ok: true, size })`, where `format` is the extension
  with or without its dot (`'xlsx'`, `'.xlsx'`, e.g. `path.extname(file)`) or the file's path; only the lower-case
  extension is kept (`formatOf`), anything else becomes `'none'`.
- Settings: the app keeps `diagnostics: { asked, enabled, installId }` in its settings.json (sanitise it with
  `diagnostics-core.js` `sanitizeState`).
- Offer to send a report (`report-core.js`, the "offer" block in `support-main.js`, the `offer` view): after a real
  failure (uncaught error or rejection, a crashed page or helper process, a failed open/save/print/export that is not
  a file-system error, an error caught while a document loads; never for an answer the app gives on purpose or a
  fault in the user's file: errors marked `unsupported`, `docxOnly`, `expected` or `diagExpected`, such as XML Prikaz's
  file that is not well-formed, which still gets the slim diagnostics event) a small window at the window's bottom-right corner
  (shown without taking the focus) asks "Send a report to help fix it?". Diagnostics on or off; at most one offer per
  kind of error and two per session; never in test runs (smoke: `allowOffersInTest`); never over another dialog or
  while typing. A crash is kept in `<userData>/report-offer.json` for the next launch (7 days). An app's own message
  box carries it as a "Send a report…" button instead: `await support.failureBox(win, options)` in place of
  `dialog.showMessageBox(win, options)`, and `box: true` on the failure's `fileEvent`/`fileFailure`. Only on Send:
  `POST /api/report` (≤ 128 KB): the error with ~150 breadcrumbs, recent console errors, `opts.reportContext(wc, page)`
  and the page's `DokumentiSupport.setReportContext(fn)` (`pmTree`, `pmSequence`), a failed file's skeleton
  (`fileSkeleton`: part list, rels, element-name trees from the published vocabularies only), GPU/display facts,
  `opts.reportSettings()`; no install ID while diagnostics are off. "Don't ask again" is `diagnostics.noOffer` (also a
  switch in Settings). Leak fixtures for tests: `support/report-fixtures.js` (not synced).
- Self-test (plain Node, includes a run against the local stub): `node support/test.js`.

## In-app updater (`update/`)

"Check for Updates…" (macOS: app menu under About; Windows: Help menu), automatic checks 20 s after launch and every
6 hours (Settings switch "Check for updates automatically", default on; never in test/smoke mode), and a small shared
window: "Version X is available" (current → new, release notes as plain text, scrollable), "Install and Restart" (only
when the app can update itself), "Download…" (the release's installer in the browser; only
`https://github.com/omnitaskba/dokumenti/releases/…`), "Later", "Skip This Version" (stored; a manual check still shows
it). An automatic prompt appears at most once per version per day; network errors, 5xx, 429 and malformed answers of an
automatic check are silent. Server: `GET /api/updates/<app>?version&platform&arch` (`dokumenti/server/API.md` §4, §5);
only those four values are sent, plus two anonymous count flags: `first=1` until one check has been answered (a new
install) and `daily=1` on the first answered check of each UTC day (an active install). `update-core.js` `countFlags` /
`countedAfter` decide them from the settings state `counted: { first, day }`; a failed check changes nothing, so the
flag goes again next time. The Squirrel feed never carries them. No identifier is sent or stored; the server keeps only
daily totals per app, version, platform and arch.

- macOS (`auto.kind: 'squirrel-mac'`): Electron's built-in `autoUpdater` (Squirrel.Mac) with the server's feed; only in
  a packaged app signed with the team's Developer ID (`codesign -dv` → `Authority=Developer ID Application: … (22FX9VSZ3M)`),
  otherwise "Download…" only. When the update is downloaded, every document is saved like `--save-all-and-quit`; if a
  save fails nothing restarts (Squirrel installs the update at the next quit), else `quitAndInstall()`. Any
  `autoUpdater` error shows a message with "Download…".
- Edits during the install (both platforms; `update-core.js` `saveForRestart`): after `saveAll` the module asks the
  app's optional `isDirty()` right before `prepareQuit`; dirty again → `saveAll` once more; still dirty (or a save
  fails) → no restart, the window shows "The update will be installed later" ("A document was changed while it was being
  saved."). An `isDirty` that throws counts as dirty. Without `isDirty` it behaves as before (one save).
- Window placement (`update-core.js` `placeWindow({ size, anchorBounds, workArea })`, pure; `positionWindow` /
  `bringToAnchor` / `resizeKeepingCentre` do the Electron side with `screen` injected): the update window opens centred
  over the app window it belongs to (menu item: the focused window; Settings "Check Now": the Settings window; automatic
  prompt: `afterLaunch(getWindow)`'s window, else the focused one), on that window's display, inside its work area; no
  app window → the display under the cursor. An open window is brought to the anchor's display, not opened twice. Not
  modal; an automatic prompt still never takes the focus. When the window grows (fit) it keeps its centre. The support
  module's report window and first-run prompt use the same helper (`support-main.js` loads `update-core.js` from its
  folder; without it they open where Electron puts them).
- Windows (`auto.kind: 'installer'`, needs `sha256` and `size`): `win-installer.js` downloads the `.exe` to a temp
  folder (every redirect checked, https only), checks size and sha256 (refuses and deletes on a mismatch), saves every
  document, quits and starts the installer detached. Unit-tested with injected fetch/fs/spawn; not yet run on Windows.
- Main process (→ `src/main/generated/`): `update-main.js` (entry point; usage at its top), `update-preload.js`,
  `update-core.js` (pure: parsing, allow-lists, schedule, prompt policy, state machine), `win-installer.js`,
  `update-strings.json` (en + bs), `update-stub-server.js` and `update-smoke.js` (smoke runs). Needs the support
  module's `support-server.js` in the same folder (base URL, request, release URL allow-list).
- Renderer (→ `src/renderer/generated/`): `update.html` + `update.js` (the window), `update-settings.js` (global
  `DokumentiUpdate.mountUpdates(el, invoke)`: the Settings "Updates" block with the version, the switch, "Check Now").
- Settings: the app keeps `updates: { auto, skipped, prompted }` in its settings.json (sanitise with `update-core.js`
  `sanitizeState`).
- Self-test (plain Node, includes a run against the local stub): `node update/test.js`.

### Adding it to an app

1. `scripts/sync-ui.js`: renderer files `update/update.html`, `update/update.js`, `update/update-settings.js`; main
   files `update/update-main.js`, `update/update-preload.js`, `update/update-core.js`, `update/win-installer.js`,
   `update/update-strings.json`, `update/update-stub-server.js`, `update/update-smoke.js` (and keep
   `support/support-server.js`).
2. Settings: `updates: sanitizeState(stored.updates)` from `./generated/update-core`.
3. Main process, next to the support module:
   ```js
   const updater = require('./generated/update-main')({
     app: '<app>', pkg: require('../../package.json'), dataApp: '<accent>', testMode: TEST_MODE, lang: () => <'en'|'bs'>,
     settings: { get: () => <settings>.updates, set: u => <store { updates: u }> },
     saveAll: () => <the --save-all-and-quit saving, WITHOUT quitting; resolves { errors: [] }>,
     isDirty: () => <any document with unsaved changes NOW, including edits the renderer has not reported yet; boolean or Promise>,
     prepareQuit: () => { quitting = true; for (const d of docs.values()) d.forceClose = true; },
   });
   ```
   `isDirty` is optional (without it: one save, as before) but every app should pass it; use the same dirty test as
   `saveAll` (Tabele: commit the open cell editor, then `book.dirty`; Slova: `doc.dirty` or the editor's
   `window.__tekst.isDirty()`).
   Menu: `updater.menuItem()` after About (macOS app menu) / after About in Help (Windows); keep its `click` as given
   (it uses Electron's focused-window argument). After a language change: `updater.refresh()`. After the first window
   (not in test mode): `updater.afterLaunch(docWindow)` with the same getter as `support.afterLaunch` (the focused or
   first document window; `updater.afterLaunch()` still works and falls back to the focused/any window).
4. Settings UI: `<div id="settings-updates"></div>` above the Diagnostics section, `<script src="generated/update-settings.js">`,
   and `DokumentiUpdate.mountUpdates(el, invoke)` once (`.refresh()` after a language change).
5. Smoke: `const upd = await require('./generated/update-smoke')(updater, { setLanguage, shot })`, then the app's own
   Settings check (it may use `upd.stub`), then `await upd.restore()`.

The report form opens from the renderer with `invoke('support:open-feedback', type?)` (handled by `support-main.js`;
main process: `support.openFeedback(win, { type })`). `type` is `'problem'` or `'request'` (`feedback-core.js` `TYPES`)
and preselects that kind, also in an already open form; without it the form keeps its own. A Help tab in the options
card holds "Report a problem" (icon `report`, type `problem`) and "Request a feature" (icon `idea`, type `request`) as
`.dk-labelbtn` buttons (icon + visible text), then "Check for updates…" (icon `update`) and "About" (icon `info`); count them as usage `app.report` /
`app.request-feature`.
