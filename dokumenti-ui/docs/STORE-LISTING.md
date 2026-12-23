# Microsoft Store listings: Tabele, Slova, Skripta, XML Prikaz

Texts for Partner Center → (app) → Store listings, in English (en-US) and Bosnian (bs); the packages declare both
languages, so both listings are needed. Everything here describes what the Windows apps do today (top-level README,
the apps' READMEs); keep it in step with them. Limits checked: short description at most 200 characters, at most 7
search terms of at most 30 characters each (21 words in all). How to build and submit: `RELEASING.md` → "Microsoft Store".

Common to all four:

| Field | Value |
| --- | --- |
| Category | Productivity |
| Price | Free |
| Privacy policy URL | https://dokumenti.omnitask.ba/privacy (Bosnian: https://dokumenti.omnitask.ba/privacy?lang=bs) |
| Website | https://dokumenti.omnitask.ba |
| Support contact | https://dokumenti.omnitask.ba |
| Copyright and trademark info | Copyright © 2026 OMNITASK d.o.o. Sarajevo |
| System requirements | Windows 10 or 11, 64-bit (x64) |

"Excel" and "Word" are Microsoft trademarks, used here only to say which files the apps open. If certification objects
to them as search terms, replace them (e.g. with "xls", "doc file", "tables", "spreadsheet editor").

Product names are the names to reserve; if Partner Center gives you a different reserved name, use that name here
and as the package's `displayName` (RELEASING.md).

---

## Tabele

### English

**Product name:** Tabele

**Short description** (≤ 200):
A simple, free spreadsheet app for opening, editing and saving Excel files (.xlsx). Imports .xls, .csv and .tsv. In English and Bosnian.

**Description:**

Tabele is a simple spreadsheet app with one job: open, edit and save Excel workbooks. It calculates formulas, keeps
the formatting you see, and saves a real .xlsx file that Excel and other spreadsheet programs open.

What you do not change stays as it was: styles, column widths, merged cells, number formats, other sheets and named
ranges are written back when you save.

Tabele works without an internet connection and needs no account. It is free and open source (GNU GPL v3), made by
OMNITASK d.o.o. Sarajevo. The interface is in English and Bosnian.

Before you rely on it:
- Charts, pivot tables, slicers and macros are not kept when Tabele saves a file. Keep a copy of files that contain
  them.
- Images, conditional formatting and data validation are kept in the file but not displayed.
- Tabele saves .xlsx. Files opened from .xls, .csv or .tsv are saved as a new .xlsx (a sheet can also be saved as
  .csv). A macro-enabled workbook (.xlsm) opens, but its macros are not kept.

**Features:**
- Open, edit and save Excel workbooks (.xlsx); import .xls, .csv and .tsv
- Formulas are calculated; AutoSum, and Sum, Average and Count of the selection in the status bar
- Fonts, colours, borders, alignment, merged cells and number formats (currency, percent, dates, time)
- Sort, filter, find and replace, and freeze panes
- Fill handle, auto-fit columns and a quick options bar for the commands you use most
- Print and export as PDF
- English and Bosnian interface; free and open source

**Search terms:** spreadsheet, excel, xlsx, csv, office, tabela, workbook

**What's new in this version** (first submission):
Tabele is now in the Microsoft Store. Updates come through the Store.

### Bosanski

**Naziv proizvoda:** Tabele

**Kratki opis** (≤ 200):
Jednostavna, besplatna aplikacija za otvaranje, uređivanje i spremanje Excel tabela (.xlsx). Uvozi .xls, .csv i .tsv. Na bosanskom i engleskom jeziku.

**Opis:**

Tabele je jednostavna aplikacija za proračunske tabele s jednim zadatkom: da otvori, uredi i spremi Excel datoteke.
Izračunava formule, zadržava formatiranje koje vidite i sprema pravu .xlsx datoteku koju otvaraju Excel i drugi
programi za tabele.

Ono što ne mijenjate ostaje kako je bilo: stilovi, širine kolona, spojene ćelije, formati brojeva, ostali listovi i
imenovani rasponi pri spremanju se ponovo upisuju.

Tabele radi bez interneta i ne traži nalog. Besplatna je i otvorenog koda (GNU GPL v3), a napravio ju je OMNITASK
d.o.o. Sarajevo. Interfejs je na bosanskom i engleskom jeziku.

Prije nego što se oslonite na nju:
- Grafikoni, pivot tabele, rezači (slicers) i makroi se ne zadržavaju kada Tabele spremi datoteku. Sačuvajte kopiju
  datoteka koje ih sadrže.
- Slike, uslovno formatiranje i provjera podataka ostaju u datoteci, ali se ne prikazuju.
- Tabele sprema .xlsx. Datoteke otvorene iz .xls, .csv ili .tsv spremaju se kao nova .xlsx datoteka (list se može
  spremiti i kao .csv). Radna knjiga s makroima (.xlsm) se otvara, ali se makroi ne zadržavaju.

**Funkcije:**
- Otvaranje, uređivanje i spremanje Excel tabela (.xlsx); uvoz .xls, .csv i .tsv
- Formule se izračunavaju; AutoSum, te zbir, prosjek i broj označenih ćelija u statusnoj traci
- Fontovi, boje, ivice, poravnanje, spojene ćelije i formati brojeva (valuta, procenat, datum, vrijeme)
- Sortiranje, filter, pronalaženje i zamjena, zamrzavanje redova i kolona
- Ručica za popunjavanje, automatska širina kolona i traka s najčešće korištenim naredbama
- Štampanje i izvoz u PDF
- Interfejs na bosanskom i engleskom; besplatno i otvorenog koda

**Pojmovi za pretragu:** tabela, excel, xlsx, csv, proračunska tabela, kancelarija, tablice

**Šta je novo u ovoj verziji** (prva prijava):
Tabele je sada u Microsoft Storeu. Ažuriranja stižu preko Storea.

---

## Slova

Slova was called Tekst up to version 1.0.6. Its Store identity key in `store-identity.json` is still the package name
`tekst`; the reserved name and every listing text below say "Slova". Bosnian: "Slova" is a neuter plural, so a
sentence with the app as its subject is written with "aplikacija Slova" (feminine singular), not "Slova je …".

### English

**Product name:** Slova

**Short description** (≤ 200):
A simple, free word processor for opening, editing and saving Word documents (.docx). Works offline. In English and Bosnian.

**Description:**

Slova is a simple word processor with one job: open, edit and save Microsoft Word documents. It edits the .docx file
itself, so the parts of a document you do not change come back out as they were.

Write and format text with styles, fonts, colours, lists and tables; insert images, links and page breaks; set the
paper size and margins; review with comments and tracked changes; then print or export a PDF.

Slova works without an internet connection and needs no account. It is free and open source (GNU AGPL v3), built on
the SuperDoc editor, made by OMNITASK d.o.o. Sarajevo. The interface is in English and Bosnian.

Before you rely on it:
- Slova for Windows opens and saves .docx only; it cannot open .doc files.
- Complex documents (text boxes, embedded charts, unusual layouts) may look different than in Word. Keep a copy of
  important files until you have checked the result.
- Dates are inserted as plain text.
- Spell checking does not mark anything in the Windows version yet.

**Features:**
- Open, edit and save Word documents (.docx)
- Styles, fonts, sizes, bold, italic, underline, colours, alignment, line and paragraph spacing, lists
- Tables, images, text boxes, page numbers, links, page breaks and symbols
- Paper size (A4, Letter), orientation and margins
- Comments and track changes: accept or reject one change or all
- Find and replace, word count and zoom
- Print and export as PDF; English and Bosnian interface

**Search terms:** word processor, docx, word, document, writer, office, text editor

**What's new in this version** (first submission):
Slova is now in the Microsoft Store. Updates come through the Store.

### Bosanski

**Naziv proizvoda:** Slova

**Kratki opis** (≤ 200):
Jednostavan, besplatan program za obradu teksta: otvara, uređuje i sprema Word dokumente (.docx). Radi bez interneta. Na bosanskom i engleskom jeziku.

**Opis:**

Aplikacija Slova je jednostavan program za obradu teksta s jednim zadatkom: da otvori, uredi i spremi Microsoft Word
dokumente. Uređuje samu .docx datoteku, pa dijelovi dokumenta koje ne mijenjate ostaju kakvi su bili.

Pišite i formatirajte tekst stilovima, fontovima, bojama, listama i tabelama; umećite slike, linkove i prijelome
stranice; podesite veličinu papira i margine; pregledajte dokument s komentarima i praćenjem izmjena; zatim ga
odštampajte ili izvezite u PDF.

Aplikacija Slova radi bez interneta i ne traži nalog. Besplatna je i otvorenog koda (GNU AGPL v3), zasnovana na
uređivaču SuperDoc, a napravio ju je OMNITASK d.o.o. Sarajevo. Interfejs je na bosanskom i engleskom jeziku.

Prije nego što se oslonite na nju:
- Aplikacija Slova za Windows otvara i sprema samo .docx; ne može otvoriti .doc datoteke.
- Složeni dokumenti (okviri s tekstom, ugrađeni grafikoni, neobičan raspored) mogu izgledati drugačije nego u Wordu.
  Sačuvajte kopiju važnih datoteka dok ne provjerite rezultat.
- Datumi se umeću kao običan tekst.
- Provjera pravopisa u verziji za Windows još ništa ne označava.

**Funkcije:**
- Otvaranje, uređivanje i spremanje Word dokumenata (.docx)
- Stilovi, fontovi, veličine, podebljano, kurziv, podvučeno, boje, poravnanje, prored i razmak pasusa, liste
- Tabele, slike, okviri s tekstom, brojevi stranica, linkovi, prijelomi stranice i simboli
- Veličina papira (A4, Letter), orijentacija i margine
- Komentari i praćenje izmjena: prihvatanje ili odbijanje jedne ili svih izmjena
- Pronalaženje i zamjena, broj riječi i zumiranje
- Štampanje i izvoz u PDF; interfejs na bosanskom i engleskom

**Pojmovi za pretragu:** obrada teksta, docx, word, dokument, uređivač teksta, kancelarija, tekst

**Šta je novo u ovoj verziji** (prva prijava):
Aplikacija Slova je sada u Microsoft Storeu. Ažuriranja stižu preko Storea.

---

## Skripta

### English

**Product name:** Skripta

**Short description** (≤ 200):
A simple, free screenwriting app: write screenplays in the standard layout, open and save Fountain, import and export Final Draft (.fdx), export PDF.

**Description:**

Skripta is a simple screenwriting app. You write; it keeps the screenplay in the standard layout (Courier Prime
12 pt, the usual margins and indents) and shows it page by page, as it will print.

Enter and Tab move between scene headings, action, characters, parentheticals, dialogue and transitions the way
screenwriters expect, and character names, locations and transitions are completed as you type. The Scenes panel
lists every scene with its length; drag scenes to reorder them. Add a summary to each scene and see the whole story
as a treatment, which you can also export as a PDF.

Scripts are saved as Fountain, a plain-text screenplay format. Skripta imports and exports Final Draft (.fdx) files,
exports a PDF and prints. It works without an internet connection and needs no account. It is free and open source
(GNU GPL v3), made by OMNITASK d.o.o. Sarajevo. The interface is in English and Bosnian.

Before you rely on it:
- Final Draft (.fdx) import and export follow the published file structure, but the files have not been checked in
  Final Draft itself. Sections, stray synopses and notes are not written to .fdx (scene summaries are).
- Fountain files must be UTF-8; files in other encodings are refused rather than shown garbled.
- Printing on paper has not been tested; Export as PDF has.

**Features:**
- Screenplays in the standard layout, page by page, on Letter or A4
- Open and save Fountain (.fountain); import and export Final Draft (.fdx)
- Enter and Tab flow between elements, and autocomplete for characters, locations and transitions
- Scenes panel with scene lengths, drag to reorder, and a characters list
- Scene summaries, a treatment view and treatment PDF
- Title page, dual dialogue, scene numbers, (MORE) and (CONT'D)
- Export as PDF and print; English and Bosnian interface

**Search terms:** screenplay, screenwriting, fountain, final draft, fdx, script, film

**What's new in this version** (first submission):
Skripta is now in the Microsoft Store. Updates come through the Store.

### Bosanski

**Naziv proizvoda:** Skripta

**Kratki opis** (≤ 200):
Jednostavna, besplatna aplikacija za pisanje scenarija u standardnom formatu: Fountain datoteke, uvoz i izvoz Final Draft (.fdx), izvoz u PDF.

**Opis:**

Skripta je jednostavna aplikacija za pisanje scenarija. Vi pišete, a ona drži scenarij u standardnom formatu
(Courier Prime 12 pt, uobičajene margine i uvlake) i prikazuje ga stranicu po stranicu, onako kako će biti
odštampan.

Enter i Tab vode od zaglavlja scene do akcije, likova, uputa uz dijalog, dijaloga i prijelaza onako kako scenaristi
očekuju, a imena likova, lokacije i prijelazi se dopunjuju dok pišete. Panel Scene prikazuje svaku scenu s njenom
dužinom; scene možete prevući na drugo mjesto. Svakoj sceni dodajte sažetak i pogledajte cijelu priču kao tretman,
koji možete izvesti i u PDF.

Scenariji se spremaju u formatu Fountain, običnom tekstualnom formatu za scenarije. Skripta uvozi i izvozi Final
Draft (.fdx) datoteke, izvozi PDF i štampa. Radi bez interneta i ne traži nalog. Besplatna je i otvorenog koda
(GNU GPL v3), a napravio ju je OMNITASK d.o.o. Sarajevo. Interfejs je na bosanskom i engleskom jeziku.

Prije nego što se oslonite na nju:
- Uvoz i izvoz Final Draft (.fdx) datoteka prate objavljenu strukturu formata, ali datoteke nisu provjerene u samom
  programu Final Draft. Sekcije, samostalni sažeci i bilješke se ne upisuju u .fdx (sažeci scena se upisuju).
- Fountain datoteke moraju biti u UTF-8 kodiranju; datoteke u drugim kodiranjima se odbijaju umjesto da se prikažu
  iskrivljeno.
- Štampanje na papir nije testirano; izvoz u PDF jeste.

**Funkcije:**
- Scenariji u standardnom formatu, stranicu po stranicu, na papiru Letter ili A4
- Otvaranje i spremanje Fountain datoteka (.fountain); uvoz i izvoz Final Draft (.fdx)
- Enter i Tab između elemenata scenarija i dopunjavanje likova, lokacija i prijelaza
- Panel Scene s dužinom scena i premještanjem prevlačenjem, te spisak likova
- Sažeci scena, prikaz tretmana i tretman u PDF-u
- Naslovna stranica, dvostruki dijalog, brojevi scena, (MORE) i (CONT'D)
- Izvoz u PDF i štampanje; interfejs na bosanskom i engleskom

**Pojmovi za pretragu:** scenarij, scenario, pisanje scenarija, fountain, final draft, fdx, film

**Šta je novo u ovoj verziji** (prva prijava):
Skripta je sada u Microsoft Storeu. Ažuriranja stižu preko Storea.

---

## XML Prikaz

Internal key `xmlviewer` (folder, tag `xmlviewer-v…`); the Store name is XML Prikaz ("XML Viewer" was taken). Store ID
`9PDWGCZ4VXXW`. "Prikaz" is a name and is not translated. Screenshots (1920×1080, made-up sample data):
`xmlviewer/docs/store/en/` and `xmlviewer/docs/store/bs/`.

| Field | Value |
| --- | --- |
| Category | Developer tools (alternative: Productivity) |
| Copyright and trademark info | Copyright © 2026 OMNITASK d.o.o. Sarajevo |
| Developed by | OMNITASK d.o.o. Sarajevo |

### English

**Product name:** XML Prikaz

**Short description** (≤ 200):
A fast, free XML viewer: opens large XML files in seconds as a tree of elements, values and attributes, with search and copying. View only.

**Description:**

XML Prikaz is an XML viewer for large, deeply nested files. It opens a file of several megabytes in about a second and
shows it as a tree with three columns: Element, Value and Attributes (the Attributes column appears when the file has
attributes). Only the rows on screen are drawn, so expanding everything stays quick even with a hundred thousand
elements.

Open the tree one level at a time, to a chosen depth (1 to 4) or all at once. Search looks through element names,
attributes and values, shows only the matches with the elements around them, highlights them and counts them ("3 of
42"). The status bar shows the path of the selected element, such as /catalog/product[3]/price. Copy a value, an
element as formatted XML, its path or its attributes.

XML Prikaz only shows files; it never changes or saves them. A file that is not well-formed opens with the reason and
the line where it went wrong. It works without an internet connection and needs no account. It is free and open
source (GNU GPL v3), made by OMNITASK d.o.o. Sarajevo. Light and dark appearance; the interface is in English and
Bosnian.

**Features:**
- Opens large XML files quickly (several MB in about a second); view only, the file is never changed
- Tree with three columns: Element, Value and Attributes, with resizable columns
- Expand and collapse one level, to depth 1–4, or everything at once
- Search in names, attributes and values, with highlights, "N of M" and next / previous
- Copy a value, an element as formatted XML, its path or its attributes
- Not well-formed files show the reason and the line; UTF-8, UTF-16 and other declared encodings
- Light and dark appearance; English and Bosnian interface; free, offline, no account

**Search terms:** xml viewer, xml, xml reader, xml tree, xml file, xsd, open xml

**What's new in this version** (first submission):
First release of XML Prikaz. Updates come through the Store.

### Bosanski

**Naziv proizvoda:** XML Prikaz

**Kratki opis** (≤ 200):
Brz, besplatan preglednik XML datoteka: velike XML datoteke otvara za tren kao stablo elemenata, vrijednosti i atributa, s pretragom i kopiranjem. Samo pregled.

**Opis:**

XML Prikaz je preglednik velikih XML datoteka s dubokom strukturom. Datoteku od nekoliko megabajta otvara za oko
jednu sekundu i prikazuje je kao stablo s tri kolone: Element, Vrijednost i Atributi (kolona Atributi se pojavljuje
kada datoteka ima atribute). Crtaju se samo redovi koji su na ekranu, pa je i otvaranje svega brzo, čak i sa sto
hiljada elemenata.

Stablo otvarate nivo po nivo, do odabrane dubine (1 do 4) ili sve odjednom. Pretraga traži u nazivima elemenata,
atributima i vrijednostima, prikazuje samo pronađeno s elementima oko njega, označava pogotke i broji ih ("3 od 42").
Statusna traka prikazuje putanju odabranog elementa, npr. /catalog/product[3]/price. Kopirajte vrijednost, element
kao formatiran XML, njegovu putanju ili atribute.

XML Prikaz datoteke samo prikazuje; nikada ih ne mijenja niti sprema. Datoteka koja nije ispravan XML otvara se s
razlogom i redom u kojem je greška. Radi bez interneta i ne traži nalog. Besplatan je i otvorenog koda (GNU GPL v3),
a napravio ga je OMNITASK d.o.o. Sarajevo. Svijetli i tamni izgled; interfejs je na bosanskom i engleskom jeziku.

**Funkcije:**
- Brzo otvara velike XML datoteke (nekoliko MB za oko sekundu); samo pregled, datoteka se nikad ne mijenja
- Stablo s tri kolone: Element, Vrijednost i Atributi, s promjenjivom širinom kolona
- Otvaranje i zatvaranje po nivoima, do dubine 1–4, ili svega odjednom
- Pretraga naziva, atributa i vrijednosti, s označavanjem, "N od M" i sljedećim / prethodnim pogotkom
- Kopiranje vrijednosti, elementa kao formatiranog XML-a, putanje ili atributa
- Za neispravan XML prikazuje razlog i red; UTF-8, UTF-16 i druga deklarisana kodiranja
- Svijetli i tamni izgled; interfejs na bosanskom i engleskom; besplatno, bez interneta, bez naloga

**Pojmovi za pretragu:** xml, xml preglednik, pregled xml, xml datoteka, xml stablo, xsd, xml viewer

**Šta je novo u ovoj verziji** (prva prijava):
Prvo izdanje aplikacije XML Prikaz. Ažuriranja stižu preko Storea.

### runFullTrust (XML Prikaz)

XML Prikaz does not print and never writes the files it opens, so its text differs from the one below (450
characters; Partner Center takes the English one):

> XML Prikaz is an Electron desktop app packaged as MSIX (Desktop Bridge). Like every packaged Win32 app it needs
> runFullTrust: its executable is a normal Win32 process that reads the XML files the user picks in the standard file
> dialog or via "Open with". It only displays them and never changes them. No drivers, no services, no autostart, no
> admin rights, no changes to file type defaults. It works offline. Updates come through the Microsoft Store.

Bosanski, za referencu:

> XML Prikaz je Electron desktop aplikacija upakovana kao MSIX (Desktop Bridge). Kao svaka upakovana Win32 aplikacija
> treba runFullTrust: njen izvršni program je običan Win32 proces koji čita XML datoteke koje korisnik odabere u
> standardnom dijalogu ili preko "Otvori pomoću". Samo ih prikazuje i nikad ih ne mijenja. Bez drajvera, servisa,
> automatskog pokretanja, administratorskih prava i promjena zadanih aplikacija. Radi bez interneta. Ažuriranja stižu
> preko Microsoft Storea.

---

## runFullTrust justification

Partner Center asks why the package declares the restricted capability `runFullTrust` (Submission options →
Restricted capabilities). The same text serves Tabele, Slova and Skripta; replace the name (XML Prikaz: its own text above). The field keeps only the first 500
characters, so use the short version:

> Tabele is an Electron desktop app packaged as MSIX (Desktop Bridge). Like every packaged Win32 app it needs
> runFullTrust: its executable is a normal Win32 process that opens and saves the documents the user picks in the
> standard file dialogs or via "Open with", and prints through the Windows print dialog. Nothing more: no drivers, no
> services, no autostart, no admin rights, no changes to file type defaults. It works offline. Updates come through
> the Microsoft Store.

Longer background, for reference only:

> Tabele is a Windows desktop application built with Electron and packaged as MSIX with the Desktop Bridge. Every
> packaged Win32 desktop app needs runFullTrust: the app's executable is a regular Win32 process (Electron/Chromium
> with its helper processes) that opens and saves the documents the user chooses in the standard file dialogs or with
> "Open with", wherever they are stored, and prints through the Windows print dialog. The capability is not used for
> anything beyond that: the app installs no drivers or services, does not start with Windows, does not ask for
> administrator rights and does not change file type defaults. It needs no network connection to work; it sends data
> to https://dokumenti.omnitask.ba only when the user sends a problem report, has agreed to send anonymous
> diagnostics, or presses Send report on the error report the app offers after something went wrong (it shows exactly
> what is sent first; never document content). Updates are delivered by the Microsoft Store.
