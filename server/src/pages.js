// Public pages: landing (/), privacy (/privacy) and terms (/terms), English and Bosnian.

import { html, page } from './html.js';
import { sendHtml } from './http.js';
import { landingDownload } from './updates.js';

const RELEASES = 'https://github.com/omnitaskba/dokumenti/releases';
const SOURCE = 'https://github.com/omnitaskba/dokumenti';
const ISSUES = 'https://github.com/omnitaskba/dokumenti/issues';
const WINDOWS_HELP = 'https://github.com/omnitaskba/dokumenti#windows';
const CONTACT = 'hello@omnitask.ba';
const ANTHROPIC_PRIVACY = 'https://www.anthropic.com/legal/privacy';
const ANTHROPIC_TERMS = 'https://www.anthropic.com/legal/commercial-terms';
const CLOUDFLARE_PRIVACY = 'https://www.cloudflare.com/privacypolicy/';

/** ?lang=bs|en wins; otherwise the first supported language in Accept-Language. */
export function pickLang(url, req) {
  const q = url.searchParams.get('lang');
  if (q === 'bs' || q === 'en') return q;
  const al = String(req.headers['accept-language'] || '');
  const prefs = al
    .split(',')
    .map((p) => {
      const [tag, ...params] = p.trim().toLowerCase().split(';');
      const qp = params.find((x) => x.trim().startsWith('q='));
      return { tag: tag.split('-')[0], q: qp ? Number(qp.trim().slice(2)) || 0 : 1 };
    })
    .filter((p) => p.tag)
    .sort((a, b) => b.q - a.q);
  for (const p of prefs) {
    if (['bs', 'hr', 'sr', 'sh', 'cnr'].includes(p.tag)) return 'bs';
    if (p.tag === 'en') return 'en';
  }
  return 'en';
}

const T = {
  en: {
    switchTo: 'Bosanski', switchLang: 'bs',
    privacy: 'Privacy', terms: 'Terms of use', termsShort: 'Terms', home: 'Dokumenti',
    lead: 'Free desktop apps for everyday office files, by OMNITASK d.o.o. Sarajevo. In English and Bosnian, open source.',
    tabele: 'Opens, edits and saves Excel spreadsheets (.xlsx). Imports .xls, .csv and .tsv.',
    tekst: 'Opens, edits and saves Word documents (.docx). Imports .doc.',
    tekstFormer: '(formerly Tekst)',
    prezentacije: 'Presentations. In development.',
    skripta: 'Writes screenplays in the standard layout. Opens and saves Fountain files, imports and exports Final Draft (.fdx).',
    xmlviewer: 'An XML viewer: opens large XML files quickly as a tree of elements, values and attributes, with search and copying. View only.',
    fromStore: (a) => `Get ${a} for Windows (Microsoft Store)`,
    download: (a) => `Download ${a}`,
    forMac: (a) => `Download ${a} for Mac`,
    forWin: (a) => `Download ${a} for Windows`,
    soon: 'Not available yet',
    req: 'Requires macOS 13 or later (Apple Silicon or Intel) or Windows 10/11 (64-bit). The Mac apps are signed and notarised by Apple.',
    winNote: 'The Windows versions are not yet signed, so Windows shows a warning when you download and install them.',
    winHow: 'How to install on Windows',
    allReleases: 'All versions and release notes',
    source: 'Source code on GitHub',
    problems: 'Report a problem: use “Report a problem” in the app, or open an issue on GitHub.',
    footer: 'OMNITASK d.o.o. Sarajevo',
  },
  bs: {
    switchTo: 'English', switchLang: 'en',
    privacy: 'Privatnost', terms: 'Uslovi korištenja', termsShort: 'Uslovi', home: 'Dokumenti',
    lead: 'Besplatne aplikacije za svakodnevne kancelarijske datoteke, od OMNITASK d.o.o. Sarajevo. Na bosanskom i engleskom jeziku, otvorenog koda.',
    tabele: 'Otvara, uređuje i sprema Excel tabele (.xlsx). Uvozi .xls, .csv i .tsv.',
    tekst: 'Otvara, uređuje i sprema Word dokumente (.docx). Uvozi .doc.',
    tekstFormer: '(ranije Tekst)',
    prezentacije: 'Prezentacije. U izradi.',
    skripta: 'Piše scenarije u standardnom formatu. Otvara i sprema Fountain datoteke, uvozi i izvozi Final Draft (.fdx).',
    xmlviewer: 'Preglednik XML datoteka: velike XML datoteke brzo otvara kao stablo elemenata, vrijednosti i atributa, s pretragom i kopiranjem. Samo pregled.',
    fromStore: (a) => `Preuzmi ${a} za Windows (Microsoft Store)`,
    download: (a) => `Preuzmi ${a}`,
    forMac: (a) => `Preuzmi ${a} za Mac`,
    forWin: (a) => `Preuzmi ${a} za Windows`,
    soon: 'Još nije dostupno',
    req: 'Potreban je macOS 13 ili noviji (Apple Silicon ili Intel) ili Windows 10/11 (64-bitni). Aplikacije za Mac su potpisane i ovjerene kod Applea.',
    winNote: 'Verzije za Windows još nisu potpisane, pa Windows prikazuje upozorenje pri preuzimanju i instalaciji.',
    winHow: 'Kako instalirati na Windowsu',
    allReleases: 'Sve verzije i bilješke o izdanjima',
    source: 'Izvorni kod na GitHubu',
    problems: 'Prijava problema: u aplikaciji izaberite „Prijavi problem“ ili otvorite issue na GitHubu.',
    footer: 'OMNITASK d.o.o. Sarajevo',
  },
};

/** Same-site link that keeps the Bosnian choice: /privacy or /privacy?lang=bs. */
const local = (lang, path) => `${path}${lang === 'bs' ? '?lang=bs' : ''}`;

function nav(lang, path) {
  const t = T[lang];
  const other = t.switchLang;
  return html`<nav class="topnav"><a href="${local(lang, '/privacy')}">${t.privacy}</a><a href="${local(lang, '/terms')}">${t.termsShort}</a><a href="${path}?lang=${other}" lang="${other}" hreflang="${other}">${t.switchTo}</a></nav>`;
}

function footer(lang) {
  const t = T[lang];
  return html`<footer class="foot">${t.footer} · <a href="${SOURCE}">GitHub</a> · <a href="${local(lang, '/privacy')}">${t.privacy}</a> · <a href="${local(lang, '/terms')}">${t.terms}</a></footer>`;
}

const APPS = [
  { id: 'tabele', name: 'Tabele', available: true },
  // Slova (formerly Tekst): the id stays "tekst" (update feed key, CSS .app-tekst); releases tagged slova-v… and
  // tekst-v… are one list (updates.js TAG_ALIASES), so the buttons show Tekst 1.0.6 until the first Slova release.
  { id: 'tekst', name: 'Slova', available: true },
  { id: 'prezentacije', name: 'Prezentacije', available: false },
  { id: 'skripta', name: 'Skripta', available: true },
  // XML Prikaz: the Mac button comes from the update feed (xmlviewer-v… releases); Windows is distributed through the
  // Microsoft Store only, so without a setup.exe in the release its Windows button goes to the Store page.
  { id: 'xmlviewer', name: 'XML Prikaz', available: true, store: 'https://apps.microsoft.com/detail/9PDWGCZ4VXXW' },
];

function downloadButtons(t, a, d) {
  const win = d?.win ? html`<a class="button" href="${d.win}">${t.forWin(a.name)}</a>`
    : a.store ? html`<a class="button" href="${a.store}">${t.fromStore(a.name)}</a>` : '';
  if (!d?.mac) return html`<div class="downloads"><a class="button" href="${RELEASES}">${t.download(a.name)}</a>${a.store ? win : ''}</div>`;
  return html`<div class="downloads"><a class="button" href="${d.mac}">${t.forMac(a.name)}</a>${win}</div>`;
}

/**
 * downloads: { tabele: { mac, win }, … } from the update feed. An app without a Mac link gets one button to
 * the releases page; a Windows button appears when a Windows installer exists, or else, for an app with a
 * Microsoft Store page (XML Prikaz), links to the Store.
 */
export function renderLanding(lang, downloads = {}) {
  const t = T[lang];
  const body = html`
<section class="hero">
  <h1>Dokumenti</h1>
  <p class="lead">${t.lead}</p>
</section>
<section class="apps">
${APPS.map(
  (a) => html`<article class="card app app-${a.id}">
  <h2><span class="dot" aria-hidden="true"></span>${a.name}</h2>
  <p>${t[a.id]}${t[a.id + 'Former'] ? html` <span class="muted">${t[a.id + 'Former']}</span>` : ''}</p>
  ${a.available ? downloadButtons(t, a, downloads[a.id]) : html`<span class="button disabled" aria-disabled="true">${t.soon}</span>`}
</article>`,
)}
</section>
<section class="card plain">
  <p>${t.req}</p>
  <p>${t.winNote} <a href="${WINDOWS_HELP}">${t.winHow}</a>.</p>
  <ul class="links">
    <li><a href="${RELEASES}">${t.allReleases}</a></li>
    <li><a href="${SOURCE}">${t.source}</a></li>
    <li><a href="${local(lang, '/privacy')}">${t.privacy}</a></li>
    <li><a href="${local(lang, '/terms')}">${t.terms}</a></li>
  </ul>
  <p class="muted">${t.problems.split('GitHub')[0]}<a href="${ISSUES}">GitHub</a>${t.problems.split('GitHub')[1]}</p>
</section>
${footer(lang)}`;
  return page({ lang, title: 'Dokumenti', body, nav: nav(lang, '/') });
}

function privacyBody(lang, days) {
  // The email_off comments stop Cloudflare's e-mail obfuscation, which needs a script our CSP forbids
  // (visitors would see "[email protected]").
  const mail = html`<!--email_off--><a href="mailto:${CONTACT}">${CONTACT}</a><!--/email_off-->`;
  if (lang === 'bs') {
    return html`
<article class="card prose">
<h1>Privatnost</h1>
<p class="lead">Aplikacije Dokumenti rade bez interneta. Osim provjere novih verzija u primjercima preuzetim s ove stranice ili s GitHuba, koju možete isključiti, ništa ne šalju dok to sami ne dozvolite.</p>
<p class="muted">Posljednja izmjena: 23. 12. 2026.</p>

<h2>Dijagnostika je isključena dok ne kažete „da“</h2>
<p>Aplikacija vas pita želite li slati anonimnu dijagnostiku. Dok ne pristanete, ne šalje se ništa (osim izvještaja o grešci koji sami odlučite poslati, vidi „Kada nešto pođe po zlu“). Ako pristanete, aplikacija povremeno šalje sljedeće:</p>
<ul>
  <li><strong>Nasumični ID instalacije</strong> koji aplikacija sama napravi. Nije povezan s vama, s vašim računarom ni s nalogom, i možete ga ponovo postaviti.</li>
  <li><strong>Podatke o aplikaciji i sistemu:</strong> naziv aplikacije, verziju i build, operativni sistem i njegovu verziju (npr. „macOS 15.1“), vrstu procesora (arm64 ili x64) i jezik aplikacije.</li>
  <li><strong>Pokretanje:</strong> da je aplikacija pokrenuta tog dana. Tako brojimo koliko se instalacija koristi dnevno.</li>
  <li><strong>Greške:</strong> vrstu greške, poruku greške i mjesto u programu gdje je nastala (stack trace). Aplikacija prije slanja iz poruke uklanja putanje do foldera, nazive datoteka, web adrese, e-mail adrese, duge brojeve i sav tekst pod navodnicima; server dodatno briše korisnička imena iz putanja i e-mail adrese.</li>
  <li><strong>Uz grešku, ono što joj je prethodilo:</strong> posljednje radnje koje ste uradili u aplikaciji (do 30, po nazivu, npr. „umetni sliku“ ili tipka Backspace, i koliko je to bilo prije greške; nikad ono što ste upisali) i tehničke podatke o strukturi dokumenta u tom trenutku (npr. koliko ima pasusa, tabela ili listova, u kakvom se dijelu dokumenta nalazio kursor, format i okvirnu veličinu dokumenta te, ako se datoteka nije mogla otvoriti ili spremiti, kojim programom i kojom verzijom je napravljena i koje vrste dijelova sadrži). Nikad njegov tekst, brojeve, imena ni naziv datoteke. Uz to: odakle je aplikacija instalirana (s ove stranice ili s GitHuba, iz Mac App Storea ili iz Microsoft Storea), verziju Electrona i Chromiuma, jezik sistema, koliko je prozora otvoreno, koliko dugo aplikacija radi i okvirno koliko memorije ima računar i koliko je slobodno.</li>
  <li><strong>Korištenje funkcija:</strong> brojače po naredbi, npr. „umetni red: 12“. Ne i šta ste upisali.</li>
  <li><strong>Otvaranje i spremanje datoteka:</strong> format (npr. xlsx), da li je uspjelo, kratku oznaku vrste greške i okvirnu veličinu (manje od 1 MB, 1–10 MB, više od 10 MB).</li>
</ul>
<p><strong>Nikad se ne prikuplja:</strong> sadržaj dokumenata, nazivi datoteka i foldera, vaše ime, e-mail adresa, podaci o nalogu, hardverski ili reklamni identifikatori uređaja (nasumični ID instalacije iznad je ono što prodavnice aplikacija nazivaju ID-om uređaja) niti vaša IP adresa. Server vidi IP adresu kao dio svake internet veze, ali je ne sprema: koristi je samo u memoriji, u izmiješanom obliku, da ograniči zloupotrebu, i zaboravlja je nakon ponovnog pokretanja.</p>

<h2>Koliko dugo čuvamo podatke</h2>
<p>Podaci vezani uz ID instalacije čuvaju se ${days} dana. Od izvještaja o greškama server za svaku vrstu greške zadržava samo 5 najnovijih. Nakon toga se spajaju u dnevne zbirne brojke bez ikakvog ID-a (npr. „120 instalacija na dan 3. 5.“) i brišu. Iz zbirnih brojki se ne može saznati ništa o pojedinoj instalaciji.</p>

<h2>Kako isključiti i obrisati podatke</h2>
<p>Dijagnostiku možete isključiti u postavkama aplikacije, kad god želite. Tamo je i dugme za brisanje vaših dijagnostičkih podataka: ono briše sve što je na serveru spremljeno uz vaš ID instalacije. Ostaju samo zbirne brojke koje ne sadrže nijedan ID.</p>

<h2>Kada nešto pođe po zlu</h2>
<p>Ako aplikacija naiđe na grešku (na primjer, prestane raditi ili se datoteka ne može otvoriti, sačuvati, izvesti ili odštampati), može vas pitati želite li poslati izvještaj. Ništa se ne šalje dok ne pritisnete „Pošalji izvještaj“, bez obzira na to da li je dijagnostika uključena ili isključena, a prije toga možete otvoriti „Pogledaj šta se šalje“ i pročitati tačan izvještaj.</p>
<p>Izvještaj sadrži ono što sadrži i dijagnostički izvještaj o grešci (poruku greške i stek bez putanja, imena i e-mail adresa, aplikaciju, sistem i verziju, posljednje radnje prije greške kao nazive, npr. key.enter ili file.save) i dodatne tehničke detalje o grešci: strukturu oko mjesta greške kao nazive elemenata i tipova, uz samo vrstu i dužinu svake vrijednosti, za datoteku koja se nije mogla otvoriti spisak njenih unutrašnjih dijelova s veličinama i nazive njenih XML elemenata, posljednje redove grešaka i upozorenja iz dnevnika aplikacije, podatke o grafici i ekranima te neke postavke kao uključeno/isključeno. Nikada ne sadrži sadržaj dokumenata, vrijednosti ili tekst ćelija, nazive listova, datoteka ili foldera, putanje, spisak nedavnih datoteka niti samu datoteku: nijedna datoteka se nikada ne šalje.</p>
<p>Ako upišete napomenu u „Šta ste radili?“, šalje se onako kako ste je napisali, bez putanja do datoteka i e-mail adresa, zato ne upisujte ništa lično. Kada je dijagnostika uključena, izvještaj nosi vaš anonimni dijagnostički ID, pa ga „Obriši moje dijagnostičke podatke“ također briše; kada je isključena, ne nosi nikakav identifikator. Izvještaji se čuvaju kao i uzorci grešaka (${days} dana), najviše posljednjih 10 po grešci.</p>

<h2>Provjera novih verzija</h2>
<p>Aplikacije preuzete s ove stranice ili s GitHuba provjeravaju ima li nova verzija tako što ovaj server pitaju za broj najnovije verzije. Pri tome šalju samo naziv aplikacije, njenu verziju i vrstu sistema (macOS ili Windows, arm64 ili x64), jezik aplikacije (da bi opis novosti stigao na tom jeziku), te da li je to prva provjera te aplikacije uopšte i njena prva provjera tog dana. Provjeru možete isključiti u postavkama aplikacije. Server čuva samo dnevne zbirne brojke: koliko je aplikacija provjeravalo, po aplikaciji, verziji i vrsti sistema, i koliko ih je provjeravalo prvi put. Uz te brojke se ne čuva nijedan identifikator, IP adresa ni vrijeme, samo datum. Nove verzije se preuzimaju s GitHuba.</p>
<p>Primjerci instalirani iz Mac App Storea ili Microsoft Storea ne provjeravaju nove verzije na ovom serveru: njih ažurira sama prodavnica. Dijagnostika uz pristanak, izvještaji o greškama, „Prijavi problem“ i, u Skripti, AI prijedlozi rade isto u svakom primjerku.</p>

<h2>AI prijedlozi u Skripti su isključeni dok ih ne uključite</h2>
<p>Skripta može predložiti Treatment scene: kratak opis onoga što se u sceni dešava. Druge aplikacije Dokumenti to nemaju. AI prijedlozi su isključeni dok ih ne uključite: Skripta vas pita kad prvi put zatražite prijedlog, a možete ih uključiti i u Postavkama ▸ AI prijedlozi. Tamo ih možete isključiti kad god želite. Dok su isključeni, Skripta za njih ne šalje ništa.</p>
<p>Svaki put kad zatražite prijedlog, Skripta šalje sljedeće Dokumenti AI servisu, koji OMNITASK pokreće na Cloudflareu:</p>
<ul>
  <li><strong>Scenu:</strong> njen naslov i tekst (radnju, imena likova, dijaloge i ostale elemente scenarija u toj sceni, ali ne bilješke ni postojeći Treatment).</li>
  <li><strong>Kratak uzorak scenarija:</strong> do oko 1.200 znakova radnje i dijaloga s početka scenarija, da bi Treatment bio napisan na jeziku scenarija.</li>
  <li><strong>Nasumični AI identifikator</strong> koji Skripta napravi kad prvi put uključite AI prijedloge. Služi samo za AI prijedloge: za brojanje dnevnog besplatnog ograničenja i za razlikovanje instalacija u zapisu zahtjeva opisanom niže. Nije povezan s vama ni s ID-om instalacije za dijagnostiku.</li>
  <li><strong>Verziju aplikacije i jezik aplikacije.</strong></li>
</ul>
<p>Servis prosljeđuje naslov i tekst scene te uzorak API-ju Claude kompanije Anthropic, koji piše Treatment. Anthropic taj tekst obrađuje za nas kao obrađivač, prema svojim uslovima za API: pogledajte <a href="${ANTHROPIC_PRIVACY}">Anthropicovu politiku privatnosti</a> i <a href="${ANTHROPIC_TERMS}">komercijalne uslove</a>. Prema tim uslovima Anthropic može tekst koji primi i Treatment koji napiše čuvati ograničeno vrijeme, npr. radi otkrivanja zloupotrebe. AI identifikator, verzija, jezik i vaša IP adresa se Anthropicu ne šalju.</p>
<p>Dokumenti AI servis ne sprema i ne bilježi u logove tekst scene, uzorak ni Treatment. Čuva samo dnevne zbirne brojke za cijeli servis (zahtjevi, napisani prijedlozi, potrošeni tokeni), uz datum i bez ikakvog identifikatora, oko 13 mjeseci. Radi dnevnog besplatnog ograničenja čuva i izmiješan oblik (hash s tajnim dodatkom) AI identifikatora i vaše IP adrese, uz broj prijedloga tog dana. Taj zapis ostaje taj dan i sljedeći (po UTC vremenu) i briše se s prvim zahtjevom servisu nakon toga, obično nakon oko dva dana. Za svaki AI zahtjev servis bilježi i vrijeme, zemlju, verziju aplikacije, operativni sistem, jezik, ishod i veličinu zahtjeva te prvih nekoliko znakova izmiješanog oblika AI identifikatora (dovoljno da se razlikuju zahtjevi s različitih instalacija). Taj zapis se čuva 90 dana, bez teksta i bez IP adrese. Cloudflare kao pružalac hostinga obrađuje zahtjev i vidi vašu IP adresu, kao kod svake stranice koju poslužuje (<a href="${CLOUDFLARE_PRIVACY}">Cloudflareova politika privatnosti</a>); njegovo ograničenje broja zahtjeva dobija samo izmiješan oblik IP adrese.</p>
<p>AI prijedlozi su besplatni, uz dnevno ograničenje, i ne traže nalog ni plaćanje. Prijedloge piše umjetna inteligencija i mogu biti pogrešni: pročitajte ih prije nego što ih zadržite.</p>

<h2>Prijava problema i prijedlozi postaju javni</h2>
<p>Ono što pošaljete kroz obrazac „Prijavi problem“ u aplikaciji postaje <strong>javni issue na GitHubu</strong> u repozitoriju <a href="${ISSUES}">omnitaskba/dokumenti</a>: naslov, opis, verzija aplikacije, operativni sistem i jezik. Ne upisujte lične podatke. Naš server ne čuva tekst prijave, samo broj issuea. Ako želite da se prijava ukloni, pišite nam. Ako slanje ne uspije, aplikacija može prijavu otvoriti već popunjenu u pregledniku; tada je sami šaljete na GitHubu, sa svojim GitHub nalogom.</p>

<h2>Ova stranica</h2>
<p>Ova web stranica ne koristi kolačiće (osim prijave za administratora), analitiku ni vanjske fontove i skripte. Web stranica dokumenti.omnitask.ba poslužuje se preko Cloudflarea, koji kao pružalac hostinga i proxyja vidi IP adrese posjetilaca (<a href="${CLOUDFLARE_PRIVACY}">Cloudflareova politika privatnosti</a>).</p>

<h2>Kontakt</h2>
<p>OMNITASK d.o.o. Sarajevo, ${mail}.</p>
<p>Pogledajte i <a href="/terms?lang=bs">Uslove korištenja</a>.</p>
</article>`;
  }
  return html`
<article class="card prose">
<h1>Privacy</h1>
<p class="lead">The Dokumenti apps work without an internet connection. Apart from a check for new versions in copies downloaded from this website or from GitHub, which you can turn off, they send nothing unless you allow it.</p>
<p class="muted">Last updated: 23 December 2026.</p>

<h2>Diagnostics are off unless you say yes</h2>
<p>The app asks whether you want to send anonymous diagnostics. Until you agree, nothing is sent (except an error report you choose to send, see “When something goes wrong”). If you agree, the app sends the following from time to time:</p>
<ul>
  <li><strong>A random install ID</strong> that the app makes up itself. It is not linked to you, your computer or any account, and you can reset it.</li>
  <li><strong>App and system details:</strong> app name, version and build, operating system and its version (for example “macOS 15.1”), processor type (arm64 or x64) and the app’s language.</li>
  <li><strong>Starts:</strong> that the app was started on a given day. This is how we count how many installs are in use each day.</li>
  <li><strong>Errors:</strong> the kind of error, the error message and where in the program it happened (the stack trace). Before sending, the app removes folder paths, file names, web addresses, e-mail addresses, long numbers and any quoted text from the message; the server also removes user names from paths and e-mail addresses.</li>
  <li><strong>With an error, what led to it:</strong> the last actions you took in the app (up to 30, by name, such as “insert image” or the Backspace key, and how long before the error; never what you typed), and technical facts about the document’s structure at that moment (such as how many paragraphs, tables or sheets it has, what kind of part of the document the cursor was in, the document’s format and rough size and, if a file could not be opened or saved, which program and version created it and what kinds of parts it contains). Never its text, numbers, names or file name. Also: where the app was installed from (this website or GitHub, the Mac App Store or the Microsoft Store), the Electron and Chromium versions, the system language, how many windows are open, how long the app has been running and roughly how much memory the computer has and how much is free.</li>
  <li><strong>Feature use:</strong> counters per command, for example “insert row: 12”. Not what you typed.</li>
  <li><strong>Opening and saving files:</strong> the format (for example xlsx), whether it worked, a short error category and a rough size (under 1 MB, 1–10 MB, over 10 MB).</li>
</ul>
<p><strong>Never collected:</strong> document contents, file or folder names, your name, e-mail address, account details, hardware or advertising identifiers of your device (the random install ID above is what app stores call a device ID) or your IP address. The server sees an IP address as part of any internet connection but does not store it: it uses a scrambled form only in memory to limit abuse, and forgets it when it restarts.</p>

<h2>How long we keep it</h2>
<p>Data tied to an install ID is kept for ${days} days. Of the error reports, the server keeps only the 5 latest for each kind of error. After that it is merged into daily totals without any ID (for example “120 installs on 3 May”) and deleted. The totals say nothing about any single install.</p>

<h2>How to turn it off and delete your data</h2>
<p>You can turn diagnostics off in the app’s settings at any time. The same place has a button to delete your diagnostics data: it deletes everything the server stored with your install ID. Only the totals that contain no ID remain.</p>

<h2>When something goes wrong</h2>
<p>If an app runs into an error (for example it crashes, or a file could not be opened, saved, exported or printed), it may ask whether you want to send a report. Nothing is sent unless you press Send report, whether diagnostics are on or off, and you can first open “See what is sent” to read the exact report.</p>
<p>The report contains what a diagnostics error report contains (the error message and stack with paths, names and e-mail addresses removed, the app, system and version, the last actions before the error as names such as key.enter or file.save) plus more technical detail about the failure: the structure around it as element and type names with only the kind and length of each value, for a file that failed to open the list of its internal parts with their sizes and their XML element names, recent error and warning lines from the app’s log, graphics and display facts, and some settings as on/off values. It never contains document contents, cell values or text, sheet, file or folder names, paths, the list of recent files, or the file itself: no file is ever uploaded.</p>
<p>If you write a note in “What were you doing?”, it is sent as you wrote it, with file paths and e-mail addresses removed, so please leave out anything personal. With diagnostics on, the report carries your anonymous diagnostics ID, so “Delete my diagnostics data” also removes it; with diagnostics off it carries no identifier. Reports are kept like error samples (${days} days), at most the latest 10 per error.</p>

<h2>Checking for new versions</h2>
<p>The apps downloaded from this website or from GitHub check for updates by asking this server for the latest version number. They send only the app name, its version and the system type (macOS or Windows, arm64 or x64), the app’s language (so that the list of changes comes in that language), and whether this is the app’s first check ever and its first check of the day. You can turn this off in the app’s settings. The server keeps only daily totals: how many apps checked, by app, version and system type, and how many of them were checking for the first time. No identifier, IP address or time is stored with them, only the date. New versions are downloaded from GitHub.</p>
<p>Copies installed from the Mac App Store or the Microsoft Store do not check this server for updates: the store updates them. Opt-in diagnostics, error reports, “Report a problem” and, in Skripta, AI suggestions work the same in every copy.</p>

<h2>AI suggestions in Skripta are off unless you turn them on</h2>
<p>Skripta can suggest a summary of a scene for the treatment: a few sentences about what happens in it. No other Dokumenti app has this. AI suggestions are off until you turn them on: Skripta asks the first time you ask for a suggestion, and you can also turn them on in Settings ▸ AI suggestions. You can turn them off there at any time. While they are off, Skripta sends nothing for them.</p>
<p>Each time you ask for a suggestion, Skripta sends the following to the Dokumenti AI service, which OMNITASK runs on Cloudflare:</p>
<ul>
  <li><strong>The scene:</strong> its heading and text (action, character names, dialogue and the other script elements of that scene, but not its notes or an existing summary).</li>
  <li><strong>A short sample of the script:</strong> up to about 1,200 characters of action and dialogue from the start of the script, so that the summary is written in the script’s language.</li>
  <li><strong>A random AI identifier</strong> that Skripta makes up when you first turn AI suggestions on. It is used only for AI suggestions: to count the daily free limit and to tell installs apart in the request record described below. It is not linked to you or to the diagnostics install ID.</li>
  <li><strong>The app version and the app’s language.</strong></li>
</ul>
<p>The service passes the scene heading, text and sample to Anthropic’s Claude API, which writes the summary. Anthropic processes this text for us as a processor, under its own terms for the API: see <a href="${ANTHROPIC_PRIVACY}">Anthropic’s privacy policy</a> and <a href="${ANTHROPIC_TERMS}">commercial terms</a>. Under those terms Anthropic may keep the text it receives and the summary it writes for a limited time, for example to detect misuse. The AI identifier, app version, language and your IP address are not sent to Anthropic.</p>
<p>The Dokumenti AI service does not store or log scene text, samples or summaries. It keeps only daily totals for the whole service (requests, summaries written, tokens used), with the date and no identifier, for about 13 months. For the daily free limit it also keeps a scrambled form (a salted hash) of the AI identifier and of your IP address, with that day’s count. These are kept for that day and the next (UTC) and deleted with the service’s first request after that, normally after about two days. For each AI request the service also records the time, country, app version, operating system, language, result and size of the request, and the first few characters of the scrambled AI identifier (enough to tell requests from different installs apart). This record is kept for 90 days, without the text and without the IP address. Cloudflare, as the hosting provider, handles the request and sees your IP address, as with any site it serves (<a href="${CLOUDFLARE_PRIVACY}">Cloudflare’s privacy policy</a>); its rate limiter gets only the scrambled form of the IP address.</p>
<p>AI suggestions are free within a daily limit, with no account and no payment. The suggestions are generated text and can be wrong: read them before you keep them.</p>

<h2>Problem reports and requests are public</h2>
<p>What you send through “Report a problem” in the app becomes a <strong>public GitHub issue</strong> in <a href="${ISSUES}">omnitaskba/dokumenti</a>: the title, description, app version, operating system and language. Do not include personal details. Our server does not keep the text, only the issue number. If you want a report removed, write to us. If sending fails, the app can open the report pre-filled in your browser instead; you then submit it on GitHub yourself, under your GitHub account.</p>

<h2>This website</h2>
<p>This website uses no cookies (except the administrator’s login), no analytics and no external fonts or scripts. The website dokumenti.omnitask.ba is served through Cloudflare, which, as the hosting and proxy provider, sees visitors’ IP addresses (<a href="${CLOUDFLARE_PRIVACY}">Cloudflare’s privacy policy</a>).</p>

<h2>Contact</h2>
<p>OMNITASK d.o.o. Sarajevo, ${mail}.</p>
<p>See also the <a href="/terms">Terms of use</a>.</p>
</article>`;
}

export function renderPrivacy(lang, days) {
  const body = html`${privacyBody(lang, days)}${footer(lang)}`;
  return page({ lang, title: lang === 'bs' ? 'Privatnost · Dokumenti' : 'Privacy · Dokumenti', body, nav: nav(lang, '/privacy') });
}

// The AI limits quoted on the terms page (300 per install, 400 per IP address a day) are the live values in
// ai-relay/wrangler.toml (INSTALL_DAILY, IP_DAILY); update both together. The privacy page's AI section describes
// the Worker's per-request log (ai-relay/migrations/0002_request_log.sql, kept 90 days); keep them in step too.
const GPL = `${SOURCE}/blob/main/LICENSE`;
const AGPL = `${SOURCE}/blob/main/tekst/LICENSE`;

function termsBody(lang) {
  const mail = html`<!--email_off--><a href="mailto:${CONTACT}">${CONTACT}</a><!--/email_off-->`;
  if (lang === 'bs') {
    return html`
<article class="card prose">
<h1>Uslovi korištenja</h1>
<p class="lead">Aplikacije Dokumenti su besplatne i slobodan softver. Ovi uslovi objašnjavaju nekoliko pravila za njihovo korištenje i za online servise koji idu uz njih.</p>
<p class="muted">Posljednja izmjena: 23. 12. 2026.</p>

<h2>Ko smo mi</h2>
<p>Ove uslove daje OMNITASK d.o.o. Sarajevo, Bosna i Hercegovina („mi“), koji objavljuje aplikacije Dokumenti (Tabele, Slova, Skripta i XML Prikaz) i vodi ovu web stranicu.</p>

<h2>Aplikacije su slobodan softver</h2>
<p>Aplikacije su besplatne. Tabele, Skripta, XML Prikaz i njihov zajednički kod objavljeni su pod licencom <a href="${GPL}">GNU General Public License, verzija 3</a> (GPL-3.0-only), a Slova pod licencom <a href="${AGPL}">GNU Affero General Public License, verzija 3</a> (AGPL-3.0-only). Licenca uređuje kopiranje, mijenjanje i dalje dijeljenje softvera; izvorni kod je na <a href="${SOURCE}">GitHubu</a>. Ništa u ovim uslovima ne ograničava nijedno pravo koje vam licenca daje. Gdje se ovi uslovi i licenca razlikuju u pogledu softvera, vrijedi licenca.</p>
<p>Aplikacije sadrže komponente otvorenog koda drugih autora, pod njihovim licencama. Napomene o njima su u svakoj aplikaciji, pod O aplikaciji ▸ Napomene o softveru trećih strana.</p>

<h2>Bez garancije</h2>
<p>Aplikacije i servisi se daju „takvi kakvi jesu“, bez ikakve garancije, u mjeri u kojoj to zakon dozvoljava. Ne obećavamo da su bez grešaka, da će svaku datoteku ispravno otvoriti i spremiti, niti da odgovaraju nekoj posebnoj namjeni. Za svoje datoteke i njihove sigurnosne kopije odgovorni ste vi: čuvajte kopije važnih datoteka.</p>

<h2>Ograničenje odgovornosti</h2>
<p>U mjeri u kojoj to zakon dozvoljava, ne odgovaramo za štetu nastalu korištenjem aplikacija ili servisa ili nemogućnošću da ih koristite, uključujući izgubljene ili oštećene podatke, izgubljeni rad i izgubljenu dobit.</p>
<p>Ništa u ovim uslovima ne ograničava prava koja kao potrošač imate po obaveznim propisima svoje zemlje.</p>

<h2>Online servisi</h2>
<p>Aplikacije rade bez interneta. Neke funkcije koriste naše servere: provjera novih verzija (samo u primjercima preuzetim s ove stranice ili s GitHuba), dijagnostika ako na nju pristanete, izvještaj o grešci koji odlučite poslati, „Prijavi problem“ i, u Skripti, AI prijedlozi. Svi su neobavezni i besplatni. Možemo ih kad god promijeniti, ograničiti ili ugasiti i ne garantujemo da će biti dostupni.</p>
<p>Koristite ih pošteno: ne koristite ih automatizovano, ne šaljite im više nego što traži uobičajeno korištenje, ne zaobilazite njihova ograničenja i ne koristite ih da naštetite drugima ili servisu. Ono što pošaljete kroz „Prijavi problem“ postaje javni issue na GitHubu, pa šaljite samo ono što smijete objaviti.</p>
<p>Kako ovi servisi postupaju s podacima opisano je na stranici <a href="/privacy?lang=bs">Privatnost</a>.</p>

<h2>AI prijedlozi u Skripti</h2>
<p>AI prijedlozi su isključeni dok ih ne uključite. Kad zatražite prijedlog, scenu i kratak uzorak scenarija obrađuje Claude kompanije Anthropic. Prijedlozi su besplatni uz dnevno ograničenje: trenutno 300 prijedloga po instalaciji i 400 po IP adresi dnevno, uz ukupno ograničenje za cijeli servis. Ograničenja se poništavaju u ponoć po UTC vremenu; kad se dostignu, prijedlozi su nedostupni do sljedećeg dana. Ograničenja možemo promijeniti.</p>
<p>Prijedloge piše umjetna inteligencija i mogu biti pogrešni ili nepotpuni: pročitajte ih prije nego što ih zadržite. Za ono što zadržite u scenariju odgovorni ste vi. Šaljite samo tekst koji smijete poslati.</p>

<h2>Primjerci iz prodavnica aplikacija</h2>
<p>Ako aplikaciju instalirate iz Microsoft Storea ili Mac App Storea, za preuzimanje i za ažuriranja koja daje prodavnica vrijede i uslovi te prodavnice.</p>

<h2>Nazivi i logotipi</h2>
<p>Nazivi Dokumenti, Tabele, Slova, Skripta, XML Prikaz i OMNITASK i njihovi logotipi su naši; licence pokrivaju kod, ne nazive i logotipe.</p>

<h2>Izmjene ovih uslova</h2>
<p>Ove uslove možemo izmijeniti. Tada ažuriramo ovu stranicu i datum na njenom vrhu.</p>

<h2>Mjerodavno pravo</h2>
<p>Na ove uslove primjenjuje se pravo Bosne i Hercegovine, a nadležni su sudovi u Sarajevu. To vam ne oduzima zaštitu koju vam daju obavezni propisi o zaštiti potrošača u vašoj zemlji.</p>

<h2>Kontakt</h2>
<p>OMNITASK d.o.o. Sarajevo, ${mail}.</p>
</article>`;
  }
  return html`
<article class="card prose">
<h1>Terms of use</h1>
<p class="lead">The Dokumenti apps are free of charge and free software. These terms explain the few rules for using them and the online services that come with them.</p>
<p class="muted">Last updated: 23 December 2026.</p>

<h2>Who we are</h2>
<p>These terms are from OMNITASK d.o.o. Sarajevo, Bosnia and Herzegovina (“we”), which publishes the Dokumenti apps (Tabele, Slova, Skripta and XML Prikaz) and runs this website.</p>

<h2>The apps are free software</h2>
<p>The apps are free of charge. Tabele, Skripta, XML Prikaz and the code they share are licensed under the <a href="${GPL}">GNU General Public License, version 3</a> (GPL-3.0-only), and Slova under the <a href="${AGPL}">GNU Affero General Public License, version 3</a> (AGPL-3.0-only). The licence governs copying, modifying and redistributing the software; the source code is on <a href="${SOURCE}">GitHub</a>. Nothing in these terms restricts any right the licence gives you. Where these terms and the licence differ about the software, the licence prevails.</p>
<p>The apps include open-source components by other authors, under their own licences. Their notices are in each app, under About ▸ Third-party notices.</p>

<h2>No warranty</h2>
<p>The apps and services are provided “as is”, without any warranty, to the extent the law allows. We do not promise that they are free of errors, that they will open and save every file correctly, or that they suit any particular purpose. You are responsible for your files and their backups: keep copies of important files.</p>

<h2>Limitation of liability</h2>
<p>To the extent the law allows, we are not liable for any damage caused by using the apps or services or by being unable to use them, including lost or damaged data, lost work and lost profit.</p>
<p>Nothing in these terms limits the rights you have as a consumer under the mandatory law of your country.</p>

<h2>Online services</h2>
<p>The apps work without an internet connection. Some features use our servers: the update check (only in copies downloaded from this website or from GitHub), diagnostics if you agree to them, an error report you choose to send, “Report a problem” and, in Skripta, AI suggestions. All of them are optional and free. We may change, limit or stop them at any time, and we do not guarantee that they are available.</p>
<p>Use them fairly: do not use them in an automated way, do not send them more than normal use needs, do not get around their limits, and do not use them to harm others or the service. What you send through “Report a problem” becomes a public GitHub issue, so send only what you may publish.</p>
<p>How these services handle data is described on the <a href="/privacy">Privacy</a> page.</p>

<h2>AI suggestions in Skripta</h2>
<p>AI suggestions are off until you turn them on. When you ask for a suggestion, the scene and a short sample of the script are processed by Anthropic’s Claude. Suggestions are free within a daily limit: currently 300 suggestions per install and 400 per IP address a day, with an overall limit for the whole service. The limits reset at midnight UTC; when one is reached, suggestions are unavailable until the next day. We may change the limits.</p>
<p>The suggestions are written by AI and can be wrong or incomplete: read them before you keep them. You are responsible for what you keep in your script. Send only text you are allowed to send.</p>

<h2>Copies from an app store</h2>
<p>If you install an app from the Microsoft Store or the Mac App Store, that store’s terms also apply to the download and to the updates the store provides.</p>

<h2>Names and logos</h2>
<p>The names Dokumenti, Tabele, Slova, Skripta, XML Prikaz and OMNITASK and their logos are ours; the licences cover the code, not the names and logos.</p>

<h2>Changes to these terms</h2>
<p>We may change these terms. When we do, we update this page and the date at its top.</p>

<h2>Governing law</h2>
<p>These terms are governed by the law of Bosnia and Herzegovina, and the courts in Sarajevo have jurisdiction. This does not take away the protection that the mandatory consumer law of your country gives you.</p>

<h2>Contact</h2>
<p>OMNITASK d.o.o. Sarajevo, ${mail}.</p>
</article>`;
}

export function renderTerms(lang) {
  const body = html`${termsBody(lang)}${footer(lang)}`;
  return page({ lang, title: lang === 'bs' ? 'Uslovi korištenja · Dokumenti' : 'Terms of use · Dokumenti', body, nav: nav(lang, '/terms') });
}

export async function servePage(ctx, req, res, url, which) {
  const lang = pickLang(url, req);
  let out;
  if (which === 'privacy') out = renderPrivacy(lang, ctx.config.retentionDays);
  else if (which === 'terms') out = renderTerms(lang);
  else {
    const downloads = {};
    try {
      const data = await ctx.updates.get();
      for (const a of APPS) if (data?.apps[a.id]) downloads[a.id] = landingDownload(data.apps[a.id]);
    } catch { /* fall back to the releases page */ }
    out = renderLanding(lang, downloads);
  }
  sendHtml(res, 200, out, { 'cache-control': 'public, max-age=300', vary: 'Accept-Language', 'content-language': lang });
}
