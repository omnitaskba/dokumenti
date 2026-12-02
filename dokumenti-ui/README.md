# dokumenti-ui

Shared look for the Dokumenti apps (Tabele, Tekst, Prezentacije).

- `tokens.json` — the source of truth for colours (light and dark), type, spacing, radii, shadows and sizes.
- `tokens.css` — generated from it (`python3 build-tokens.py`). Light values on `:root`; dark values apply only under `[data-theme="dark"]`, which no app sets yet.
- `components.css` — the shared components (`dk-` classes): window, panels, toolbar, icon button, tooltip, group tabs, option button, quick bar, button, field.
- `toolbar.js` — the two-line toolbar layout (global `DokumentiToolbar`); see below.

Each app sets `data-app` on its root element to pick its accent: none for Tabele (emerald), `tekst` (indigo), `prezentacije` (plum), `skripta` (terracotta). Apps copy these files in at build time; do not edit the copies.

The browsable style guide with previews and usage rules is the "Dokumenti" design system artifact.

## Toolbar layout (`toolbar.js`, end of `components.css`)

Markup: `.dk-toolbar` > `.dk-toolbar__primary` (clusters) + `.dk-toolbar__groups` (tabs, then the card with the options row `.dk-toolbar__options`; several may exist, hidden ones are skipped). Controls sit in `.dk-cluster` runs; the separator is the cluster's `::after`, so a wrapped row never starts with one.

`const layout = DokumentiToolbar.attach(toolbarEl, {primary, groups, options, otherGroups})` (each optional: element, selector or function; defaults are the classes above; `otherGroups(measure)` calls `measure(el)` for each group that is not shown, with `el` laid out with that group's content — needed only by an app that renders just the shown group, otherwise the toolbar's other options elements are measured). Call `layout.refresh()` after a group switch or relabelling; everything else (resize, fonts, a group re-rendered or a third-party toolbar rebuilt) is picked up by ResizeObserver / MutationObserver in the next frame. A hidden or not-yet-built toolbar is skipped. It owns:

- The layout is decided from ALL groups at once, so switching the tab never moves or resizes the panels, the tabs, the card or the content below (`DokumentiToolbar.decide()` is the rule as a pure function).
- `data-multirow` on `.dk-toolbar`: set while any group's options need more than one row beside a ONE-line primary panel and the groups sit beside it (they wrap below when narrower than their flex-basis, 560px). Width-only inputs, so it cannot flip itself back.
- two-line mode: line 1 = first cluster, line 2 = the rest; the panel's width = its widest line, its height = the options card (inline styles), so tops and bottoms match.
- the options' `min-height` (inline): the tallest group at the current width, at least the panel's two-line height in two-line mode; rows sit at the top of the card, level with the panel's first line.
- `data-stacked` on `.dk-toolbar` while the groups are wrapped below the primary panel (no shared rule uses it; an app may restyle the stacked layout with it, e.g. Tekst puts its tabs beside the panel).
- `.dk-eol` on every cluster (primary panel and visible options) that ends a visual row: its separator becomes transparent but keeps its width.

Apps must not override `flex-wrap`, `row-gap`, `padding-top/bottom`, `order` or `::after` of the primary panel, or `align-content` of the options, with `#id` rules (they outrank the shared ones); use `column-gap` and `padding-left/right` instead.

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
- `icons/MIGRATION.md` — how Tabele and Tekst (including SuperDoc's toolbar) move onto the pack.

**Consuming.** Each app's `scripts/sync-ui.js` copies `icons/icons.js` (and `sprite.svg` if wanted) next to `tokens.css` and `components.css`; the renderer loads it with `<script src="generated/icons.js">` (global `DokumentiIcons`; `require()` works in Node). Then either

- markup: `<span data-dk-icon="bold"></span>` (optional `data-dk-icon-label`, `-size`, `-class`), and `DokumentiIcons.hydrate(root)` after rendering. It is idempotent: call it again after any DOM update; it only touches elements whose attributes changed, and keeps an element's other content (the icon becomes its first child); or
- script: `DokumentiIcons.svg('bold', {label, size, className, swatch, standalone})` → `<svg class="dk-icon" viewBox="0 0 24 24" aria-hidden="true">…`. With `label` it is `role="img"` + `aria-label` instead (for icons that carry meaning on their own; icon buttons usually put the name on the button). `swatch: css` adds the colour bar for `text-color`, `highlight`, `fill-color` (their glyphs stay above y=17 for it). `standalone: true` inlines the stroke style for hosts whose CSS would otherwise fill the outlines (SuperDoc's toolbar). `has(name)`, `names()`, `info(name)` → `{source, tags}`.
- sprite: `<svg class="dk-icon"><use href="sprite.svg#dk-bold"/></svg>`.

Unknown names throw in Node; in the browser they render a dashed placeholder box and warn once in the console. CSS: `.dk-icon` (19px, stroke style), `.dk-icon--sm` (16px); inside `.dk-iconbtn` and `.dk-option` the component rules size and colour the icon.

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
  `support-server.js`, `feedback-core.js`, `diagnostics-core.js`, `support-strings.json` (en + bs, shared),
  `stub-server.js` and `support-smoke.js` (used by the apps' smoke runs).
- Renderer (→ `src/renderer/generated/`): `support.html` + `support.js` (the two windows), `support-settings.js`
  (global `DokumentiSupport`: the Settings "Diagnostics" section, renderer error forwarding, usage counters).
- File events: `support.fileEvent({ action: 'open', format: file, ok: true, size })`, where `format` is the extension
  with or without its dot (`'xlsx'`, `'.xlsx'`, e.g. `path.extname(file)`) or the file's path; only the lower-case
  extension is kept (`formatOf`), anything else becomes `'none'`.
- Settings: the app keeps `diagnostics: { asked, enabled, installId }` in its settings.json (sanitise it with
  `diagnostics-core.js` `sanitizeState`).
- Self-test (plain Node, includes a run against the local stub): `node support/test.js`.

## In-app updater (`update/`)

"Check for Updates…" (macOS: app menu under About; Windows: Help menu), automatic checks 20 s after launch and every
6 hours (Settings switch "Check for updates automatically", default on; never in test/smoke mode), and a small shared
window: "Version X is available" (current → new, release notes as plain text, scrollable), "Install and Restart" (only
when the app can update itself), "Download…" (the release's installer in the browser; only
`https://github.com/omnitaskba/dokumenti/releases/…`), "Later", "Skip This Version" (stored; a manual check still shows
it). An automatic prompt appears at most once per version per day; network errors, 5xx, 429 and malformed answers of an
automatic check are silent. Server: `GET /api/updates/<app>?version&platform&arch` (`dokumenti/server/API.md` §4, §5);
only those four values are sent, nothing is stored.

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
   `saveAll` (Tabele: commit the open cell editor, then `book.dirty`; Tekst: `doc.dirty` or the editor's
   `window.__tekst.isDirty()`).
   Menu: `updater.menuItem()` after About (macOS app menu) / after About in Help (Windows); keep its `click` as given
   (it uses Electron's focused-window argument). After a language change: `updater.refresh()`. After the first window
   (not in test mode): `updater.afterLaunch(docWindow)` with the same getter as `support.afterLaunch` (the focused or
   first document window; `updater.afterLaunch()` still works and falls back to the focused/any window).
4. Settings UI: `<div id="settings-updates"></div>` above the Diagnostics section, `<script src="generated/update-settings.js">`,
   and `DokumentiUpdate.mountUpdates(el, invoke)` once (`.refresh()` after a language change).
5. Smoke: `const upd = await require('./generated/update-smoke')(updater, { setLanguage, shot })`, then the app's own
   Settings check (it may use `upd.stub`), then `await upd.restore()`.

The toolbar's "Report a problem or request a feature" button (icon `report`) invokes `support:open-feedback` (handled by
`support-main.js`); count it in the renderer as usage `app.report`.
