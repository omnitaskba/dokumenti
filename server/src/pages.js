// Public pages: landing (/) and privacy (/privacy), English and Bosnian.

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
    privacy: 'Privacy', home: 'Dokumenti',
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
    privacy: 'Privatnost', home: 'Dokumenti',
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

function nav(lang, path) {
  const t = T[lang];
  const other = t.switchLang;
  return html`<nav class="topnav"><a href="/privacy${lang === 'bs' ? '?lang=bs' : ''}">${t.privacy}</a><a href="${path}?lang=${other}" lang="${other}" hreflang="${other}">${t.switchTo}</a></nav>`;
}

function footer(lang) {
  return html`<footer class="foot">${T[lang].footer} · <a href="${SOURCE}">GitHub</a> · <a href="/privacy${lang === 'bs' ? '?lang=bs' : ''}">${T[lang].privacy}</a></footer>`;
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
    <li><a href="/privacy${lang === 'bs' ? '?lang=bs' : ''}">${t.privacy}</a></li>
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
<p class="muted">Posljednja izmjena: 18. 12. 2026.</p>

<h2>Dijagnostika je isključena dok ne kažete „da“</h2>
<p>Aplikacija vas pita želite li slati anonimnu dijagnostiku. Dok ne pristanete, ne šalje se ništa. Ako pristanete, aplikacija povremeno šalje sljedeće:</p>
<ul>
  <li><strong>Nasumični ID instalacije</strong> koji aplikacija sama napravi. Nije povezan s vama, s vašim računarom ni s nalogom, i možete ga ponovo postaviti.</li>
  <li><strong>Podatke o aplikaciji i sistemu:</strong> naziv aplikacije, verziju i build, operativni sistem i njegovu verziju (npr. „macOS 15.1“), vrstu procesora (arm64 ili x64) i jezik aplikacije.</li>
  <li><strong>Pokretanje:</strong> da je aplikacija pokrenuta tog dana. Tako brojimo koliko se instalacija koristi dnevno.</li>
  <li><strong>Greške:</strong> vrstu greške, poruku greške i mjesto u programu gdje je nastala (stack trace). Aplikacija prije slanja uklanja putanje do foldera i nazive datoteka; server dodatno briše korisnička imena iz putanja i e-mail adrese.</li>
  <li><strong>Korištenje funkcija:</strong> brojače po naredbi, npr. „umetni red: 12“. Ne i šta ste upisali.</li>
  <li><strong>Otvaranje i spremanje datoteka:</strong> format (npr. xlsx), da li je uspjelo, kratku oznaku vrste greške i okvirnu veličinu (manje od 1 MB, 1–10 MB, više od 10 MB).</li>
</ul>
<p><strong>Nikad se ne prikuplja:</strong> sadržaj dokumenata, nazivi datoteka i foldera, vaše ime, e-mail adresa, podaci o nalogu, hardverski ili reklamni identifikatori uređaja (nasumični ID instalacije iznad je ono što prodavnice aplikacija nazivaju ID-om uređaja) niti vaša IP adresa. Server vidi IP adresu kao dio svake internet veze, ali je ne sprema: koristi je samo u memoriji, u izmiješanom obliku, da ograniči zloupotrebu, i zaboravlja je nakon ponovnog pokretanja.</p>

<h2>Koliko dugo čuvamo podatke</h2>
<p>Podaci vezani uz ID instalacije čuvaju se ${days} dana. Nakon toga se spajaju u dnevne zbirne brojke bez ikakvog ID-a (npr. „120 instalacija na dan 3. 5.“) i brišu. Iz zbirnih brojki se ne može saznati ništa o pojedinoj instalaciji.</p>

<h2>Kako isključiti i obrisati podatke</h2>
<p>Dijagnostiku možete isključiti u postavkama aplikacije, kad god želite. Tamo je i dugme za brisanje vaših dijagnostičkih podataka: ono briše sve što je na serveru spremljeno uz vaš ID instalacije. Ostaju samo zbirne brojke koje ne sadrže nijedan ID.</p>

<h2>Provjera novih verzija</h2>
<p>Aplikacije preuzete s ove stranice ili s GitHuba provjeravaju ima li nova verzija tako što ovaj server pitaju za broj najnovije verzije. Pri tome šalju samo naziv aplikacije, njenu verziju i vrstu sistema (macOS ili Windows, arm64 ili x64), jezik aplikacije (da bi opis novosti stigao na tom jeziku), te da li je to prva provjera te aplikacije uopšte i njena prva provjera tog dana. Provjeru možete isključiti u postavkama aplikacije. Server čuva samo dnevne zbirne brojke: koliko je aplikacija provjeravalo, po aplikaciji, verziji i vrsti sistema, i koliko ih je provjeravalo prvi put. Uz te brojke se ne čuva nijedan identifikator, IP adresa ni vrijeme, samo datum. Nove verzije se preuzimaju s GitHuba.</p>
<p>Primjerci instalirani iz Mac App Storea ili Microsoft Storea ne provjeravaju nove verzije na ovom serveru: njih ažurira sama prodavnica. Dijagnostika uz pristanak, „Prijavi problem“ i, u Skripti, AI prijedlozi rade isto u svakom primjerku.</p>

<h2>AI prijedlozi u Skripti su isključeni dok ih ne uključite</h2>
<p>Skripta može predložiti Treatment scene: kratak opis onoga što se u sceni dešava. Druge aplikacije Dokumenti to nemaju. AI prijedlozi su isključeni dok ih ne uključite: Skripta vas pita kad prvi put zatražite prijedlog, a možete ih uključiti i u Postavkama ▸ AI prijedlozi. Tamo ih možete isključiti kad god želite. Dok su isključeni, Skripta za njih ne šalje ništa.</p>
<p>Svaki put kad zatražite prijedlog, Skripta šalje sljedeće Dokumenti AI servisu, koji OMNITASK pokreće na Cloudflareu:</p>
<ul>
  <li><strong>Scenu:</strong> njen naslov i tekst (radnju, imena likova, dijaloge i ostale elemente scenarija u toj sceni, ali ne bilješke ni postojeći Treatment).</li>
  <li><strong>Kratak uzorak scenarija:</strong> do oko 1.200 znakova radnje i dijaloga s početka scenarija, da bi Treatment bio napisan na jeziku scenarija.</li>
  <li><strong>Nasumični AI identifikator</strong> koji Skripta napravi kad prvi put uključite AI prijedloge. Služi samo za AI prijedloge, za brojanje dnevnog besplatnog ograničenja, i nije povezan s vama ni s ID-om instalacije za dijagnostiku.</li>
  <li><strong>Verziju aplikacije i jezik aplikacije.</strong></li>
</ul>
<p>Servis prosljeđuje naslov i tekst scene te uzorak API-ju Claude kompanije Anthropic, koji piše Treatment. Anthropic taj tekst obrađuje za nas kao obrađivač, prema svojim uslovima za API: pogledajte <a href="${ANTHROPIC_PRIVACY}">Anthropicovu politiku privatnosti</a> i <a href="${ANTHROPIC_TERMS}">komercijalne uslove</a>. Prema tim uslovima Anthropic može tekst koji primi i Treatment koji napiše čuvati ograničeno vrijeme, npr. radi otkrivanja zloupotrebe. AI identifikator, verzija, jezik i vaša IP adresa se Anthropicu ne šalju.</p>
<p>Dokumenti AI servis ne sprema i ne bilježi u logove tekst scene, uzorak ni Treatment. Čuva samo dnevne zbirne brojke za cijeli servis (zahtjevi, napisani prijedlozi, potrošeni tokeni), uz datum i bez ikakvog identifikatora, oko 13 mjeseci. Radi dnevnog besplatnog ograničenja čuva i izmiješan oblik (hash s tajnim dodatkom) AI identifikatora i vaše IP adrese, uz broj prijedloga tog dana. Taj zapis ostaje taj dan i sljedeći (po UTC vremenu) i briše se s prvim zahtjevom servisu nakon toga, obično nakon oko dva dana. Cloudflare kao pružalac hostinga obrađuje zahtjev i vidi vašu IP adresu, kao kod svake stranice koju poslužuje (<a href="${CLOUDFLARE_PRIVACY}">Cloudflareova politika privatnosti</a>); njegovo ograničenje broja zahtjeva dobija samo izmiješan oblik IP adrese.</p>
<p>AI prijedlozi su besplatni, uz dnevno ograničenje, i ne traže nalog ni plaćanje. Prijedloge piše umjetna inteligencija i mogu biti pogrešni: pročitajte ih prije nego što ih zadržite.</p>

<h2>Prijava problema i prijedlozi postaju javni</h2>
<p>Ono što pošaljete kroz obrazac „Prijavi problem“ u aplikaciji postaje <strong>javni issue na GitHubu</strong> u repozitoriju <a href="${ISSUES}">omnitaskba/dokumenti</a>: naslov, opis, verzija aplikacije, operativni sistem i jezik. Ne upisujte lične podatke. Naš server ne čuva tekst prijave, samo broj issuea. Ako želite da se prijava ukloni, pišite nam. Ako slanje ne uspije, aplikacija može prijavu otvoriti već popunjenu u pregledniku; tada je sami šaljete na GitHubu, sa svojim GitHub nalogom.</p>

<h2>Ova stranica</h2>
<p>Ova web stranica ne koristi kolačiće (osim prijave za administratora), analitiku ni vanjske fontove i skripte. Web stranica dokumenti.omnitask.ba poslužuje se preko Cloudflarea, koji kao pružalac hostinga i proxyja vidi IP adrese posjetilaca (<a href="${CLOUDFLARE_PRIVACY}">Cloudflareova politika privatnosti</a>).</p>

<h2>Kontakt</h2>
<p>OMNITASK d.o.o. Sarajevo, ${mail}.</p>
</article>`;
  }
  return html`
<article class="card prose">
<h1>Privacy</h1>
<p class="lead">The Dokumenti apps work without an internet connection. Apart from a check for new versions in copies downloaded from this website or from GitHub, which you can turn off, they send nothing unless you allow it.</p>
<p class="muted">Last updated: 18 December 2026.</p>

<h2>Diagnostics are off unless you say yes</h2>
<p>The app asks whether you want to send anonymous diagnostics. Until you agree, nothing is sent. If you agree, the app sends the following from time to time:</p>
<ul>
  <li><strong>A random install ID</strong> that the app makes up itself. It is not linked to you, your computer or any account, and you can reset it.</li>
  <li><strong>App and system details:</strong> app name, version and build, operating system and its version (for example “macOS 15.1”), processor type (arm64 or x64) and the app’s language.</li>
  <li><strong>Starts:</strong> that the app was started on a given day. This is how we count how many installs are in use each day.</li>
  <li><strong>Errors:</strong> the kind of error, the error message and where in the program it happened (the stack trace). The app removes folder paths and file names before sending; the server also removes user names from paths and e-mail addresses.</li>
  <li><strong>Feature use:</strong> counters per command, for example “insert row: 12”. Not what you typed.</li>
  <li><strong>Opening and saving files:</strong> the format (for example xlsx), whether it worked, a short error category and a rough size (under 1 MB, 1–10 MB, over 10 MB).</li>
</ul>
<p><strong>Never collected:</strong> document contents, file or folder names, your name, e-mail address, account details, hardware or advertising identifiers of your device (the random install ID above is what app stores call a device ID) or your IP address. The server sees an IP address as part of any internet connection but does not store it: it uses a scrambled form only in memory to limit abuse, and forgets it when it restarts.</p>

<h2>How long we keep it</h2>
<p>Data tied to an install ID is kept for ${days} days. After that it is merged into daily totals without any ID (for example “120 installs on 3 May”) and deleted. The totals say nothing about any single install.</p>

<h2>How to turn it off and delete your data</h2>
<p>You can turn diagnostics off in the app’s settings at any time. The same place has a button to delete your diagnostics data: it deletes everything the server stored with your install ID. Only the totals that contain no ID remain.</p>

<h2>Checking for new versions</h2>
<p>The apps downloaded from this website or from GitHub check for updates by asking this server for the latest version number. They send only the app name, its version and the system type (macOS or Windows, arm64 or x64), the app’s language (so that the list of changes comes in that language), and whether this is the app’s first check ever and its first check of the day. You can turn this off in the app’s settings. The server keeps only daily totals: how many apps checked, by app, version and system type, and how many of them were checking for the first time. No identifier, IP address or time is stored with them, only the date. New versions are downloaded from GitHub.</p>
<p>Copies installed from the Mac App Store or the Microsoft Store do not check this server for updates: the store updates them. Opt-in diagnostics, “Report a problem” and, in Skripta, AI suggestions work the same in every copy.</p>

<h2>AI suggestions in Skripta are off unless you turn them on</h2>
<p>Skripta can suggest a summary of a scene for the treatment: a few sentences about what happens in it. No other Dokumenti app has this. AI suggestions are off until you turn them on: Skripta asks the first time you ask for a suggestion, and you can also turn them on in Settings ▸ AI suggestions. You can turn them off there at any time. While they are off, Skripta sends nothing for them.</p>
<p>Each time you ask for a suggestion, Skripta sends the following to the Dokumenti AI service, which OMNITASK runs on Cloudflare:</p>
<ul>
  <li><strong>The scene:</strong> its heading and text (action, character names, dialogue and the other script elements of that scene, but not its notes or an existing summary).</li>
  <li><strong>A short sample of the script:</strong> up to about 1,200 characters of action and dialogue from the start of the script, so that the summary is written in the script’s language.</li>
  <li><strong>A random AI identifier</strong> that Skripta makes up when you first turn AI suggestions on. It is used only for AI suggestions, to count the daily free limit, and is not linked to you or to the diagnostics install ID.</li>
  <li><strong>The app version and the app’s language.</strong></li>
</ul>
<p>The service passes the scene heading, text and sample to Anthropic’s Claude API, which writes the summary. Anthropic processes this text for us as a processor, under its own terms for the API: see <a href="${ANTHROPIC_PRIVACY}">Anthropic’s privacy policy</a> and <a href="${ANTHROPIC_TERMS}">commercial terms</a>. Under those terms Anthropic may keep the text it receives and the summary it writes for a limited time, for example to detect misuse. The AI identifier, app version, language and your IP address are not sent to Anthropic.</p>
<p>The Dokumenti AI service does not store or log scene text, samples or summaries. It keeps only daily totals for the whole service (requests, summaries written, tokens used), with the date and no identifier, for about 13 months. For the daily free limit it also keeps a scrambled form (a salted hash) of the AI identifier and of your IP address, with that day’s count. These are kept for that day and the next (UTC) and deleted with the service’s first request after that, normally after about two days. Cloudflare, as the hosting provider, handles the request and sees your IP address, as with any site it serves (<a href="${CLOUDFLARE_PRIVACY}">Cloudflare’s privacy policy</a>); its rate limiter gets only the scrambled form of the IP address.</p>
<p>AI suggestions are free within a daily limit, with no account and no payment. The suggestions are generated text and can be wrong: read them before you keep them.</p>

<h2>Problem reports and requests are public</h2>
<p>What you send through “Report a problem” in the app becomes a <strong>public GitHub issue</strong> in <a href="${ISSUES}">omnitaskba/dokumenti</a>: the title, description, app version, operating system and language. Do not include personal details. Our server does not keep the text, only the issue number. If you want a report removed, write to us. If sending fails, the app can open the report pre-filled in your browser instead; you then submit it on GitHub yourself, under your GitHub account.</p>

<h2>This website</h2>
<p>This website uses no cookies (except the administrator’s login), no analytics and no external fonts or scripts. The website dokumenti.omnitask.ba is served through Cloudflare, which, as the hosting and proxy provider, sees visitors’ IP addresses (<a href="${CLOUDFLARE_PRIVACY}">Cloudflare’s privacy policy</a>).</p>

<h2>Contact</h2>
<p>OMNITASK d.o.o. Sarajevo, ${mail}.</p>
</article>`;
}

export function renderPrivacy(lang, days) {
  const body = html`${privacyBody(lang, days)}${footer(lang)}`;
  return page({ lang, title: lang === 'bs' ? 'Privatnost · Dokumenti' : 'Privacy · Dokumenti', body, nav: nav(lang, '/privacy') });
}

export async function servePage(ctx, req, res, url, which) {
  const lang = pickLang(url, req);
  let out;
  if (which === 'privacy') out = renderPrivacy(lang, ctx.config.retentionDays);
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
