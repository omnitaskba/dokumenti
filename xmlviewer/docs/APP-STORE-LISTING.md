# Mac App Store listing: XML Prikaz

What is set in App Store Connect (app Apple ID 6848573804, bundle id `app.omnitask.XMLPrikaz`, SKU `xmlprikaz-mac`,
version 1.0.0), through the App Store Connect API. Keep it in step with `README.md` and the Microsoft Store text in
`../dokumenti-ui/docs/STORE-LISTING.md`. The texts mention no other platform, store or price.

Apple has no Bosnian App Store language: the Bosnian text is set as **Croatian (hr)**, and its links use `?lang=bs`.
"What's New" cannot be set on a first version.

## Common

| Field | Value |
| --- | --- |
| Primary category | Productivity (matches Info.plist `public.app-category.productivity` and the other Dokumenti apps; the app is for office users who receive XML files, not only developers) |
| Secondary category | none |
| Copyright | 2026 OMNITASK d.o.o. Sarajevo |
| Content rights | Does not contain, show or access third-party content |
| Age rating | Every question "None" / "No" (4+): no ads, messaging, user-generated content, unrestricted web access, age assurance, parental controls, gambling, loot boxes, health topics, social media or shared location |
| Price | Free (base territory United States, price point 0.0) |
| Availability | All 175 territories, and new territories automatically |
| Export compliance | `ITSAppUsesNonExemptEncryption` = false in Info.plist |
| Screenshots | 2560×1600 PNG, three per language: `docs/appstore/en/` (en-US) and `docs/appstore/bs/` (hr) |

The screenshots come from the app itself, with made-up data only (from `xmlviewer/`):

```sh
node scripts/make-demo-files.js <dir>/small
node scripts/make-demo-files.js <dir>/large --products 5000
node scripts/bundle.js
XMLVIEWER_STORE_SHOTS_DIR=<out> XMLVIEWER_STORE_SHOTS_SIZE=1280x800 XMLVIEWER_STORE_SHOTS_OUT=2560x1600 \
  node_modules/electron/dist/Electron.app/Contents/MacOS/Electron . --store-shots <dir>/small/catalog.xml <dir>/large/catalog.xml
```

The window's content must fit on the screen (1440×900 content did not fit on a 1440×900-class display; 1280×800,
captured at 2x on Retina, does). `1-tree`, `2-search` and `3-large` are uploaded; `4-dark` is made too but not used.

## App Privacy (set in the App Store Connect web page; there is no API for it)

Updated 23 December 2026 (offer to send a detailed error report): no change to the answers below (the same data types, purposes, not linked, no tracking); only the descriptions grew. With diagnostics off, a sent error report carries no install ID.

Data is collected only if the user opts in (diagnostics) or chooses to send a report; none of it is linked to the
user's identity or used for tracking.

"Do you or your third-party partners collect data from this app?" **Yes**. Then:

| Data type | What exactly | Purposes | Linked to the user | Tracking |
| --- | --- | --- | --- | --- |
| Diagnostics → Crash Data | error kind, message and stack trace, folder paths, file names, web and e-mail addresses, long numbers and quoted text removed; with an error, structural facts about the document and a failed file (counts of element types, format, size bucket, the program and version that created the file; never content, names or values) (opt-in diagnostics); and, only when the user presses Send report on the offer the app shows after something went wrong (diagnostics on or off), a detailed report of that one error: the same, with the last ~150 action names, the app's recent error and warning log lines (scrubbed the same way), the structure around the cursor or of a failed file (element, part and node type names from the published file formats, counts and text lengths; never text, values or names the user wrote) | Analytics, App Functionality | No | No |
| Diagnostics → Other Diagnostic Data | app name, version and build, OS and version, processor type, app language, install channel, Electron/Chromium version, system language, window count, uptime and memory buckets (opt-in diagnostics; the OS, app version and language also go with a problem report); in a detailed error report the user chose to send, also graphics feature status, display count and scale factors and the app's settings as on/off values and choices (never recent files or paths) | Analytics, App Functionality | No | No |
| Usage Data → Product Interaction | that the app started that day, counters per command, file opens by format, success, error category and size bucket; with an error, the names of the last ~30 actions before it (commands, non-text keys such as Backspace, dialogs; never typed text) (opt-in diagnostics) | Analytics | No | No |
| Identifiers → Device ID | the random install ID the app makes itself (resettable, not a hardware or advertising ID; opt-in diagnostics) (a detailed error report the user sends carries it only while diagnostics are on) | Analytics | No | No |
| User Content → Customer Support | title and description of a "Report a problem" message, only when the user sends one; it becomes a public GitHub issue. Also the optional “What were you doing?” note of a detailed error report, only when the user writes one and presses Send report (file names, paths, e-mail and web addresses and long numbers removed; kept on our server for 90 days, never published) | App Functionality | No | No |

Not collected: contact info, location, contacts, files' contents, browsing or search history, purchases, financial,
health, sensitive info, user ID, advertising data. No third-party SDKs.

## English (en-US, primary)

| Field | Value |
| --- | --- |
| Name | XML Prikaz |
| Subtitle (≤ 30) | Fast viewer for large XML |
| Privacy policy URL | https://dokumenti.omnitask.ba/privacy |
| Support URL | https://dokumenti.omnitask.ba |
| Marketing URL | https://dokumenti.omnitask.ba |
| Keywords (≤ 100) | xml viewer,xml reader,xml tree,xml file,large xml,open xml,xsd,search xml,xml path,attributes |

**Promotional text** (≤ 170):

Open large, deeply nested XML files in about a second and browse them as a tree of elements, values and attributes. View only: your files are never changed.

**Description:**

XML Prikaz is an XML viewer for large, deeply nested files. It opens a file of several megabytes in about a second and shows it as a tree with three columns: Element, Value and Attributes (the Attributes column appears when the file has attributes). Only the rows on screen are drawn, so expanding everything stays quick even with a hundred thousand elements.

Open the tree one level at a time, to a chosen depth (1 to 4) or all at once. Search looks through element names, attributes and values, shows only the matches with the elements around them, highlights them and counts them ("3 of 42"). The status bar shows the path of the selected element, such as /catalog/products/product[3]/price. Copy a value, an element as formatted XML, its path or its attributes.

XML Prikaz only shows files; it never changes or saves them. A file that is not well-formed opens with the reason and the line and column where it went wrong. It works without an internet connection and needs no account. It is open source (GNU GPL v3), made by OMNITASK d.o.o. Sarajevo.

Features:
- Opens large XML files quickly (several MB in about a second); view only, the file is never changed
- Tree with three columns: Element, Value and Attributes, with resizable columns
- Comments, CDATA and processing instructions shown where they are
- Expand and collapse one level, to depth 1–4, or everything at once
- Search in names, attributes and values, with highlights, "N of M" and next / previous
- Copy a value, an element as formatted XML, its path or its attributes
- Not well-formed files show the reason, line and column
- UTF-8, UTF-16 and the encodings the XML declaration names; files up to 512 MB
- Light and dark appearance follow the system; interface in English and Bosnian
- Works offline, no account

## Bosanski (set as Croatian, hr)

| Field | Value |
| --- | --- |
| Name | XML Prikaz |
| Subtitle (≤ 30) | Pregled velikih XML datoteka |
| Privacy policy URL | https://dokumenti.omnitask.ba/privacy?lang=bs |
| Support URL | https://dokumenti.omnitask.ba/?lang=bs |
| Marketing URL | https://dokumenti.omnitask.ba/?lang=bs |
| Keywords (≤ 100) | xml,preglednik,pregled xml,xml datoteka,xml stablo,xsd,xml viewer,čitač xml,velike datoteke,atributi |

**Promotional text** (≤ 170):

Velike XML datoteke s dubokom strukturom otvara za oko sekundu i prikazuje kao stablo elemenata, vrijednosti i atributa. Samo pregled: datoteke se nikad ne mijenjaju.

**Description:**

XML Prikaz je preglednik velikih XML datoteka s dubokom strukturom. Datoteku od nekoliko megabajta otvara za oko jednu sekundu i prikazuje je kao stablo s tri kolone: Element, Vrijednost i Atributi (kolona Atributi se pojavljuje kada datoteka ima atribute). Crtaju se samo redovi koji su na ekranu, pa je i otvaranje svega brzo, čak i sa sto hiljada elemenata.

Stablo otvarate nivo po nivo, do odabrane dubine (1 do 4) ili sve odjednom. Pretraga traži u nazivima elemenata, atributima i vrijednostima, prikazuje samo pronađeno s elementima oko njega, označava pogotke i broji ih ("3 od 42"). Statusna traka prikazuje putanju odabranog elementa, npr. /catalog/products/product[3]/price. Kopirajte vrijednost, element kao formatiran XML, njegovu putanju ili atribute.

XML Prikaz datoteke samo prikazuje; nikada ih ne mijenja niti sprema. Datoteka koja nije ispravan XML otvara se s razlogom te redom i kolonom u kojima je greška. Radi bez interneta i ne traži nalog. Otvorenog je koda (GNU GPL v3), a napravio ga je OMNITASK d.o.o. Sarajevo.

Funkcije:
- Brzo otvara velike XML datoteke (nekoliko MB za oko sekundu); samo pregled, datoteka se nikad ne mijenja
- Stablo s tri kolone: Element, Vrijednost i Atributi, s promjenjivom širinom kolona
- Komentari, CDATA i instrukcije za obradu na svojim mjestima
- Otvaranje i zatvaranje po nivoima, do dubine 1–4, ili svega odjednom
- Pretraga naziva, atributa i vrijednosti, s označavanjem, "N od M" i sljedećim / prethodnim pogotkom
- Kopiranje vrijednosti, elementa kao formatiranog XML-a, putanje ili atributa
- Za neispravan XML prikazuje razlog, red i kolonu
- UTF-8, UTF-16 i kodiranja koja navodi XML deklaracija; datoteke do 512 MB
- Svijetli i tamni izgled prate sistem; interfejs na bosanskom i engleskom jeziku
- Radi bez interneta, bez naloga
