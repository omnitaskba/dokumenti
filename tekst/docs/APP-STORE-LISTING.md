# Mac App Store listing: Slova

What is set in App Store Connect (app Apple ID 6849057445, bundle id `app.omnitask.Tekst`, SKU `slova-mac`, version 1.1.1, build 202612180919),
through the App Store Connect API, as for XML Prikaz (`xmlviewer/docs/APP-STORE-LISTING.md`). Keep it in step with
`README.md` and the Microsoft Store text in `../dokumenti-ui/docs/STORE-LISTING.md`. The texts mention no other
platform, store or price.

**Status:** Slova 1.1.1, build 202612180919 submitted for review on 2026-12-21 (reviewSubmission `50e9e4a0-a3f2-4683-9bb9-66c21e859767`, WAITING_FOR_REVIEW, release after approval); by-hand sandbox test of the Mac App Store copy passed on 2026-12-21 (Open, Save in place, Save As, Print dialog, Open Recent after a restart; Insert ▸ Image); not tested by hand: a file dropped from the Finder.

The App Store name is **Slova: Word Processor** (plain "Slova" was taken); the app itself is called Slova. The Croatian
(Bosnian) name is **Slova: obrada teksta**.

Apple has no Bosnian App Store language: the Bosnian text is set as **Croatian (hr)**, and its links use `?lang=bs`.
"What's New" cannot be set on a first version.

## Common

| Field | Value |
| --- | --- |
| Primary category | Productivity (matches Info.plist `public.app-category.productivity` and the other Dokumenti apps) |
| Secondary category | Business (letters, reports and contracts from the office) |
| Copyright | 2026 OMNITASK d.o.o. Sarajevo |
| Content rights | Does not contain, show or access third-party content |
| Age rating | Every question "None" / "No" (4+): no ads, messaging, user-generated content, unrestricted web access, age assurance, parental controls, gambling, loot boxes, health topics, social media or shared location |
| Price | Free (base territory United States, price point 0.0) |
| Availability | All territories except **China mainland** (175 listed, CHN `available: false`), and new territories automatically; with China mainland included, submission is blocked by two compliance forms (RELEASING.md → "Mac App Store" → "Submitting") |
| Export compliance | `ITSAppUsesNonExemptEncryption` = false in Info.plist |
| Screenshots | 2560×1600 PNG, 4 per language: `docs/appstore/en/` (en-US) and `docs/appstore/bs/` (hr) |

The screenshots come from the app itself (its `--store-shots` mode, `src/main/store-shots.js`), with made-up data
only (from `tekst/`):

```sh
node scripts/make-demo-files.js <dir>
node scripts/bundle.js
TEKST_STORE_SHOTS_DIR=<out> TEKST_STORE_SHOTS_SIZE=1280x800 TEKST_STORE_SHOTS_OUT=2560x1600 \
  node_modules/electron/dist/Electron.app/Contents/MacOS/Electron . --store-shots <dir>/garden-plan.docx <dir>/plan-baste.docx
```

- `1-document`: Type tab with the formatting controls, a made-up community-garden plan with title, headings, a list and a table
- `2-table`: Insert tab, the table and a chart image
- `3-review`: Review tab, comments panel with two comments and a tracked change
- `4-page`: Page tab (paper size, orientation, margins), the whole page at 60 % with footer and page number

Comment authors are made up and the account name is replaced by "Demo" in this mode. In the Bosnian `3-review` and `4-page` the comment cards' badge, date and tracked-change sentence stay English: that is SuperDoc's own text (README, "Known limitations"). Slova has no dark appearance, so there is no dark shot.

## App Review information

| Field | Value |
| --- | --- |
| Sign-in required | No (`demoAccountRequired: false`) |
| Contact | the same contact as XML Prikaz (copied through the API; not repeated here) |

**Notes:**

Slova is a word processor for .docx files (shown as "Slova" in the app; the store name is "Slova: Word Processor"). No account or sign-in is needed; it works offline. To test: File > New, or File > Open any .docx (.doc, .rtf and .odt are converted and saved as a new .docx); type and format text from the Type tab, insert a table or an image from Insert, add a comment or turn on Track Changes from Review, then File > Save and File > Export as PDF. Diagnostics are off unless the user opts in on the one-time notice or in Settings. Help > Report a problem sends a report only when the user submits it.

## App Privacy (set in the App Store Connect web page; there is no API for it)

Updated 23 December 2026 (offer to send a detailed error report): no change to the answers below (the same data types, purposes, not linked, no tracking); only the descriptions grew. With diagnostics off, a sent error report carries no install ID.

Data is collected only if the user opts in (diagnostics) or chooses to send a report; none of it is linked to the
user's identity or used for tracking. Same answers as XML Prikaz: the diagnostics and report code is the shared
`dokumenti-ui/support/` (byte-identical copies in `src/main/generated/`), and the app makes no other network request (SuperDoc's telemetry is switched off and the main process cancels every request from the page).

"Do you or your third-party partners collect data from this app?" **Yes**. Then:

| Data type | What exactly | Purposes | Linked to the user | Tracking |
| --- | --- | --- | --- | --- |
| Diagnostics → Crash Data | error kind, message and stack trace, folder paths, file names, web and e-mail addresses, long numbers and quoted text removed; with an error, structural facts about the document and a failed file (counts of element types, format, size bucket, the program and version that created the file; never content, names or values) (opt-in diagnostics); and, only when the user presses Send report on the offer the app shows after something went wrong (diagnostics on or off), a detailed report of that one error: the same, with the last ~150 action names, the app's recent error and warning log lines (scrubbed the same way), the structure around the cursor or of a failed file (element, part and node type names from the published file formats, counts and text lengths; never text, values or names the user wrote) | Analytics, App Functionality | No | No |
| Diagnostics → Other Diagnostic Data | app name, version and build, OS and version, processor type, app language, install channel, Electron/Chromium version, system language, window count, uptime and memory buckets (opt-in diagnostics; the OS, app version and language also go with a problem report); in a detailed error report the user chose to send, also graphics feature status, display count and scale factors and the app's settings as on/off values and choices (never recent files or paths) | Analytics, App Functionality | No | No |
| Usage Data → Product Interaction | that the app started that day, counters per command, file opens and saves by format, success, error category and size bucket; with an error, the names of the last ~30 actions before it (commands, non-text keys such as Backspace, dialogs; never typed text) (opt-in diagnostics) | Analytics | No | No |
| Identifiers → Device ID | the random install ID the app makes itself (resettable, not a hardware or advertising ID; opt-in diagnostics) (a detailed error report the user sends carries it only while diagnostics are on) | Analytics | No | No |
| User Content → Customer Support | title and description of a "Report a problem" message, only when the user sends one; it becomes a public GitHub issue. Also the optional “What were you doing?” note of a detailed error report, only when the user writes one and presses Send report (file names, paths, e-mail and web addresses and long numbers removed; kept on our server for 90 days, never published) | App Functionality | No | No |

Not collected: contact info, location, contacts, files' contents, browsing or search history, purchases, financial,
health, sensitive info, user ID, advertising data. No third-party SDKs.

## English (en-US, primary)

| Field | Value |
| --- | --- |
| Name | Slova: Word Processor |
| Subtitle (≤ 30) | Edit .docx documents offline |
| Privacy policy URL | https://dokumenti.omnitask.ba/privacy |
| Support URL | https://dokumenti.omnitask.ba |
| Marketing URL | https://dokumenti.omnitask.ba |
| Keywords (≤ 100) | docx,document,writer,text editor,doc,rtf,odt,comments,track changes,pdf,letter,office,writing |

**Promotional text** (≤ 170):

Open, edit and save .docx documents: styles, tables, images, comments and tracked changes, print and PDF. The parts you do not change stay as they were.

**Description:**

Slova is a simple word processor with one job: open, edit and save Microsoft Word documents (.docx). It edits the .docx file itself, so the parts of a document you do not change come back out as they were.

Write and format text with styles, fonts, colours, lists and tables; insert images, links and page breaks; set the paper size and margins; review with comments and tracked changes; check spelling with the system's checker; then print or export a PDF.

Slova works without an internet connection and needs no account. It is open source (GNU AGPL v3), built on the SuperDoc editor, made by OMNITASK d.o.o. Sarajevo. The interface is in English and Bosnian.

Before you rely on it:
- .doc, .rtf and .odt files open through the system's converter and are saved as a new .docx; tables and list numbering in them may not come through.
- Complex documents (text boxes, embedded charts, unusual layouts) may look different than in Word. Keep a copy of important files until you have checked the result.
- Dates are inserted as plain text.

Features:
- Open, edit and save documents (.docx); open .doc, .rtf and .odt
- Styles, fonts, sizes, bold, italic, underline, colours, alignment, line and paragraph spacing, lists
- Tables, images, text boxes, page numbers, links, page breaks and symbols
- Paper size (A4, Letter), orientation and margins
- Comments and track changes: accept or reject one change or all
- Spelling, find and replace, word count and zoom
- Print and export as PDF
- Interface in English and Bosnian
- Works offline, no account

## Bosanski (set as Croatian, hr)

| Field | Value |
| --- | --- |
| Name | Slova: obrada teksta |
| Subtitle (≤ 30) | Uređivanje .docx dokumenata |
| Privacy policy URL | https://dokumenti.omnitask.ba/privacy?lang=bs |
| Support URL | https://dokumenti.omnitask.ba/?lang=bs |
| Marketing URL | https://dokumenti.omnitask.ba/?lang=bs |
| Keywords (≤ 100) | docx,dokument,tekst,uređivač teksta,doc,rtf,odt,komentari,praćenje izmjena,pdf,pismo,kancelarija |

**Promotional text** (≤ 170):

Otvarajte, uređujte i spremajte .docx dokumente: stilovi, tabele, slike, komentari i praćenje izmjena, štampanje i PDF. Ono što ne mijenjate ostaje kako je bilo.

**Description:**

Aplikacija Slova je jednostavan program za obradu teksta s jednim zadatkom: da otvori, uredi i spremi Microsoft Word dokumente (.docx). Uređuje samu .docx datoteku, pa dijelovi dokumenta koje ne mijenjate ostaju kakvi su bili.

Pišite i formatirajte tekst stilovima, fontovima, bojama, listama i tabelama; umećite slike, linkove i prijelome stranice; podesite veličinu papira i margine; pregledajte dokument s komentarima i praćenjem izmjena; provjerite pravopis sistemskom provjerom; zatim ga odštampajte ili izvezite u PDF.

Aplikacija Slova radi bez interneta i ne traži nalog. Otvorenog je koda (GNU AGPL v3), zasnovana na uređivaču SuperDoc, a napravio ju je OMNITASK d.o.o. Sarajevo. Interfejs je na bosanskom i engleskom jeziku.

Prije nego što se oslonite na nju:
- Datoteke .doc, .rtf i .odt otvaraju se preko sistemskog pretvarača i spremaju kao nova .docx datoteka; tabele i numeracija lista iz njih se možda neće prenijeti.
- Složeni dokumenti (okviri s tekstom, ugrađeni grafikoni, neobičan raspored) mogu izgledati drugačije nego u Wordu. Sačuvajte kopiju važnih datoteka dok ne provjerite rezultat.
- Datumi se umeću kao običan tekst.

Funkcije:
- Otvaranje, uređivanje i spremanje dokumenata (.docx); otvaranje .doc, .rtf i .odt
- Stilovi, fontovi, veličine, podebljano, kurziv, podvučeno, boje, poravnanje, prored i razmak pasusa, liste
- Tabele, slike, okviri s tekstom, brojevi stranica, linkovi, prijelomi stranice i simboli
- Veličina papira (A4, Letter), orijentacija i margine
- Komentari i praćenje izmjena: prihvatanje ili odbijanje jedne ili svih izmjena
- Provjera pravopisa, pronalaženje i zamjena, broj riječi i zumiranje
- Štampanje i izvoz u PDF
- Interfejs na bosanskom i engleskom jeziku
- Radi bez interneta, bez naloga
