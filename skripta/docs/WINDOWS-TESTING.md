# Skripta on Windows: test checklist

The Windows build is **unsigned** and was cross-built on a Mac (`npm run build:win`, `npm run installer:win`); it has
not run on Windows yet. Use a Windows 10 or 11 PC (x64) with an ordinary user account. Work through the list in
order: the riskiest checks come first. Note the Windows version, the keyboard layout (Bosnian/Croatian if possible)
and the system region for each run.

Files: `dist/Skripta-1.0.0-win-x64-setup.exe` (installer) and `dist/Skripta-1.0.0-win-x64.zip` (portable). Copy
`sample.fountain` and `samples/lonely-bot.fountain` from the Skripta folder to the PC as well, plus one `.fdx` file
(Skripta ▸ Save As… ▸ Final Draft on the Mac) and, if you have one, a `.fountain` saved by a Windows app (CRLF).

## 1. Install and start (highest risk)

- [ ] Run the setup. **SmartScreen warns** ("Windows protected your PC", unknown publisher): this is expected for an
      unsigned build. Choose *More info* ▸ *Run anyway*. No administrator prompt should appear (per-user install).
- [ ] Skripta starts by itself after installing; a Start-menu entry and a desktop shortcut "Skripta" exist, with the
      clapperboard icon (also in the taskbar and the window title bar, at 100 % and 150 % display scaling).
- [ ] The window shows the toolbar, the Scenes panel and an empty page with the caret in a scene heading.
- [ ] Menu bar: File, Edit, Insert, Format, View, Help (no "Skripta" menu, no Window menu). File ends with
      *Settings…* and *Exit*; Help has *About Skripta* and *Report a problem or request a feature…*.
- [ ] The first-run diagnostics question appears once a few seconds after start; answer *Not now*.

## 2. Fonts, page view and PDF

- [ ] The script text is **Courier Prime** (not Courier New or a sans font): compare `sample.fountain` with the Mac.
      Bosnian letters čćžšđ ČĆŽŠĐ render in Courier Prime too.
- [ ] Pages: paper-shaped sheets, page numbers top right from page 2, scene numbers in the left margin.
- [ ] File ▸ Export as PDF… (Ctrl+Shift+E): the PDF opens in Edge/Acrobat with Courier Prime **embedded**
      (File ▸ Properties ▸ Fonts), the same page count as the status bar plus the title page, selectable text.
- [ ] Export treatment (button in the Scenes panel) writes `<name> - Treatment.pdf`.
- [ ] File ▸ Print… opens the Windows print dialog; print to "Microsoft Print to PDF" and compare with the export.
- [ ] Settings ▸ Paper size: with the Windows region set to **United States** the default (fresh profile) is Letter;
      with **Bosnia and Herzegovina** (or Germany, UK) it is A4. A fresh profile: delete
      `%APPDATA%\Skripta\settings.json` while Skripta is closed.

## 3. Open, save, line endings

- [ ] Double-click / Open with: right-click a `.fountain` file ▸ *Open with* ▸ Skripta is listed (but Skripta did
      **not** become the default app for `.fountain` or `.fdx`). Same for `.fdx`.
- [ ] Open `sample.fountain`, save without edits (Ctrl+S): the file is byte-identical (`fc /b old new`).
- [ ] A **CRLF** Fountain file (from Notepad or a Windows app) opens with the same elements as on the Mac; save it
      without edits: still CRLF and byte-identical. A file with a UTF-8 BOM keeps its BOM.
- [ ] Open a `.fdx`, press Ctrl+S: the "Save as Fountain / Keep Final Draft" question appears; both choices work.
- [ ] Save As into a folder with a non-ASCII name (`C:\Users\<you>\Documents\Scenariji čćž\`) and on another drive
      (`D:\`) if there is one; reopen from File ▸ Open Recent.
- [ ] Untitled script: type, close the window ▸ the save prompt; *Save* proposes `Documents\Untitled.fountain`.

## 4. Shortcuts (Bosnian/Croatian keyboard if possible)

| Action | Windows | macOS |
|---|---|---|
| Elements | Ctrl+1 … Ctrl+7 | ⌘1 … ⌘7 |
| Dual dialogue | Ctrl+D | ⌘D |
| Page break | Ctrl+Enter | ⌘↩ |
| Script / Treatment | Ctrl+Shift+T | ⇧⌘T |
| Edit scene summary | **Ctrl+Shift+Y** | ⌥⌘S |
| Find / Replace | Ctrl+F / **Ctrl+H** | ⌘F / ⌥⌘F |
| Find next / previous | **F3 / Shift+F3** (also Ctrl+G / Ctrl+Shift+G) | ⌘G / ⇧⌘G |
| Undo / Redo | Ctrl+Z / **Ctrl+Y** (also Ctrl+Shift+Z) | ⌘Z / ⇧⌘Z |
| Bold / Italic / Underline | Ctrl+B / I / U | ⌘B / I / U |
| Export PDF / Print | Ctrl+Shift+E / Ctrl+P | ⇧⌘E / ⌘P |
| Zoom in / out / 100 % | Ctrl+= / Ctrl+- / Ctrl+0 | ⌘= / ⌘- / ⌘0 |
| Settings | Ctrl+, | ⌘, |

**Ctrl+,** (Settings) and **Ctrl+Shift+E** (Export PDF) are menu-only accelerators: the page itself does not
handle them, the hidden application menu does (Windows shows no menu bar). A test driver that sends key events to the
page will not trigger them; trigger the item instead, e.g. in the main process
`Menu.getApplicationMenu().getMenuItemById('settings').click()` (ids in `src/main/menu.js`), or press the keys by hand.

- [ ] Each shortcut above works in the script; tooltips and menus show the Windows names (Ctrl+…, not ⌘).
- [ ] **AltGr** on a Bosnian keyboard types `[ ] { } @ \ đ` in the script (AltGr+F, AltGr+S, …) and does not trigger a
      command.
- [ ] Tab / Enter element flow, autocomplete (Enter/Tab/Esc/arrows) as on the Mac.

## 5. Second instance, Treatment, diagnostics

- [ ] With Skripta running, double-click another `.fountain`: it opens in a new window of the **same** process
      (Task Manager shows one Skripta), the running window is not replaced.
- [ ] Closing the last window quits Skripta (unlike macOS).
- [ ] Treatment view: add a scene, type a heading and a two-paragraph summary, drag to reorder, undo (Ctrl+Z).
- [ ] Help ▸ Report a problem…: the form opens; do **not** send from a test machine unless intended.
- [ ] Settings ▸ Diagnostics: off by default; turning it on shows "View what would be sent".

## 5b. Updates (no Skripta release is published yet)

- [ ] Help ▸ *Check for Updates…* shows "Skripta is up to date" or a short "could not check" message: never a crash,
      never an installer download. (With no published Skripta release the server has nothing newer to offer.)
- [ ] Start Skripta with the network off (Wi-Fi off): it starts normally, no dialog appears, and 20 s later still
      nothing appears (automatic checks are silent on errors).
- [ ] Settings ▸ Updates shows the version, the switch "Check for updates automatically" (on) and *Check Now*.
- [ ] The toolbar's last button (next to Settings) opens the report form; its tooltip reads "Report a problem or
      request a feature…".

## 6. Portable zip and uninstall (lowest risk)

- [ ] Unzip `Skripta-1.0.0-win-x64.zip` anywhere and run `Skripta\Skripta.exe` (SmartScreen may warn again).
- [ ] About Skripta: version 1.0.0 (build …), the Licence and Third-party notices buttons open the texts.
- [ ] Uninstall from Settings ▸ Apps: Skripta, its shortcuts and the "Open with" entries are gone; `.fountain` and
      `.fdx` files still open with whatever app they used before. Settings in `%APPDATA%\Skripta` are kept.

## Damaged files (both routes: double-click / command line, and File ▸ Open)

Make five files: `trunc.fdx` (a valid .fdx cut off in the middle), `binary.fdx` (12 random bytes), `page.fdx`
(`<html><body>x</body></html>`), `zero.fdx` (0 bytes) and a valid `.fdx`.

- [ ] Each of the four damaged files, opened both ways: a message "“name” couldn't be opened." with a short reason that
      names only the file (no folder, no system error); no script window opens for it; the file is unchanged (size and
      date); it does not appear in File ▸ Open Recent.
- [ ] Started with only a damaged file as the argument: after the message an empty untitled script is open.
- [ ] The valid `.fdx` opens with all its scenes.
- [ ] A 0-byte `.fountain` opens as an empty script titled with its file name.

## Second pass (after the fixes)

- [ ] SmartScreen: the warning wording on the installer and on the unzipped `Skripta.exe`; "Run anyway" works.
- [ ] Normal install (double-click, no `/D=`): folder `%LOCALAPPDATA%\Programs\Skripta`, Start-menu and desktop icon
      show the Skripta icon (not Electron's), Skripta starts by itself after the installer finishes; Settings ▸ Apps
      shows the install location (uninstall entry `InstallLocation`).
- [ ] Explorer right-click ▸ *Open with* on a `.fountain` and an `.fdx` lists Skripta and opens the file; the default
      app for these types is unchanged.
- [ ] **AltGr** on the Bosnian layout: `[ ] { } @ \ đ` type characters in the script, in Find and in the title page
      fields, and never run a command.
- [ ] Windows region United States: a new script uses Letter (Settings ▸ Paper); region Bosnia: A4.
- [ ] Start with the network off: no dialog, no error; Settings ▸ Updates ▸ *Check Now* shows the update window
      within a few seconds with "could not check".
- [ ] Settings ▸ Updates ▸ *Check Now* with the network on: the update window appears in front, on the screen of the
      Skripta window, and says "Skripta is up to date".
- [ ] Drag-reorder in the navigator and in Treatment; Ctrl+Z restores the order.
- [ ] Portable zip: unzip to a folder with spaces and non-ASCII letters (e.g. `C:\Test čćž\`), run, open, save.
- [ ] Mac sample files (LF, no BOM, `samples/*.fountain`, an `.fdx` saved on the Mac): open, save, reopen; line
      endings stay LF; the title page keeps its fields and the blank lines around it.
- [ ] A script on another drive (`D:\`, a USB stick or a network share): open, save in place, Save As back to `C:`.
- [ ] Window titles: `name.fountain - Skripta`, `*name.fountain - Skripta` while edited.
- [ ] Close a dirty untitled window ▸ Save ▸ Cancel in the Save dialog: the window stays open with the text; File ▸
      Exit, same answers: Skripta stays running.

Not on Windows: `--save-all-and-quit` and `node scripts/build.js --install` are macOS only (they stop with a message).
