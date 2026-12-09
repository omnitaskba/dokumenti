# Slova (formerly Tekst) for Windows: test checklist

Build under test: **Slova 1.1.1, Windows x64, UNSIGNED** (built on a Mac with `npm run installer:win`).

- Installer: `dist/Slova-1.1.1-win-x64-setup.exe` (per user, no admin rights)
- Portable: `dist/Slova-1.1.1-win-x64.zip` (unzip, run `Slova\Slova.exe`)

Nothing here was run on Windows before this test. Tick each item, and for each failure note what you saw,
a screenshot, and the main-process output (`[tekst] …` lines; with Playwright: `electronApp.process().stdout/stderr`).

**Rules:** never press **Send** in the report form. No network is expected: Slova cancels every http(s)/ws request
and logs `[tekst] blocked network request <url>`; the update check and diagnostics go to the real server only when
not in a test run (see 9 and 10). Keep the test on a test account or with an isolated profile (below).

## 0. Driving Slova with Playwright

```js
const { _electron } = require('playwright');
const app = await _electron.launch({
  executablePath: 'C:\\Users\\<you>\\AppData\\Local\\Programs\\Slova\\Slova.exe',
  args: ['C:\\test\\Report.docx'],             // optional: a document to open
  env: { ...process.env, TEKST_USER_DATA: 'C:\\test\\profile' }, // optional: isolated settings + single-instance lock
});
const win = await app.firstWindow();
await win.waitForFunction(() => window.__tekst && window.__tekst.isReady());
```

Useful hooks (all already in the app):

- Renderer: `window.__tekst.isReady()`, `.isDirty()`, `.language()`, `.view()` (group, zoom, comments panel, mode,
  spelling), `await .counts()` (words/characters), `.pageState()`, `.command('<cmd>')` (the same commands as the menu).
- Menu items from the main process: `app.evaluate(({ Menu }, id) => Menu.getApplicationMenu().getMenuItemById(id).click(), 'about')`.
  Ids: `new`, `open`, `openRecent`, `close`, `save`, `saveAs`, `exportPdf`, `print`, `settings`, `quit`, `find`,
  `findReplace`, `spelling`, `wordCount`, `pageBreak`, `link`, `about`, `checkForUpdates`, `reportProblem`.
- Window title: `app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => w.getTitle()))`.
- Native message boxes and file dialogs cannot be seen by Playwright. Stub them in the main process first, e.g.
  `app.evaluate(({ dialog }) => { global.__msgs = []; dialog.showMessageBox = async (...a) => { global.__msgs.push(a[a.length - 1]); return { response: 1 }; }; })`
  (`response` = button index: save prompt 0 Save / 1 Don't Save / 2 Cancel), and
  `dialog.showSaveDialog = async () => ({ canceled: false, filePath: 'C:\\test\\out.docx' })`,
  `dialog.showOpenDialog = async () => ({ canceled: false, filePaths: ['C:\\test\\In.docx'] })`.

### Which shortcuts can be tested with synthetic keys

- **Handled in the page** (`win.keyboard.press(...)` works; the menu only displays them):
  Ctrl+B / I / U, Ctrl+Shift+X (strikethrough), Ctrl+L / E / R / J (align), Ctrl+Shift+8 (bullets),
  Ctrl+Shift+7 (numbering), Ctrl+Z (undo), **Ctrl+Y** and Ctrl+Shift+Z (redo), Ctrl+F (find), **Ctrl+H**
  (find and replace), Ctrl+G / Ctrl+Shift+G (next / previous), Ctrl+K (link), Ctrl+Enter (page break),
  Ctrl+= / Ctrl++ (zoom in), Ctrl+- (zoom out), Ctrl+0 (100 %), Esc (closes the find bar / popovers).
- **Menu accelerators only** (handled by the native menu; synthetic page keys may not reach it. Test them by
  pressing the real keys on the real screen, and with Playwright through `getMenuItemById(id).click()`):
  Ctrl+N, Ctrl+O, Ctrl+W, Ctrl+S, Ctrl+Shift+S, Ctrl+Shift+E (Export as PDF), Ctrl+P, Ctrl+, (Settings),
  F11 (full screen), Ctrl+Shift+I (developer tools). Cut/Copy/Paste/Select All are standard edit roles.
- **No Ctrl+Alt shortcuts exist on Windows** (Ctrl+Alt = AltGr on Bosnian/Croatian keyboards).

## 1. Install

- [ ] Run the setup .exe. SmartScreen warns about an unknown publisher (unsigned build): "More info" → "Run anyway".
- [ ] No admin prompt. Slova installs to `%LOCALAPPDATA%\Programs\Slova` (folder name **Slova**, capital S) and starts.
- [ ] Start menu and desktop shortcut "Slova" with the blue page icon; the taskbar groups Slova windows under that icon
      (pin it, then open a second window: same taskbar button).
- [ ] Settings ▸ Apps ▸ Installed apps lists **Slova 1.1.1**, publisher OMNITASK d.o.o. Sarajevo. Registry
      `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\<guid>` has `InstallLocation` = the install folder.
- [ ] Right-click a .docx ▸ Open with: Slova is offered. Word (or the previous default) is **still the default**:
      a double-click on a .docx still opens it as before.
- [ ] Right-click a .doc / .rtf / .odt ▸ Open with: Slova is **not** in the list (Windows may still show it under
      "Choose another app", which is expected).
- [ ] `Slova.exe` ▸ Properties ▸ Details: product Slova, version 1.1.1.0, copyright OMNITASK d.o.o. Sarajevo.

## 2. First window

- [ ] An "Untitled" window opens; title bar `Untitled - Slova`. Menu bar: **File Edit Insert Format View Help**
      (no "Slova" app menu, no Window menu).
- [ ] The look matches the Mac version: indigo accent, icon buttons with tooltips; tooltips show **Ctrl+N, Ctrl+O,
      Ctrl+S, Ctrl+Shift+S, Ctrl+P, Ctrl+Shift+E, Ctrl+,** (not ⌘ glyphs). Find bar tooltips: Ctrl+Shift+G, Ctrl+G,
      **Ctrl+H**, Esc. Status bar zoom: Ctrl+-, Ctrl++, Ctrl+0. Insert group: Page break Ctrl+Enter, Link Ctrl+K.
- [ ] UI font is Segoe UI; no missing glyphs (č ć ž š đ in the Bosnian UI).
- [ ] First run: interface language Bosnian when Windows display language is Bosnian/Croatian/Serbian, else English.
- [ ] A few seconds after start: the one-time diagnostics opt-in prompt (answer No / close; check it is localised).

## 3. Type and format

- [ ] Type a paragraph with `čćžšđ ČĆŽŠĐ`. Title becomes `*Untitled - Slova`.
- [ ] Bosnian keyboard: AltGr characters type into the document and do **not** trigger commands:
      AltGr+F `[`, AltGr+G `]`, AltGr+B `{`, AltGr+N `}`, AltGr+V `@`, AltGr+Q `\`, AltGr+W `|`, AltGr+E `€`.
- [ ] Ctrl+B / I / U, Ctrl+Shift+X, superscript/subscript buttons, alignment Ctrl+L/E/R/J, lists Ctrl+Shift+8 / 7.
- [ ] Ctrl+Z undoes, **Ctrl+Y** and Ctrl+Shift+Z redo.
- [ ] Font picker lists Arial, Courier New, Times New Roman (+ fonts used by the document); text in Calibri,
      Cambria, Arial and Times New Roman renders in those real fonts (Windows has them; on a Mac without Office
      Calibri falls back).
- [ ] Insert: table (grid picker), image (file picker; PNG/JPEG), link (Ctrl+K), page break (Ctrl+Enter),
      horizontal line, date, symbol. Page: A4/Letter, landscape, margins. Review: comment (composer; **Ctrl+Enter**
      submits), Track Changes, accept/reject.
- [ ] Find and replace: Ctrl+F, type, Enter / Shift+Enter, Ctrl+G / Ctrl+Shift+G, Ctrl+H opens the replace row,
      Replace / Replace All, match case, Esc closes.
- [ ] Zoom: Ctrl+=, Ctrl++ (Bosnian "+" key), Ctrl+-, Ctrl+0; status bar 50–200 %.
- [ ] Status bar: page X of Y, word count (hover: characters), Edit ▸ Word Count….

## 4. Save, reopen, round trip

- [ ] Ctrl+S on the untitled document: Save dialog in Documents, name `Untitled.docx`, type "Word Document".
      Save as `Probe čćž.docx`. Title becomes `Probe čćž.docx - Slova` (no `*`).
- [ ] Edit again → `*Probe čćž.docx - Slova`; Ctrl+S saves in place without a dialog; `*` disappears.
- [ ] Ctrl+Shift+S (Save As) to another folder: title shows the new name.
- [ ] Close, reopen through File ▸ Open Recent (the entry is there) and through Explorer (Open with ▸ Slova):
      text, bold/italic, list, table, image, comment, tracked change, page break and landscape setting all came back.
- [ ] Open the saved file in **Microsoft Word** (if available): it opens without a repair prompt; same content.
- [ ] Save into a path with spaces and non-ASCII characters (`C:\Users\<you>\Documents\Mapa š\Izvještaj.docx`).
- [ ] Save while the file is open in Word: a clear error ("The document could not be saved") and the document stays
      dirty (Windows locks open files).

## 5. Open an existing .docx

- [ ] A Word-made .docx with a **table, an image, a header and a footer** (and page numbers): everything shows; the
      header/footer text is on every page; title `<name>.docx - Slova`.
- [ ] Open the same file again (Explorer, other letter case in the path): the existing window comes to the front,
      no second window.
- [ ] Unchanged open → save → the file still opens in Word (fidelity).

## 6. PDF export and print

- [ ] File ▸ Export as PDF… (Ctrl+Shift+E): save dialog proposes `<name>.pdf`; the PDF opens in Edge with the same
      page count, page size (A4/Letter, landscape pages landscape), selectable text, no empty first/last page.
- [ ] File ▸ Print… (Ctrl+P): the Windows print dialog appears (**real screen only**); "Microsoft Print to PDF"
      produces the same pages; Cancel returns to the document without an error.

## 7. Menus

- [ ] File: New, Open…, Open Recent ▸ (Clear Menu), Close, Save, Save As…, Export as PDF…, Print…, **Settings…
      (Ctrl+,)**, **Exit**. A recent file named `R&D.docx` shows an `&` (not an underlined letter).
- [ ] Edit: Undo, Redo (**Ctrl+Y**), Cut/Copy/Paste/Select All, Find…, Find and Replace… (**Ctrl+H**), Find Next,
      Find Previous, Check Spelling While Typing (checkbox), Word Count….
- [ ] Insert, Format, View (Zoom, Toggle Full Screen F11, Toggle Developer Tools).
- [ ] Help: **About Slova**, **Check for Updates…**, separator, **Report a problem or request a feature…**.
- [ ] Alt shows the menu mnemonics; no menu item does nothing.

## 8. Language switch

- [ ] Settings (Ctrl+, or the gear button) ▸ Bosanski: menus (Datoteka …, Pomoć, **Izlaz**), toolbar, tooltips,
      status bar and SuperDoc's toolbar tooltips switch at once; the open document, its `*` and its title stay.
- [ ] Back to English. Restart: the choice was kept (`%APPDATA%\Tekst\settings.json`).

## 9. Settings: Diagnostics and Updates blocks

- [ ] Settings shows the language, spelling, **Updates** block (version 1.1.1, automatic checks switch,
      "Check Now") and **Diagnostics** block (switch, what is sent, delete data). Both localised.
- [ ] Switching diagnostics/updates off and on is kept after a restart.
- [ ] Help ▸ Check for Updates… opens the update window. (Against the real server only if the tester is allowed to;
      on the Windows path an update is installed by downloading the setup .exe, saving every open document like
      `--save-all-and-quit`, quitting and starting the installer: only testable with a newer published release.)

## 10. Report form

- [ ] Help ▸ Report a problem or request a feature… (and the Help tab's Report a problem / Request a feature) opens the report window,
      localised, with the OS shown as Windows. **Never press Send.** Close it.

## 11. About

- [ ] Help ▸ About Slova: version 1.1.1 and a build number (12 digits), copyright, AGPL licence line, source line;
      "Licence" and "Third-party notices" open readable text (from `resources\`). The window has no menu bar.

## 12. .doc / .rtf / .odt refusal

- [ ] `Slova.exe C:\test\Old.doc` (Slova not running): a message **"Slova for Windows opens .docx files only"** (in
      Bosnian: "Aplikacija Slova za Windows otvara samo .docx datoteke") with an explanation; then an empty window. Same for .rtf
      and .odt. The main-process log has `[tekst] not opened (Slova for Windows opens .docx files only): …`.
- [ ] Same with Slova already running (the second start forwards the file; the message appears once).
- [ ] File ▸ Open…: the "Word Documents" filter shows only .docx; choosing "All Files" and a .doc gives the same message.

## 13. Second file opens in the running app

- [ ] With Slova running, double-click / Open with another .docx (or run `Slova.exe D:\b.docx`): it opens as a new
      window **in the same process** (Task Manager: one Slova app group), title `b.docx - Slova`; no second app.
- [ ] Minimise Slova, open the same file again from Explorer: the window is restored and comes to the front
      (**real screen**: Windows may only flash the taskbar button instead of stealing focus).
- [ ] `Slova.exe --save-all-and-quit --result C:\test\r.json` while documents are dirty (one saved .docx, one untitled):
      the running Slova saves without dialogs (untitled → `Documents\Untitled <date time>.docx`), writes the JSON
      (`saved`, `open`, `errors: []`) and quits; the command exits 0. With nothing running it exits 0 with empty lists.

## 14. Spelling

Decision: on Windows Electron uses Hunspell dictionaries, which it would download from Google's CDN. Slova never
contacts the network, so the download is pointed at a closed local port and fails at once.

- [ ] Type `Ovo je tset rečenica` / `This is a tset`. Record what happens:
      **expected: no underline** (no dictionary) and the right-click menu shows only Cut / Copy / Paste, with
      `[tekst] no spelling dictionary for <lang> (Slova does not download dictionaries)` in the log. If words ARE
      underlined, note it (the Windows spell checker answered) and check that suggestions replace the word.
- [ ] No request to `redirector.gvt1.com` / `*.googleusercontent.com` / any external host (Resource Monitor ▸ Network,
      or a proxy). The log may show `[tekst] blocked network request http://127.0.0.1:9/…` which is fine.
- [ ] Turning spelling off/on (Edit menu or Review ▸ Spelling) works without errors.

## 15. Quit prompt

- [ ] Dirty document, click X: "Do you want to save the changes you made to “…”?" Save / Don't Save / Cancel all
      behave (Cancel keeps the window; Save on an untitled document shows the Save dialog).
- [ ] Closing the **last** window quits Slova (no process left in Task Manager).
- [ ] File ▸ Exit with two dirty windows: one prompt per window; Cancel on any stops the exit.

## 16. Uninstall

- [ ] Settings ▸ Apps ▸ Slova ▸ Uninstall: no admin prompt; the install folder, shortcuts and the Uninstall entry are
      gone; "Open with" no longer lists Slova for .docx; the .docx default app is unchanged.
- [ ] `%APPDATA%\Tekst\settings.json` is kept (by design; the settings folder keeps the app's old name).
- [ ] Reinstall over an existing install (run the setup again): it installs to the same `...\Programs\Slova` folder.

## 17. Upgrade from Tekst 1.0.6

Machines: one with PowerShell and one with PowerShell blocked. Settings stay in `%APPDATA%\Tekst` (the folder keeps
the old name on purpose); the appId `app.omnitask.Tekst` is unchanged, so the new setup replaces the old install.

**First, automated (mandatory before publishing, see RELEASING.md "Windows installer check"):** from the Mac, with the
setup.exe built there, the three silent runs below must each end in `setup exit code 0` and `0 failed`. They check over
ssh everything in this section that needs no desktop (folders, uninstall entry, ProgID, "Open with", RegisteredApplications,
shortcuts, Tekst leftovers, settings byte-identical, no `%APPDATA%\Slova`) and leave Tekst 1.0.6 installed again:

```sh
S=tekst/dist/Slova-1.1.1-win-x64-setup.exe
node dokumenti-ui/scripts/win-installer-check.js --app tekst --mode fresh   --setup $S
node dokumenti-ui/scripts/win-installer-check.js --app tekst --mode upgrade --setup $S --uninstall-first --baseline-release tekst-v1.0.6
node dokumenti-ui/scripts/win-installer-check.js --app tekst --mode reinstall --setup $S --restore-release tekst-v1.0.6
```

Slova 1.1.0's published setup.exe failed exactly here (exit code 2 after 30 s, nothing installed: it always saw
Tekst.exe as running); it had never been run on Windows. The items below are the desktop part.

- [ ] Install `Tekst-1.0.6-win-x64-setup.exe` and set up: language bs, an opted-in diagnostics choice, recent files,
      Tekst set as the .docx default in Settings ▸ Default apps, pinned to the taskbar and Start; on one machine delete
      the desktop shortcut.
- [ ] Run `Slova-1.1.1-win-x64-setup.exe` by hand **while Tekst is open with an unsaved document**: the banner says it
      is waiting, then the usual prompt to close the app. Again after quitting Tekst.
- [ ] Once end to end: Tekst 1.0.6's Help ▸ Check for Updates… against a stub (`DOKUMENTI_SERVER`) offering 1.1.1.
- [ ] Settings ▸ Apps lists one **Slova** and no Tekst. `%LOCALAPPDATA%\Programs\Tekst` is gone,
      `%LOCALAPPDATA%\Programs\Slova\Slova.exe` exists.
- [ ] Start shows Slova; the desktop shortcut is there only if it was before. The taskbar pin starts Slova.
- [ ] Double-clicking a .docx opens Slova (the default survived: ProgID `Tekst.docx` kept). "Open with" lists Slova
      once and no Tekst.
- [ ] `%APPDATA%\Tekst\settings.json` unchanged: language, recent files, opt-ins intact; About says 1.1.1.
- [ ] Rollback: installing Tekst 1.0.6 over Slova works and reads the same settings.

## Only checkable on the real screen

Print dialog; SmartScreen; Explorer "Open with" lists and the default-app check; focus/foreground behaviour when a
second file arrives; taskbar grouping and pinning; real menu accelerators typed on the keyboard (Ctrl+S, Ctrl+P, …);
AltGr typing on a Bosnian/Croatian keyboard layout; font rendering and HiDPI scaling (125 %, 150 %); dark/light title bar.
