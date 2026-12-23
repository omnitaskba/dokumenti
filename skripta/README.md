# Skripta

A simple screenwriting app: write a screenplay in the standard layout, open and save Fountain files, import and
export Final Draft (`.fdx`), export a PDF and print. Part of the Dokumenti family (with Tabele and Tekst), by
OMNITASK d.o.o. Sarajevo. Free software under the GNU GPL v3 (`LICENSE`). Interface in English and Bosnian.

**Platforms.** macOS 13 or later (Apple Silicon and Intel: the release is a universal app, signed with a Developer ID
and notarised). Windows 10/11 x64: an **unsigned test build** (portable zip and a per-user installer); SmartScreen
warns about it, and it has not been through the same amount of testing as the macOS app.

- **Electron 45**: native menu, one script per window, save prompt on close, quitting asks about every unsaved
  script first (Cancel keeps everything open), single instance, File ▸ Open Recent, drag a file onto a window or the
  Dock icon. Window title on macOS "name — Edited" with the close-button dot; on Windows "*name.fountain - Skripta".
- **Editor: [ProseMirror](https://prosemirror.net)** (MIT), bundled with esbuild into `src/renderer/build/`. The
  windows never load anything from the network (every http(s)/ws request of a window is cancelled); the only network
  traffic is described under *Privacy* below (and, only when turned on, *AI summaries*).
- **Screenplay library: `src/shared/`** (Fountain and FDX readers and writers, page geometry, pagination,
  statistics; plain CommonJS, no dependencies, its own tests in `test/shared/run.js`). Its documented
  interpretations and limits are in `src/shared/README.md`.
- **Font: Courier Prime** (OFL-1.1, `@fontsource/courier-prime`), bundled; used for the script, the PDF and printing.
- Settings (Skripta ▸ Settings… / File ▸ Settings… on Windows): language, paper (Letter in the US, Canada and the other
  Letter countries, A4 elsewhere), spelling, title page sheet, updates, diagnostics, AI suggestions. Stored in `settings.json` in the
  app's data folder (`~/Library/Application Support/Skripta`, `%APPDATA%\Skripta`).
- **Look: the shared Dokumenti style** (`../dokumenti-ui`, copied by `scripts/sync-ui.js` into
  `src/renderer/generated/` and `src/main/generated/`; generated, never edit them).
- **Primary menu** (shared `toolbar.js` / `filemenu.js`, as in Tabele and Tekst): the filled **File / Datoteka** button
  starts the tab row and opens the file menu (New, Open…, Save, Save As… | Print…, Export as PDF…, Print Treatment…,
  Export Treatment as PDF… | Settings…; Open… imports `.fdx`, Save As… exports it); then the tabs Home, Insert, Page,
  Treatment, Review, Help; nothing else is in the tab row (every file action is in the file menu and on its shortcut). The strip below the tabs shows the selected tab's groups in one to three rows (its
  height may differ per tab; the script area follows it); a tab that would need a fourth row puts its last groups into
  **More / Više**. Home starts with undo / redo. **The Treatment tab is the view switch**: selecting it shows the
  Treatment view, selecting any other tab the script, so the selected tab always says which view is on (⇧⌘T, View ▸
  Treatment, the Treatment menu and the AI commands select it; turning the view off returns to the tab before, Home if
  none; the jump from a card to the script leaves it). Its strip has exactly two actions: *Suggest scene summaries* (every scene
  without one) | *Export treatment*; the per-scene *Suggest summary* is on each card without a summary. The menu bar follows: File, Edit, Insert, Format, View, **Treatment** (Treatment View
  ⇧⌘T, Suggest Scene Summary (AI), Suggest Scene Summaries (AI), Edit Scene Summary ⌥⌘S, Export Treatment as PDF…,
  Print Treatment…), Window (macOS), Help; Windows the same without Window.

## Formats

| | |
|---|---|
| **Fountain** (`.fountain`; `.spmd` and `.txt` are read as Fountain) | The native format: opened, saved in place. Opening and saving without edits writes the same file back, including line endings, BOM and the blank lines before, after and around the title page, apart from the normalisation the library documents in `src/shared/README.md` (one blank line between elements, boneyard comments dropped, an action line that would read as something else gets Fountain's `!`). |
| **Final Draft** (`.fdx`) | Imported and exported following the published FDX structure; the files have not been checked in Final Draft itself. A damaged, truncated or non-script `.fdx` is refused with a message. The first Save asks: *Save as Fountain…* (Save As with `.fountain`) or *Keep Final Draft Format* (from then on saved in place as `.fdx`). Save As offers both formats (by extension). Sections, synopses and notes are not written to FDX; multi-line elements come back as one paragraph per line. FDX has no keyed title page: Title, Credit, Author, Source, Version, Draft date and Contact come back as those fields, other keys as `Key: value`, but duplicate or synonymous keys do not survive as separate keys (`Author:` plus `Authors:` comes back as one multi-line `Author:`, which is valid Fountain for several authors). |
| **PDF** (Export as PDF…) and **Print…** | The paginated lines are drawn in a hidden window at their exact positions (10 characters and 6 lines per inch, Courier Prime 12pt), so the PDF matches `paginate()` line for line; embedded font, selectable text, Letter or A4. The title page, when filled in, is the first, unnumbered page. Print… hands the same pages to the system print dialog; printing on paper has not been tested. |

A **shot** has no Fountain syntax: in a `.fountain` file it is saved as action (it survives in `.fdx`). Fountain files
must be UTF-8 (other encodings are refused rather than shown garbled); a 0-byte file opens as an empty script.

## Shortcuts

| Action | macOS | Windows |
|---|---|---|
| New / Open / Save / Save As | ⌘N / ⌘O / ⌘S / ⇧⌘S | Ctrl+N / Ctrl+O / Ctrl+S / Ctrl+Shift+S |
| Close window | ⌘W | Ctrl+W |
| Elements (scene heading … shot) | ⌘1 … ⌘7 | Ctrl+1 … Ctrl+7 |
| Dual dialogue / page break | ⌘D / ⌘↩ | Ctrl+D / Ctrl+Enter |
| Script ⇄ Treatment | ⇧⌘T | Ctrl+Shift+T |
| Edit scene summary | ⌥⌘S | Ctrl+Shift+Y |
| Find / Find and replace | ⌘F / ⌥⌘F | Ctrl+F / Ctrl+H |
| Find next / previous | ⌘G / ⇧⌘G | F3 / Shift+F3 (also Ctrl+G / Ctrl+Shift+G) |
| Undo / Redo | ⌘Z / ⇧⌘Z | Ctrl+Z / Ctrl+Y (also Ctrl+Shift+Z) |
| Bold / Italic / Underline | ⌘B / ⌘I / ⌘U | Ctrl+B / Ctrl+I / Ctrl+U |
| Export as PDF / Print | ⇧⌘E / ⌘P | Ctrl+Shift+E / Ctrl+P |
| Zoom in / out / 100 % | ⌘= / ⌘- / ⌘0 | Ctrl+= / Ctrl+- / Ctrl+0 |
| Settings | ⌘, | Ctrl+, |

Undo and redo act on the script wherever the focus is in the window, except inside a text field (summary editor,
treatment card, find, dialogs), which has its own undo. On Windows, AltGr combinations type characters and never run
a command.

## Writing

| Feature | How |
|---|---|
| Elements | Scene Heading, Action, Character, Parenthetical, Dialogue, Transition, Shot (⌘1…⌘7, the element picker in Home, Format ▸ Element), Lyrics; Note (Insert); Page Break (⌘↩). Sections (`# Act One`) and stray synopses (`= …` not right after a heading) are not screenplay elements: Skripta neither shows nor creates them, but keeps them from other apps' files as hidden elements (byte-identical save; the caret, find and ordinary editing never touch them; they move with the scene they are in). Indents, widths and blank lines come from `src/shared/layout.js`; scene headings, characters, transitions and shots are upper case (typed text is upper-cased). |
| Final Draft's Enter / Tab | Enter: scene → action, action → action, character → dialogue, parenthetical → dialogue, dialogue → action, transition → scene; Enter on an empty element turns it back into action; Enter before a parenthetical's `)` leaves it. Tab on an empty action → character → transition → scene heading; Tab in dialogue → a parenthetical `()`; Tab at the end of an action → a new character. Shift-Tab goes back. Shift-Enter is a line break inside an element. |
| Automatic | `int.` / `ext.` / `est.` / `i/e` typed at the start of an action makes a scene heading; an upper-case line ending in `TO:` becomes a transition; `(` in an empty dialogue makes a parenthetical with the brackets. ENT./EKST. are not offered: the Fountain parser does not recognise them as scene headings (checked at run time). |
| Autocomplete | Character names (the speaker before the last one first: the natural reply), INT./EXT. → locations → `- ` times in scene headings, transitions; from `stats.suggest()`. The first match is preselected; Enter or Tab takes it, the arrows move, Esc closes. Enter on a name, a time or a transition also moves on to the next element; no popup, no stolen Enter. |
| Page view | Paper-shaped pages on the desk; page breaks from `paginate()` (debounced, 300 ms), page numbers top right from page 2, `(MORE)` / `NAME (CONT'D)` as non-editable lines, scene numbers always shown once, in the left margin of every heading (screen, PDF and print) (automatic 1…n by position; an explicit `#7A#` is shown as written; they sit in the margins and change no wrapping or page break), Letter / A4, zoom 50–200 %. |
| Dual dialogue | ⌘D (Home, Format): the current speech becomes the right column beside the speech before it (and back). |
| Navigator | Scenes (number, heading, length in eighths, the first two lines of the summary, editable in place), click to jump, the caret's scene highlighted, drag to reorder (one undo step); Characters with speech counts (click: next cue). Page ▸ Navigator hides it. |
| Scene summaries | A scene's summary is its synopsis: the `= …` lines right after the heading (one per paragraph); nothing else is stored, files open and save unchanged, `.fdx` carries them as Final Draft scene summaries. They are **never shown in the script**: they live in the Scenes panel (under each scene; click to edit in place, Esc cancels, ⌘↩ or leaving the field keeps it; “Add summary” under a scene without one, on hover and for the current scene) and in the Treatment view. ⌥⌘S (Treatment ▸ Edit Scene Summary) edits the current scene's summary in the Scenes panel. In the script the caret never stops in a hidden summary, Enter after a heading inserts below its summary, Backspace/Delete never join into it, find and replace skip it, deleting a heading deletes its summary in the same undo step and converting a heading to another element keeps the summary as a visible synopsis; copying or moving a whole scene carries it. Hidden summaries take no room on the page. In the Bosnian interface a scene's summary is its *Treatment*: the English word, always with a capital T, declined with Bosnian endings (“Dodaj Treatment”, “Uredi Treatment scene”, “Pisanje Treatmenta…”, “Scene s Treatmentom”, “Predlaži Treatmente scena pomoću AI”); the tab and menu are “Treatment”, the buttons “Predloži Treatment za sve scene” and “Izvezi Treatment”. |
| Treatment view | The Treatment tab (and View ▸ Treatment / Treatment ▸ Treatment View, ⇧⌘T), per window; no bar inside the view (its actions are in the tab). One card per scene: number, editable heading, length in eighths, editable summary; *Add scene* after every card (outline first); drag a card by its grip to reorder (one undo step); double-click or the arrow button jumps to the scene in the script; Tab / Shift-Tab between heading, summary and the next card, Enter from heading to summary. Every edit is a transaction on the same document (undo, Edited, navigator). Scenes are deleted in the script. No autocomplete in card headings. |
| AI summaries (opt-in) | **Suggest summary** under every empty summary in the Treatment view (that scene), **Suggest scene summaries** in the Treatment tab (every scene without one), and Treatment ▸ *Suggest Scene Summary (AI)* (the focused card's scene, else the caret's) / *Suggest Scene Summaries (AI)*; the menu commands open the Treatment view (and select its tab). The scene's text (heading to the next heading: action, CHARACTER, (parenthetical), dialogue, transitions; never its summary, notes or sections) goes to the Dokumenti AI service and the answer becomes the summary as plain text (at most 600 characters, 3 paragraphs): one transaction per scene (one undo step, Edited), never over an existing summary; a summary typed while the request was on its way wins, and a scene deleted meanwhile gets nothing. Scenes under 20 characters say *Nothing to summarise*, over 24,000 *Scene too long to summarise* (never cut), a refused one *Couldn't summarise this scene*; the run goes on. At most 2 requests at a time; while a run is on, the Treatment tab shows “12 of 40 scenes”, the daily allowance (“38 of 50 suggestions left today”, also in the button's tooltip) and Cancel exactly in the place of *Suggest scene summaries* (Export stays where it is): one line, never moving or wrapping the strip's controls; when the room is short the text ends in an ellipsis (the whole line in its tooltip) and Cancel stays. When the service's burst limit answers “busy” (429 `rate_limited`, about 20 requests a minute) the run pauses by itself — the line says *Waiting for the AI service, then continuing…* — for the answer's `Retry-After` or else 20 s, 40 s, 60 s for pauses in a row (at most 65 s), asks for the same scene again and from then on starts at most one request per 3.5 s; Cancel works during a pause. The daily free limit (429 `quota`), a service at capacity, no connection (40 s timeout) or six pauses in a row with no answer in between stop the run with a message. Closing the window cancels. Details under *AI summaries* below. |
| Treatment export | File ▸ Export ▸ Treatment as PDF…, the **Export treatment** button in the Treatment tab, Treatment ▸ Export Treatment as PDF… / Print Treatment… and File ▸ Print Treatment… (the Scenes panel has no export button): title page with “Treatment” (in both languages) under the title, then each scene's number and heading (bold), its length at the right and its summary paragraphs at action width; scenes without a summary are listed with their heading. Page numbers from page 2; a heading never ends a page alone. The script PDF never contains summaries. |
| Title page sheet | Review ▸ *Title page* (button: opens the title page form) and the *Show title page* checkbox / View ▸ Show Title Page (a setting, on by default): the title page drawn above page 1 exactly as in the PDF (same layout code, `print.js` `titleSheet`), unnumbered, outside the script text and its pagination; an empty one shows “Add a title page…”. Click it (or Enter/Space on it) to edit. No effect on PDF/print or the Treatment view. |
| Title page | File ▸ Title Page… / Insert: title, credit, author, source, version, draft date, contact. Printed: contact bottom left; version above the draft date bottom right, as typed, or “Version 3” / “Verzija 3” (UI language) when it is just a number such as `3` or `2.1`. Fountain key `Version:` (before `Draft date:`; none written when empty). |
| Formatting | Bold, italic, underline (⌘B/I/U); centred action; undo / redo (⌘Z / ⇧⌘Z). |
| Find and replace | ⌘F, ⌥⌘F, ⌘G, ⇧⌘G: match case, whole words; replace and replace all (one undo step). |
| Rename character | Edit ▸ Rename Character…: the cues (keeping `(V.O.)` etc.) and the name as a whole word in the text (one undo step). |
| Spelling | Electron's spellchecker (the macOS system checker) in the editable script; right-click for suggestions and Add to Dictionary; Edit ▸ Check Spelling While Typing / Review ▸ Spelling. |
| Statistics | Review ▸ Statistics: pages, scenes, scenes with a summary, words, running time (1 page ≈ 1 minute), per character speeches / words / scenes, interior / exterior and day / night scene counts. |

## Privacy: report form, opt-in diagnostics, update checks

Help ▸ *Report a problem or request a feature…* (also a button in the About window) opens the shared Dokumenti
report form (`../dokumenti-ui/support/`, copied by `scripts/sync-ui.js`): it posts to dokumenti-server from the main
process; if the server cannot be reached the form offers a pre-filled GitHub issue instead and the text is never lost.

**Diagnostics are off by default.** A few seconds after the first launch Skripta asks once; Settings ▸ Diagnostics
turns them on or off, shows the pending batch and deletes the data on the server. When on, Skripta sends only: app
version and build, operating system version, architecture, UI language, a random install id, error classes and scrubbed stack
traces, usage counters by fixed command id (e.g. `file.save`, `element.scene-heading`, `view.treatment`,
`file.export-treatment-pdf`) and file events with action (`open`/`save`), format (`fountain`, `fdx`, `pdf`), success,
error class and a size bucket. Never file names, paths, script text, character names, summaries, title-page fields or
command arguments. Stored in settings.json as `diagnostics: { asked, enabled, installId }`. Tests and the smoke run use
only the module's local stub server (`DOKUMENTI_SERVER`), never the real server.

## AI summaries

**Off by default.** Settings ▸ *AI suggestions* turns them on or off; the first suggest command while they are off asks
first (what is sent where, nothing stored, a daily free limit; Enable / Cancel). Turning them on creates a random
install id for the AI service only (`ai: { enabled, installId }` in settings.json, never the diagnostics id). Only the
main process talks to the service (`src/main/ai.js`; the page asks over IPC and its input is checked there):
`POST /summary` with `app`, `appVersion`, `installId`, `locale`, `scene: { heading, text }` and, when the script has
any, `scriptSample`, nothing else; the service has Anthropic's Claude write the summary, in the language of the
sample, and stores nothing. `scriptSample` (`scriptSample()` in `src/shared/ai-summary.js`) is the first 1,200
characters of the whole script's action and dialogue (blocks joined with newlines; never headings, character names,
parentheticals, transitions, sections, notes, summaries or the title page), trimmed and cut after the last whole word,
taken from the document when the command runs and the same for every scene of a batch; left out when the script has
no such text. The main process accepts it only as a string of at most 1,500 characters and strips control characters. Base URL: `AI_BASE` in `src/main/ai.js`
(`https://dokumenti-ai.dokumenti-ai.workers.dev`), `DOKUMENTI_AI_URL` points it elsewhere; tests and the smoke run use
only a local mock, never the real service. Usage counters (when diagnostics are on): `ai.suggest-summary`,
`ai.suggest-all-summaries`.

## Updates

Skripta ▸ *Check for Updates…* (macOS, under About; on Windows in Help) and Settings ▸ Updates use the shared
Dokumenti updater (`../dokumenti-ui/update/`, copied by `scripts/sync-ui.js`). Automatic checks run 20 s after launch
and every 6 hours while the switch "Check for updates automatically" is on (default; stored as
`updates: { auto, skipped, prompted }` in settings.json). A check sends only the app id, version, platform and
architecture (`GET /api/updates/skripta?version&platform&arch`), plus `first=1` on the first check ever and `daily=1`
on the first check of a UTC day, which the server keeps only as daily totals with no identifier
(https://dokumenti.omnitask.ba/privacy); with no network or an error answer an automatic check
is silent and the app starts normally. Before installing, every open script is saved exactly as `--save-all-and-quit`
saves it (one shared routine, `saveAllDocs` in main.js); if any save fails nothing is installed. The Help tab's
*Report a problem* and *Request a feature* buttons open the report form.

Known limits: **"Install and Restart" appears only in a packaged app signed with the team's Developer ID**; ad-hoc
builds (`npm run build`) offer "Download…" only. The real install path (Squirrel.Mac on macOS, the downloaded setup
on Windows) is unproven until the first signed releases of Tabele and Tekst. Tests and the smoke run use only the
module's local update stub, never the real server.

## Building from source

Skripta lives in the `skripta/` folder of the Dokumenti repository and needs its sibling `dokumenti-ui/` (the shared
look, About, report form and updater; `scripts/sync-ui.js` copies them in). Node.js (tested with Node 24).

```sh
cd skripta
npm ci
npm test          # copies the shared files, fetches Electron's binary, runs the plain-Node tests (format library,
                  # editor ⇄ script round trip, Fountain/FDX, Enter/Tab flow, autocomplete, find, pagination, i18n, notices,
                  # AI summaries against a local mock server)
npm start         # bundle the renderer and run in development
npm run build     # macOS: dist/Skripta-darwin-arm64/Skripta.app (ad-hoc signed; for local use)
node scripts/build.js --universal  # macOS: arm64 + x86_64 app in dist/Skripta-darwin-universal (ad-hoc signed)
npm run build:win     # Windows x64 (also on a Mac): dist/Skripta-win32-x64 and the portable zip (unsigned)
npm run installer:win # the same plus the per-user NSIS installer dist/Skripta-<version>-win-x64-setup.exe (unsigned)
npm run release   # maintainers: Developer ID signed + notarised DMG and update ZIP (../dokumenti-ui/docs/RELEASING.md)
npm run store:mac # maintainers: Mac App Store .pkg (needs the App Store profile); store:mac:sandbox-test runs here
npm run smoke     # macOS: drives the packaged app (see below)
npm run sample    # regenerate sample.fountain (samples/lonely-bot.fountain is a second, hand-written sample)
npm run icon      # regenerate build/icon.icns (icon:win: build/icon.ico)
```

`node scripts/build.js --install` (macOS, maintainers) builds and replaces `/Applications/Skripta.app`, saving and
reopening open scripts first.

`npm run smoke` runs `Skripta.app/Contents/MacOS/Skripta --smoke-test sample.fountain --smoke-out <tmp>`
(`SKRIPTA_TMP` sets the temporary folder). The windows are transparent, ignore the mouse and never take focus; all
input goes into the app's own windows (`webContents.sendInputEvent`, `executeJavaScript`), never to the OS, and every
dialog is stubbed. It types a scene through the Enter/Tab flow and autocomplete, checks dual dialogue, the navigator,
find, statistics, rename, the Treatment view and summaries, AI summaries against a local mock service, saves, exports a PDF, a treatment PDF and an FDX (Node then
checks the files), switches language and paper, checks About, the report form and the updater against local stub
servers, the primary menu (rows per tab, tab row still, the Treatment tab as the view switch and its run line with a long text at every width and at 200 %, File menu by mouse and keyboard, both languages, 1200 / 830 / 620 px;
screenshots to `SKRIPTA_TOOLBAR_SHOTS`), the dialogs at the minimum window size, undo from every focus, refused damaged files, the close prompt, the
all-or-nothing quit and `--save-all-and-quit`.

## Save all and quit (used by `--install`)

As in Tekst: `Skripta.app/Contents/MacOS/Skripta --save-all-and-quit [--result <file.json>]` asks the running
instance to save every script with unsaved changes without a dialog — a Fountain file (or an `.fdx` kept
as Final Draft) in place; any other `.fdx` as `<name>.fountain` next to it; an untitled script as
`~/Documents/Untitled <YYYY-MM-DD HHmmss>.fountain`; never overwriting (`" 2"`, …) — writes
`{ "saved": [{ "from", "to" }], "open": [...], "errors": [] }` and quits (stays open on an error, exit 1).
`node scripts/build.js --install` uses it when the installed Skripta is running, replaces the app and
reopens the scripts. Serialising is synchronous in the page, so it needs no keep-awake.

## Mac App Store (`npm run store:mac`)

`node scripts/build.js --mas` builds Electron's Mac App Store variant through the shared
`../dokumenti-ui/scripts/store-mac.js` (the procedure, inputs and checklist: `../dokumenti-ui/docs/RELEASING.md`
"Mac App Store"): universal `dist/Skripta-mas-universal/Skripta.app`, sandboxed, signed with Apple Distribution and the
App Store provisioning profile, and `dist/Skripta-<version>-mas.pkg` for App Store Connect. Bundle id
`app.omnitask.Skripta` (package.json `bundleId`), team 22FX9VSZ3M. `-- --dry-run` checks every input first.
`npm run store:mac:sandbox-test` builds `dist/Skripta-mas-arm64/Skripta.app` signed with Apple Development, which runs here.

Entitlements: `build/entitlements.mas.plist` (app-sandbox, files.user-selected.read-write, files.bookmarks.app-scope,
network.client, print; the build adds the application group and the identifier keys) and
`build/entitlements.mas.inherit.plist` (helpers). In the app, a Mac App Store copy (`process.mas`, `MAS` in
`src/main/main.js`; file-access rules in the shared `../dokumenti-ui/mas/mas-files.js`):

- **Save and Export as PDF write in place** (`write-file.js` `writeInPlace`, chosen by `writerFor({ mas })`): the
  sandbox grants the picked or opened file, not its folder, so the usual `.name.skripta-<pid>.tmp` next to it cannot be
  created. The Fountain / FDX text or the PDF is built completely first, then written over the target in one call (same
  file, so its bookmark, Finder tags and permissions stay). Only a failure during that write (disk full, disk removed)
  can leave it incomplete; the script then stays unsaved in its window. Should a write be refused for lack of access
  (e.g. a file dropped on the window, if the sandbox granted it for reading only), Save asks once with the Save
  dialog, which grants the file.
- **Bookmarks**: the Open and Save dialogs ask for security-scoped bookmarks. A script opened or saved through them holds
  its file's access until its window closes, so a later Save can write it, also after reopening it from Open Recent
  after a restart. Open Recent lists only files with a bookmark (settings.json `bookmarks`, pruned with the list, never
  sent to or settable by a page); a file that is gone when picked there is removed with the usual message. Files opened
  from the Finder, the Dock icon or dropped on the window work (granted until quit) but get no bookmark, so they go on
  the system's recent list (Dock menu) only.
- **No single-instance lock, no `--save-all-and-quit`** (the installer's and updater's path), and the shared updater is
  off (`update-core.js isStoreCopy`); About shows "Installed from the Mac App Store".
- **Untitled scripts are never saved without a dialog**: save-all saves only files it may save in place and reports the
  others (`save-target.js` `mas`); nothing in a store copy calls save-all today. The Save and Export dialogs of an
  untitled script get only the file name (the container's Documents folder, where `app.getPath('documents')` points,
  is hidden from the user), so they open in the folder last used.
- **AI summaries** work as in every copy (off by default, the consent dialog before the first request names what is
  sent, the Dokumenti AI service and Anthropic's Claude; see AI summaries above); `network.client` covers the
  main-process request.
- Settings, print files and the smoke run's files are inside the container (`~/Library/Containers/app.omnitask.Skripta/`),
  apart from the direct-download copy's.

Sandbox smoke run (the file must come through LaunchServices, as from the Finder; a command-line path is not granted):
`open -n -g -W --stdout out.log -a dist/Skripta-mas-arm64/Skripta.app <dir>/skripta-smoke-mas.fountain --args --smoke-test`
with a copy of `sample.fountain` (it is edited and saved). It checks: sandboxed, no lock and no save-all, updater off,
About's install source, no AI request possible from a test run, the file's folder is not writable, Save in place (edit
read back, same file, no temporary file), Export as PDF, access released with the window, and prints
`SMOKE OK: Mac App Store copy: …`. No input events (the edit goes in through the page's editor). The full smoke run is
not possible there (local stub servers need incoming connections; save-all needs a second instance).

The Mac App Store screenshots (`docs/appstore/en`, `docs/appstore/bs`, 2560×1600) come from the app itself, with the
made-up sample scripts only: `node scripts/bundle.js`, then `SKRIPTA_STORE_SHOTS_DIR=<dir> SKRIPTA_STORE_SHOTS_SIZE=1280x800
SKRIPTA_STORE_SHOTS_OUT=2560x1600 node_modules/electron/dist/Electron.app/Contents/MacOS/Electron . --store-shots
samples/lonely-bot.fountain sample.fountain` (`src/main/store-shots.js`; a smoke-like run: throwaway profile,
transparent windows that never take focus, nothing sent). The listing texts are in `docs/APP-STORE-LISTING.md`.

## Licence, About, public release

- **GPL-3.0-only** (`LICENSE`, as Tabele). package.json: `license`, `author`, `copyright`, `bundleId`
  (`app.omnitask.Skripta`) and `repository.url`.
- Source: <https://github.com/omnitaskba/dokumenti> (package.json `repository.url`; shown in About and `SOURCE.txt`).
- `scripts/notices.js` (every build) writes `THIRD-PARTY-NOTICES.txt` from the packages in the esbuild bundle
  (ProseMirror and its helpers MIT, Courier Prime OFL-1.1) plus Electron/Chromium and Lucide, with each
  licence text; build output copies the legal files into `Skripta.app/Contents/Resources`.
- **About** (app menu): the shared Dokumenti About window.

## Layout

```
src/main/      main.js (windows, menu, FDX choice, print/PDF, IPC), open-file.js (reading + checking a script), write-file.js (atomic / in place),
               save-error.js, save-dialog.js, save-target.js, lifecycle.js (close / quit / reuse decisions), platform.js,
               menu.js, preload.js, settings.js, settings-schema.js, paper.js, recent.js, ai.js (AI summary requests), smoke.js
               (also runMasSmoke); generated/ (shared main-process code, incl. mas-files.js)
build/         icons, entitlements.mac.plist (Developer ID release), entitlements.mas*.plist (Mac App Store)
src/renderer/  index.html, style.css, src/app.js (host), schema.js, convert.js (script ⇄ ProseMirror), flow.js (Enter/Tab),
               pages.js (page view), autocomplete.js, find.js, summaries.js, treatment-view.js, ai-suggest.js, saved-state.js,
               print.js (print view) -> build/ (esbuild); generated/ (shared UI)
src/shared/    the screenplay format library (separate README); ai-summary.js (scene text, answer, queue for AI summaries)
src/i18n/      en.json, bs.json, index.js
scripts/       build.js, bundle.js, notices.js + licence-review.json, sync-ui.js, make-sample.js, make-icon.js, png.js,
               installer-win.js + installer-win.nsh
docs/          WINDOWS-TESTING.md, RELEASE-NOTES-1.0.0.md, RELEASE-NOTES-1.0.1.md, RELEASE-NOTES-1.0.2.md, RELEASE-NOTES-1.0.3.md,
               RELEASE-NOTES-1.0.4.md, RELEASE-NOTES-1.1.0.md, RELEASE-NOTES-1.1.1.md,
               RELEASE-NOTES-1.1.2.md, RELEASE-NOTES-1.1.3.md,
               RELEASE-NOTES-1.1.4.md, RELEASE-NOTES-1.1.5.md
test/          run.js (npm test), smoke.js (npm run smoke), shared/run.js (library)
```

## Known limitations

- **The page view approximates paper in the editor**: page breaks, `(MORE)`/`(CONT'D)` and scene numbers come
  from `paginate()` (repaginated 300 ms after typing stops), and every sheet is drawn one page tall. The
  browser wraps lines itself, so in rare cases a line wraps differently from `paginate()`; notes take room on
  screen but not on paper, so a sheet with a note grows taller than a page (hidden elements take none). The PDF and print always follow `paginate()` exactly.
- **Shots** cannot be written to Fountain (saved as action); FDX does not carry sections, stray synopses or notes (scene summaries it does).
- **Spelling language**: on macOS the system checker chooses the language itself (Electron's language
  setting has no effect there), so there is no separate language setting.
- **Print…** opens the system print dialog; printing on paper has not been tested (the smoke test exercises Export as
  PDF only).
- **Final Draft files** follow the published FDX structure but have not been opened in Final Draft itself; see the
  FDX limits under *Formats* and in `src/shared/README.md`.
- **Windows** builds are unsigned test builds (SmartScreen warns); the in-app updater's Windows install path is
  unproven. Diagnostics and update checks behave as on macOS.
- Paper size and scene numbering are app settings, not stored in the script (Fountain has no field for them).
- On macOS Skripta registers `.fountain` as its own type (`LSHandlerRank = Default`) and `.fdx` as Alternate; on
  Windows the installer only adds both to *Open with* and never changes the default app.
