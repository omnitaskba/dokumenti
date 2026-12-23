# Mac App Store listing: Tabele

What is set in App Store Connect (app Apple ID 6849051172, bundle id `app.omnitask.Tabele`, SKU `tabele-mac`, version 1.0.8, build 202612231144),
through the App Store Connect API, as for XML Prikaz (`xmlviewer/docs/APP-STORE-LISTING.md`). Keep it in step with
`README.md` and the Microsoft Store text in `../dokumenti-ui/docs/STORE-LISTING.md`. The texts mention no other
platform, store or price.

**Status:** Tabele 1.0.8, build 202612231144 submitted for review on 2026-12-23 (reviewSubmission `69ad443b-d8ee-4260-8b89-535b21fc22b6`, WAITING_FOR_REVIEW, release after approval). It replaced 1.0.7 (build 202612180916, reviewSubmission `4778c47d-c2e7-4ecd-a4b8-bd58d719c51f`), which was still waiting and was cancelled the same day; the same version record was renamed 1.0.8 and given the new build. The sandbox test copy's automated smoke passed on 2026-12-23 (open through the Finder grant, Save in place, Export as PDF); the by-hand sandbox test of 2026-12-21 (Open, Save in place, Save As, Print dialog, Open Recent after a restart) was not repeated for 1.0.8; not tested by hand: a file dropped from the Finder.

Apple has no Bosnian App Store language: the Bosnian text is set as **Croatian (hr)**, and its links use `?lang=bs`.
"What's New" cannot be set on a first version.

## Common

| Field | Value |
| --- | --- |
| Primary category | Productivity (matches Info.plist `public.app-category.productivity` and the other Dokumenti apps) |
| Secondary category | Business (budgets, lists and reports from the office) |
| Copyright | 2026 OMNITASK d.o.o. Sarajevo |
| Content rights | Does not contain, show or access third-party content |
| Age rating | Every question "None" / "No" (4+): no ads, messaging, user-generated content, unrestricted web access, age assurance, parental controls, gambling, loot boxes, health topics, social media or shared location |
| Price | Free (base territory United States, price point 0.0) |
| Availability | All territories except **China mainland** (175 listed, CHN `available: false`), and new territories automatically; with China mainland included, submission is blocked by two compliance forms (RELEASING.md → "Mac App Store" → "Submitting") |
| Export compliance | `ITSAppUsesNonExemptEncryption` = false in Info.plist |
| Screenshots | 2560×1600 PNG, 4 per language: `docs/appstore/en/` (en-US) and `docs/appstore/bs/` (hr) |

The screenshots come from the app itself (its `--store-shots` mode, `src/main/store-shots.js`), with made-up data
only (from `tabele/`):

```sh
TABELE_STORE_SHOTS_DIR=<out> TABELE_STORE_SHOTS_SIZE=1280x800 TABELE_STORE_SHOTS_OUT=2560x1600 \
  node_modules/electron/dist/Electron.app/Contents/MacOS/Electron . --store-shots
```

- `1-sales`: Home tab, a made-up sales table (12 products, Q1–Q4, total and share; € in English, KM in Bosnian), a range selected so the status bar shows Average, Count and Sum
- `2-formula`: a formula being typed (`=AVER`) with the function suggestions
- `3-freeze`: View tab with the Freeze panes menu open, the total cell's `=SUM(G4:G15)` in the formula bar
- `4-filter`: Data tab with the filter on and the Category filter open

The mode builds the demo workbook itself in a temporary folder (no input files) and turns the quick options bar off. The window's content is 1280×800, captured at 2x on Retina. Tabele has no dark appearance, so there is no dark shot.

## App Review information

| Field | Value |
| --- | --- |
| Sign-in required | No (`demoAccountRequired: false`) |
| Contact | the same contact as XML Prikaz (copied through the API; not repeated here) |

**Notes:**

Tabele is a spreadsheet editor for .xlsx files. No account or sign-in is needed; it works offline. To test: File > New, or File > Open any .xlsx, .xls or .csv file; type numbers and a formula such as =SUM(A1:A3), format cells from the Home tab, sort or filter from the Data tab, then File > Save and File > Export as PDF. Diagnostics are off unless the user opts in on the one-time notice or in Settings. Help > Report a problem sends a report only when the user submits it.

## App Privacy (set in the App Store Connect web page; there is no API for it)

Updated 23 December 2026 (offer to send a detailed error report): no change to the answers below (the same data types, purposes, not linked, no tracking); only the descriptions grew. With diagnostics off, a sent error report carries no install ID.

Data is collected only if the user opts in (diagnostics) or chooses to send a report; none of it is linked to the
user's identity or used for tracking. Same answers as XML Prikaz: the diagnostics and report code is the shared
`dokumenti-ui/support/` (byte-identical copies in `src/main/generated/`), and the app makes no other network request.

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
| Name | Tabele |
| Subtitle (≤ 30) | Simple spreadsheet for .xlsx |
| Privacy policy URL | https://dokumenti.omnitask.ba/privacy |
| Support URL | https://dokumenti.omnitask.ba |
| Marketing URL | https://dokumenti.omnitask.ba |
| Keywords (≤ 100) | spreadsheet,xlsx,xls,csv,tsv,workbook,sheet,formulas,table,calc,office,budget,sum,cells |

**Promotional text** (≤ 170):

Open, edit and save .xlsx workbooks: formulas, formatting, sort, filter and PDF export. What you do not change stays as it was in the file.

**Description:**

Tabele is a simple spreadsheet app with one job: open, edit and save Microsoft Excel workbooks (.xlsx). It calculates formulas, keeps the formatting you see, and saves a real .xlsx file that other spreadsheet programs open.

What you do not change stays as it was: styles, column widths, merged cells, number formats, other sheets and named ranges are written back when you save.

Tabele works without an internet connection and needs no account. It is open source (GNU GPL v3), made by OMNITASK d.o.o. Sarajevo. The interface is in English and Bosnian.

Before you rely on it:
- Charts, pivot tables, slicers and macros are not kept when Tabele saves a file. Keep a copy of files that contain them.
- Images, conditional formatting and data validation are kept in the file but not displayed.
- Tabele saves .xlsx. Files opened from .xls, .csv or .tsv are saved as a new .xlsx (a sheet can also be saved as .csv). A macro-enabled workbook (.xlsm) opens, but its macros are not kept.

Features:
- Open, edit and save workbooks (.xlsx); import .xls, .csv and .tsv
- Formulas are calculated; AutoSum, and Sum, Average and Count of the selection in the status bar
- Fonts, colours, borders, alignment, merged cells and number formats (currency, percent, dates, time)
- Sort, filter, find and replace, and freeze panes
- Fill handle, auto-fit columns and a quick options bar for the commands you use most
- Print and export as PDF
- Interface in English and Bosnian
- Works offline, no account

## Bosanski (set as Croatian, hr)

| Field | Value |
| --- | --- |
| Name | Tabele |
| Subtitle (≤ 30) | Jednostavne tabele za .xlsx |
| Privacy policy URL | https://dokumenti.omnitask.ba/privacy?lang=bs |
| Support URL | https://dokumenti.omnitask.ba/?lang=bs |
| Marketing URL | https://dokumenti.omnitask.ba/?lang=bs |
| Keywords (≤ 100) | tabela,proračunska tabela,xlsx,xls,csv,radna knjiga,formule,tablice,kancelarija,list,ćelije |

**Promotional text** (≤ 170):

Otvarajte, uređujte i spremajte .xlsx tabele: formule, formatiranje, sortiranje, filter i izvoz u PDF. Ono što ne mijenjate ostaje u datoteci kako je bilo.

**Description:**

Tabele je jednostavna aplikacija za proračunske tabele s jednim zadatkom: da otvori, uredi i spremi Microsoft Excel datoteke (.xlsx). Izračunava formule, zadržava formatiranje koje vidite i sprema pravu .xlsx datoteku koju otvaraju i drugi programi za tabele.

Ono što ne mijenjate ostaje kako je bilo: stilovi, širine kolona, spojene ćelije, formati brojeva, ostali listovi i imenovani rasponi pri spremanju se ponovo upisuju.

Tabele radi bez interneta i ne traži nalog. Otvorenog je koda (GNU GPL v3), a napravio ju je OMNITASK d.o.o. Sarajevo. Interfejs je na bosanskom i engleskom jeziku.

Prije nego što se oslonite na nju:
- Grafikoni, pivot tabele, rezači (slicers) i makroi se ne zadržavaju kada Tabele spremi datoteku. Sačuvajte kopiju datoteka koje ih sadrže.
- Slike, uslovno formatiranje i provjera podataka ostaju u datoteci, ali se ne prikazuju.
- Tabele sprema .xlsx. Datoteke otvorene iz .xls, .csv ili .tsv spremaju se kao nova .xlsx datoteka (list se može spremiti i kao .csv). Radna knjiga s makroima (.xlsm) se otvara, ali se makroi ne zadržavaju.

Funkcije:
- Otvaranje, uređivanje i spremanje tabela (.xlsx); uvoz .xls, .csv i .tsv
- Formule se izračunavaju; AutoSum, te zbir, prosjek i broj označenih ćelija u statusnoj traci
- Fontovi, boje, ivice, poravnanje, spojene ćelije i formati brojeva (valuta, procenat, datum, vrijeme)
- Sortiranje, filter, pronalaženje i zamjena, zamrzavanje redova i kolona
- Ručica za popunjavanje, automatska širina kolona i traka s najčešće korištenim naredbama
- Štampanje i izvoz u PDF
- Interfejs na bosanskom i engleskom jeziku
- Radi bez interneta, bez naloga
