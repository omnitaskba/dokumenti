# Mac App Store listing: Skripta

What is set in App Store Connect (app Apple ID 6849051601, bundle id `app.omnitask.Skripta`, SKU `skripta-mac`, version 1.1.4, build 202612211102),
through the App Store Connect API, as for XML Prikaz (`xmlviewer/docs/APP-STORE-LISTING.md`). Keep it in step with
`README.md` and the Microsoft Store text in `../dokumenti-ui/docs/STORE-LISTING.md`. The texts mention no other
platform, store or price.

**Status:** Skripta 1.1.4, build 202612211102 submitted for review on 2026-12-21 (reviewSubmission `e28bc676-ae6a-42f9-b032-725eb8912cb4`, WAITING_FOR_REVIEW, release after approval); by-hand sandbox test of the Mac App Store copy passed on 2026-12-21 (Open, Save in place, Save As, Print dialog, Open Recent after a restart; a real AI request); not tested by hand: a file dropped from the Finder.

Apple has no Bosnian App Store language: the Bosnian text is set as **Croatian (hr)**, and its links use `?lang=bs`.
"What's New" cannot be set on a first version.

## Common

| Field | Value |
| --- | --- |
| Primary category | Productivity (matches Info.plist `public.app-category.productivity` and the other Dokumenti apps) |
| Secondary category | Entertainment (screenplays for film and television) |
| Copyright | 2026 OMNITASK d.o.o. Sarajevo |
| Content rights | Does not contain, show or access third-party content |
| Age rating | Every question "None" / "No" (4+): no ads, messaging, user-generated content, unrestricted web access, age assurance, parental controls, gambling, loot boxes, health topics, social media or shared location |
| Price | Free (base territory United States, price point 0.0) |
| Availability | All territories except **China mainland** (175 listed, CHN `available: false`), and new territories automatically; with China mainland included, submission is blocked by two compliance forms (RELEASING.md → "Mac App Store" → "Submitting") |
| Export compliance | `ITSAppUsesNonExemptEncryption` = false in Info.plist |
| Screenshots | 2560×1600 PNG, 4 per language: `docs/appstore/en/` (en-US) and `docs/appstore/bs/` (hr) |

The screenshots come from the app itself (its `--store-shots` mode, `src/main/store-shots.js`), with made-up data
only (from `skripta/`):

```sh
node scripts/bundle.js
SKRIPTA_STORE_SHOTS_DIR=<out> SKRIPTA_STORE_SHOTS_SIZE=1280x800 SKRIPTA_STORE_SHOTS_OUT=2560x1600 \
  node_modules/electron/dist/Electron.app/Contents/MacOS/Electron . --store-shots samples/lonely-bot.fountain sample.fountain
```

- `1-script`: the first page in the standard layout with the Scenes panel (number, length, summary per scene)
- `2-treatment`: the Treatment view: one card per scene with heading, length and summary (the AI buttons are visible, never clicked)
- `3-characters`: the Characters list and dual dialogue on the page
- `4-statistics`: the Statistics dialog (pages, scenes, words, running time, per character)

The demo scripts are the made-up samples in the repo (English `samples/lonely-bot.fountain`, Bosnian `sample.fountain`); their scene summaries are in the files, so the run makes no AI request. Skripta has no dark appearance, so there is no dark shot.

## App Review information

| Field | Value |
| --- | --- |
| Sign-in required | No (`demoAccountRequired: false`) |
| Contact | the same contact as XML Prikaz (copied through the API; not repeated here) |

**Notes:**

Skripta is a screenwriting editor (Fountain files, Final Draft .fdx import and export). No account or sign-in is needed. To test: File > New, type a scene heading such as INT. KITCHEN - DAY, press Enter for action, Tab for a character, Enter for dialogue; File > Save writes a .fountain file; File > Export as PDF. The Treatment tab shows one card per scene with its summary.

AI scene summaries are OFF by default and are the only feature that uses the network (besides opt-in diagnostics and Help > Report a problem). To try them: Treatment tab > "Suggest summary" on a scene card (or "Suggest scene summaries"). The first time, Skripta asks for consent (Enable / Cancel) and says what is sent and to whom: the scene heading and text and a short sample of the script's action and dialogue go to the Dokumenti AI service (run by OMNITASK on Cloudflare), where Anthropic's Claude writes the summary; the service does not store the scene text or the sample, and the app says that Anthropic may keep them for a limited time under its terms (privacy policy: https://dokumenti.omnitask.ba/privacy). A random AI identifier, separate from everything else, counts a daily free limit. Settings > AI suggestions turns the feature off again at any time. No AI request is made before the user enables it.

## App Privacy (set in the App Store Connect web page; there is no API for it)

Updated 23 December 2026 (offer to send a detailed error report): no change to the answers below (the same data types, purposes, not linked, no tracking); only the descriptions grew. With diagnostics off, a sent error report carries no install ID.

Data is collected only if the user opts in (diagnostics), chooses to send a report, or turns on AI summaries and asks
for one; none of it is linked to the user's identity or used for tracking.

"Do you or your third-party partners collect data from this app?" **Yes**. Then:

| Data type | What exactly | Purposes | Linked to the user | Tracking |
| --- | --- | --- | --- | --- |
| Diagnostics → Crash Data | error kind, message and stack trace, folder paths, file names, web and e-mail addresses, long numbers and quoted text removed; with an error, structural facts about the document and a failed file (counts of element types, format, size bucket, the program and version that created the file; never content, names or values) (opt-in diagnostics); and, only when the user presses Send report on the offer the app shows after something went wrong (diagnostics on or off), a detailed report of that one error: the same, with the last ~150 action names, the app's recent error and warning log lines (scrubbed the same way), the structure around the cursor or of a failed file (element, part and node type names from the published file formats, counts and text lengths; never text, values or names the user wrote) | Analytics, App Functionality | No | No |
| Diagnostics → Other Diagnostic Data | app name, version and build, OS and version, processor type, app language, install channel, Electron/Chromium version, system language, window count, uptime and memory buckets (opt-in diagnostics; the OS, app version and language also go with a problem report); in a detailed error report the user chose to send, also graphics feature status, display count and scale factors and the app's settings as on/off values and choices (never recent files or paths) | Analytics, App Functionality | No | No |
| Usage Data → Product Interaction | that the app started that day, counters per command, file opens and saves by format, success, error category and size bucket; with an error, the names of the last ~30 actions before it (commands, non-text keys such as Backspace, dialogs; never typed text) (opt-in diagnostics) | Analytics | No | No |
| Identifiers → Device ID | the random install ID the app makes itself for opt-in diagnostics, and a second random ID made only for AI summaries when the user turns them on (resettable, not a hardware or advertising ID; the AI service keeps only a salted hash of it for the daily free limit, deleted after a day or two) (a detailed error report the user sends carries it only while diagnostics are on) | Analytics, App Functionality | No | No |
| User Content → Customer Support | title and description of a "Report a problem" message, only when the user sends one; it becomes a public GitHub issue. Also the optional “What were you doing?” note of a detailed error report, only when the user writes one and presses Send report (file names, paths, e-mail and web addresses and long numbers removed; kept on our server for 90 days, never published) | App Functionality | No | No |
| User Content → Other User Content | the scene heading and text, and a short sample (the first 1,200 characters) of the script's action and dialogue, sent for an AI scene summary only after the user has turned AI summaries on and asks for one | App Functionality | No | No |

Not collected: contact info, location, contacts, files' contents other than the AI request above, browsing or search
history, purchases, financial, health, sensitive info, user ID, advertising data. No third-party SDKs. The IP address
reaches the AI service; it keeps only a salted hash for the per-client daily limit and the burst limit, and Apple has no
data type for an IP address used only for that (it is not used for location).

**Why the AI request is declared (Apple: "collect" = transmitted off the device so that you and/or your third-party
partners can access it longer than needed to service the request in real time).** What the app sends is in
`src/main/ai.js` (`body()`: app, appVersion, installId, locale, scene heading and text, scriptSample). The Dokumenti AI
service (`../ai-relay/`, a Cloudflare Worker run by OMNITASK) stores none of the text: its D1 tables
(`migrations/0001_init.sql`) hold daily counters and salted SHA-256 hashes of the IP and the AI install ID, its logs
carry only status lines (`src/core.js`, README "Privacy"). On that side alone the text would not count as collected.
But the service passes the heading, text and sample to Anthropic's Claude API, and Anthropic is a third-party partner
in Apple's sense: under its commercial API terms it keeps API inputs and outputs for a limited time (for abuse and
safety review), longer than the one request, and nothing in this repo documents a zero-data-retention arrangement with Anthropic. So the text is declared
as **User Content → Other User Content** (it is the user's own writing; none of the other user-content types fits),
purpose **App Functionality** only (it is used to write the summary the user asked for, not for analytics or to
improve a product of ours), **not linked** (no account, name or contact goes with it; the AI install ID and the IP are
not sent to Anthropic) and **not used for tracking**. Apple's optional-disclosure exception does not apply: AI summaries
are a regular, repeatable feature, not an infrequent one-off submission. The AI install ID is a second random,
resettable identifier, kept only as a salted hash for the daily limit: it adds the purpose App Functionality to
Identifiers → Device ID. App version and language reach the service but are not stored, so they add nothing.

## English (en-US, primary)

| Field | Value |
| --- | --- |
| Name | Skripta |
| Subtitle (≤ 30) | Screenwriting, Fountain & FDX |
| Privacy policy URL | https://dokumenti.omnitask.ba/privacy |
| Support URL | https://dokumenti.omnitask.ba |
| Marketing URL | https://dokumenti.omnitask.ba |
| Keywords (≤ 100) | screenplay,screenwriting,script,fountain,fdx,film,movie,treatment,writer,scene,tv,story,draft |

**Promotional text** (≤ 170):

Write screenplays in the standard layout, page by page. Scenes panel, treatment view, Fountain files, .fdx import and export, PDF. Optional AI scene summaries.

**Description:**

Skripta is a simple screenwriting app. You write; it keeps the screenplay in the standard layout (Courier Prime 12 pt, the usual margins and indents) and shows it page by page, as it will print.

Enter and Tab move between scene headings, action, characters, parentheticals, dialogue and transitions the way screenwriters expect, and character names, locations and transitions are completed as you type. The Scenes panel lists every scene with its length; drag scenes to reorder them. Add a summary to each scene and see the whole story as a treatment, which you can also export as a PDF.

Scripts are saved as Fountain, a plain-text screenplay format. Skripta imports and exports Final Draft (.fdx) files, exports a PDF and prints. It needs no account. It is open source (GNU GPL v3), made by OMNITASK d.o.o. Sarajevo. The interface is in English and Bosnian.

AI scene summaries (optional, off until you turn them on): Skripta can suggest a summary for a scene, or for every scene without one. Before the first suggestion it asks you. Each suggestion sends that scene's heading and text and a short sample of the script's action and dialogue to the Dokumenti AI service, where Anthropic's Claude writes the summary; the service does not store the scene text or the sample. A daily free limit applies. Everything else works without an internet connection.

Before you rely on it:
- Final Draft (.fdx) import and export follow the published file structure, but the files have not been checked in Final Draft itself. Sections, stray synopses and notes are not written to .fdx (scene summaries are).
- Fountain files must be UTF-8; files in other encodings are refused rather than shown garbled.

Features:
- Screenplays in the standard layout, page by page, on Letter or A4
- Open and save Fountain (.fountain); import and export Final Draft (.fdx)
- Enter and Tab flow between elements, and autocomplete for characters, locations and transitions
- Scenes panel with scene lengths, drag to reorder, and a characters list
- Scene summaries, a treatment view and treatment PDF; optional AI suggestions
- Title page, dual dialogue, scene numbers, (MORE) and (CONT'D)
- Spelling, find and replace, rename a character, statistics
- Export as PDF and print
- Interface in English and Bosnian

## Bosanski (set as Croatian, hr)

| Field | Value |
| --- | --- |
| Name | Skripta |
| Subtitle (≤ 30) | Pisanje scenarija, Fountain |
| Privacy policy URL | https://dokumenti.omnitask.ba/privacy?lang=bs |
| Support URL | https://dokumenti.omnitask.ba/?lang=bs |
| Marketing URL | https://dokumenti.omnitask.ba/?lang=bs |
| Keywords (≤ 100) | scenarij,scenario,pisanje scenarija,fountain,fdx,film,treatment,scena,serija,priča,pisac,skripta |

**Promotional text** (≤ 170):

Pišite scenarije u standardnom formatu, stranicu po stranicu. Panel Scene, prikaz Treatmenta, Fountain datoteke, uvoz i izvoz .fdx, PDF. AI Treatment scena po želji.

**Description:**

Skripta je jednostavna aplikacija za pisanje scenarija. Vi pišete, a ona drži scenarij u standardnom formatu (Courier Prime 12 pt, uobičajene margine i uvlake) i prikazuje ga stranicu po stranicu, onako kako će biti odštampan.

Enter i Tab vode od zaglavlja scene do akcije, likova, uputa uz dijalog, dijaloga i prijelaza onako kako scenaristi očekuju, a imena likova, lokacije i prijelazi se dopunjuju dok pišete. Panel Scene prikazuje svaku scenu s njenom dužinom; scene možete prevući na drugo mjesto. Svakoj sceni dodajte Treatment i pogledajte cijelu priču kao Treatment, koji možete izvesti i u PDF.

Scenariji se spremaju u formatu Fountain, običnom tekstualnom formatu za scenarije. Skripta uvozi i izvozi Final Draft (.fdx) datoteke, izvozi PDF i štampa. Ne traži nalog. Otvorenog je koda (GNU GPL v3), a napravio ju je OMNITASK d.o.o. Sarajevo. Interfejs je na bosanskom i engleskom jeziku.

AI Treatment scena (po želji, isključeno dok ga ne uključite): Skripta može predložiti Treatment za jednu scenu ili za sve scene koje ga nemaju. Prije prvog prijedloga pita vas. Svaki prijedlog šalje zaglavlje i tekst te scene i kratak uzorak radnje i dijaloga iz scenarija Dokumenti AI servisu, gdje Treatment piše Claude kompanije Anthropic; servis ne čuva tekst scene ni uzorak. Važi dnevno besplatno ograničenje. Sve ostalo radi bez interneta.

Prije nego što se oslonite na nju:
- Uvoz i izvoz Final Draft (.fdx) datoteka prate objavljenu strukturu formata, ali datoteke nisu provjerene u samom programu Final Draft. Sekcije, samostalni sažeci i bilješke se ne upisuju u .fdx (Treatment scena se upisuje).
- Fountain datoteke moraju biti u UTF-8 kodiranju; datoteke u drugim kodiranjima se odbijaju umjesto da se prikažu iskrivljeno.

Funkcije:
- Scenariji u standardnom formatu, stranicu po stranicu, na papiru Letter ili A4
- Otvaranje i spremanje Fountain datoteka (.fountain); uvoz i izvoz Final Draft (.fdx)
- Enter i Tab između elemenata scenarija i dopunjavanje likova, lokacija i prijelaza
- Panel Scene s dužinom scena i premještanjem prevlačenjem, te spisak likova
- Treatment scena, prikaz Treatmenta i Treatment u PDF-u; AI prijedlozi po želji
- Naslovna stranica, dvostruki dijalog, brojevi scena, (MORE) i (CONT'D)
- Provjera pravopisa, pronalaženje i zamjena, preimenovanje lika, statistika
- Izvoz u PDF i štampanje
- Interfejs na bosanskom i engleskom jeziku
