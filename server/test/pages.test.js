import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';
import { esc } from '../src/html.js';

test('landing renders in English and Bosnian', async () => {
  const s = await start();
  try {
    const en = await s.req('/');
    assert.equal(en.status, 200);
    const enHtml = await en.text();
    assert.match(enHtml, /<html lang="en">/);
    assert.match(enHtml, /Download Tabele/);
    assert.match(enHtml, /href="https:\/\/github.com\/omnitaskba\/dokumenti\/releases"/);
    assert.match(enHtml, /href="\/privacy"/);
    assert.match(enHtml, /macOS 13 or later \(Apple Silicon or Intel\) or Windows 10\/11 \(64-bit\)/);
    assert.match(enHtml, /Windows versions are not yet signed/);
    assert.match(enHtml, /href="https:\/\/github.com\/omnitaskba\/dokumenti#windows">How to install on Windows/);

    const bs = await (await s.req('/?lang=bs')).text();
    assert.match(bs, /<html lang="bs">/);
    assert.match(bs, /Preuzmi Tabele/);
    assert.match(bs, /uređuje/);
    assert.match(bs, /macOS 13 ili noviji \(Apple Silicon ili Intel\) ili Windows 10\/11 \(64-bitni\)/);
    assert.match(bs, /Verzije za Windows još nisu potpisane/);
    assert.match(bs, /#windows">Kako instalirati na Windowsu/);

    const al = await (await s.req('/', { headers: { 'accept-language': 'hr-HR,hr;q=0.9,en;q=0.5' } })).text();
    assert.match(al, /lang="bs"/);
    const al2 = await (await s.req('/', { headers: { 'accept-language': 'en;q=0.9,bs;q=0.5' } })).text();
    assert.match(al2, /lang="en"/);
    const forced = await (await s.req('/?lang=en', { headers: { 'accept-language': 'bs' } })).text();
    assert.match(forced, /lang="en"/);
  } finally { await s.close(); }
});

test('privacy renders in both languages with retention and contact', async () => {
  const s = await start({ env: { RETENTION_DAYS: '60' } });
  try {
    const en = await (await s.req('/privacy')).text();
    assert.match(en, /Diagnostics are off unless you say yes/);
    assert.match(en, /kept for 60 days/);
    assert.match(en, /hello@omnitask\.ba/);
    assert.match(en, /public GitHub issue/);
    const bs = await (await s.req('/privacy?lang=bs')).text();
    assert.match(bs, /Dijagnostika je isključena/);
    assert.match(bs, /čuvaju se 60 dana/);
    assert.match(bs, /javni issue na GitHubu/);
  } finally { await s.close(); }
});

test('privacy describes Skripta AI suggestions in both languages', async () => {
  const s = await start();
  try {
    const en = await (await s.req('/privacy')).text();
    assert.match(en, /AI suggestions in Skripta are off unless you turn them on/);
    assert.match(en, /Settings ▸ AI suggestions/);
    assert.match(en, /not linked to you or to the diagnostics install ID/);
    assert.match(en, /does not store or log scene text, samples or summaries/);
    assert.match(en, /about two days/);
    assert.match(en, /can be wrong/);
    const bs = await (await s.req('/privacy?lang=bs')).text();
    assert.match(bs, /AI prijedlozi u Skripti su isključeni dok ih ne uključite/);
    assert.match(bs, /Postavkama ▸ AI prijedlozi/);
    assert.match(bs, /ne sprema i ne bilježi u logove tekst scene/);
    assert.match(bs, /oko dva dana/);
    assert.match(bs, /Za svaki AI zahtjev servis bilježi i vrijeme, zemlju, verziju aplikacije, operativni sistem, jezik, ishod i veličinu zahtjeva/);
    assert.match(bs, /Taj zapis se čuva 90 dana, bez teksta i bez IP adrese\./);
    assert.match(en, /For each AI request the service also records the time, country, app version, operating system, language, result and size of the request/);
    assert.match(en, /This record is kept for 90 days, without the text and without the IP address\./);
    assert.match(bs, /mogu biti pogrešni/);
    for (const body of [en, bs]) {
      assert.match(body, /href="https:\/\/www\.anthropic\.com\/legal\/privacy"/);
      assert.match(body, /href="https:\/\/www\.anthropic\.com\/legal\/commercial-terms"/);
      assert.match(body, /href="https:\/\/www\.cloudflare\.com\/privacypolicy\/"/);
    }
  } finally { await s.close(); }
});

test('privacy says the website is served through Cloudflare, which sees visitors\' IP addresses', async () => {
  const s = await start();
  try {
    const en = await (await s.req('/privacy')).text();
    const bs = await (await s.req('/privacy?lang=bs')).text();
    const site = (body, heading) => body.slice(body.indexOf(heading), body.indexOf('<h2>', body.indexOf(heading) + 1));
    const enSite = site(en, '<h2>This website</h2>');
    const bsSite = site(bs, '<h2>Ova stranica</h2>');
    assert.match(enSite, /dokumenti\.omnitask\.ba is served through Cloudflare, which, as the hosting and proxy provider, sees visitors’ IP addresses/);
    assert.match(bsSite, /dokumenti\.omnitask\.ba poslužuje se preko Cloudflarea, koji kao pružalac hostinga i proxyja vidi IP adrese posjetilaca/);
    for (const part of [enSite, bsSite]) assert.match(part, /href="https:\/\/www\.cloudflare\.com\/privacypolicy\/"/);
  } finally { await s.close(); }
});

test('terms render in both languages with licence, warranty, services, law and contact', async () => {
  const s = await start();
  try {
    const enRes = await s.req('/terms');
    assert.equal(enRes.status, 200);
    assert.equal(enRes.headers.get('content-language'), 'en');
    const en = await enRes.text();
    assert.match(en, /<html lang="en">/);
    assert.match(en, /<h1>Terms of use<\/h1>/);
    assert.match(en, /Last updated: 23 December 2026/);
    assert.match(en, /GPL-3\.0-only/);
    assert.match(en, /AGPL-3\.0-only/);
    assert.match(en, /Nothing in these terms restricts any right the licence gives you\. Where these terms and the licence differ about the software, the licence prevails\./);
    assert.match(en, /provided “as is”, without any warranty, to the extent the law allows/);
    assert.match(en, /Nothing in these terms limits the rights you have as a consumer under the mandatory law of your country/);
    assert.match(en, /currently 300 suggestions per install and 400 per IP address a day/);
    assert.match(en, /can be wrong or incomplete/);
    assert.match(en, /that store’s terms also apply/);
    assert.match(en, /law of Bosnia and Herzegovina, and the courts in Sarajevo/);
    assert.match(en, /About ▸ Third-party notices/);
    assert.match(en, /href="\/privacy"/);

    const bsRes = await s.req('/terms?lang=bs');
    assert.equal(bsRes.status, 200);
    const bs = await bsRes.text();
    assert.match(bs, /<html lang="bs">/);
    assert.match(bs, /<h1>Uslovi korištenja<\/h1>/);
    assert.match(bs, /Posljednja izmjena: 23\. 12\. 2026\./);
    assert.match(bs, /Gdje se ovi uslovi i licenca razlikuju u pogledu softvera, vrijedi licenca\./);
    assert.match(bs, /„takvi kakvi jesu“, bez ikakve garancije/);
    assert.match(bs, /obaveznim propisima svoje zemlje/);
    assert.match(bs, /trenutno 300 prijedloga po instalaciji i 400 po IP adresi dnevno/);
    assert.match(bs, /pravo Bosne i Hercegovine, a nadležni su sudovi u Sarajevu/);
    assert.match(bs, /O aplikaciji ▸ Napomene o softveru trećih strana/);
    assert.match(bs, /href="\/privacy\?lang=bs"/);
    assert.match(bs, /href="\/terms\?lang=en"/);

    for (const body of [en, bs]) {
      assert.match(body, /hello@omnitask\.ba/);
      assert.match(body, /href="https:\/\/github\.com\/omnitaskba\/dokumenti\/blob\/main\/LICENSE"/);
      assert.match(body, /href="https:\/\/github\.com\/omnitaskba\/dokumenti\/blob\/main\/tekst\/LICENSE"/);
    }
    assert.equal((await s.req('/terms', { method: 'POST' })).status, 405);
  } finally { await s.close(); }
});

test('terms are linked from the landing page, nav, footer and privacy page', async () => {
  const s = await start();
  try {
    const count = (body, re) => (body.match(re) || []).length;
    const en = await (await s.req('/')).text();
    assert.ok(count(en, /href="\/terms">Terms of use</g) >= 2, 'landing: links list, footer');
    assert.match(en, /<nav class="topnav">.*href="\/terms">Terms</);
    const bs = await (await s.req('/?lang=bs')).text();
    assert.ok(count(bs, /href="\/terms\?lang=bs">Uslovi korištenja</g) >= 2);
    assert.match(bs, /<nav class="topnav">.*href="\/terms\?lang=bs">Uslovi</);
    const pEn = await (await s.req('/privacy')).text();
    assert.match(pEn, /See also the <a href="\/terms">Terms of use<\/a>/);
    const pBs = await (await s.req('/privacy?lang=bs')).text();
    assert.match(pBs, /Pogledajte i <a href="\/terms\?lang=bs">Uslove korištenja<\/a>/);
  } finally { await s.close(); }
});

test('security headers on pages, API and errors; no CORS; no inline script', async () => {
  const s = await start();
  try {
    for (const [path, init] of [['/', {}], ['/terms', {}], ['/healthz', {}], ['/nope', {}], ['/api/feedback', { method: 'POST', body: '{}' }], ['/admin/login', {}]]) {
      const r = await s.req(path, init);
      const csp = r.headers.get('content-security-policy');
      assert.ok(csp.includes("frame-ancestors 'none'"), path);
      assert.ok(csp.includes("default-src 'none'") && !csp.includes('unsafe-inline'), path);
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(r.headers.get('referrer-policy'), 'same-origin');
      assert.equal(r.headers.get('access-control-allow-origin'), null);
      const body = await r.text();
      assert.ok(!/<script/i.test(body), path);
      assert.ok(!/ style="/.test(body), path);
    }
  } finally { await s.close(); }
});

test('healthz, static files, 404 and 405', async () => {
  const s = await start();
  try {
    assert.deepEqual(await (await s.req('/healthz')).json(), { ok: true });
    const css = await s.req('/static/style.css');
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);
    assert.equal((await s.req('/static/../src/config.js')).status, 404);
    assert.equal((await s.req('/static/%2e%2e/package.json')).status, 404);
    assert.equal((await s.req('/nope')).status, 404);
    assert.equal((await s.req('/api/nope')).status, 404);
    assert.equal((await s.req('/', { method: 'POST' })).status, 405);
  } finally { await s.close(); }
});

test('esc covers all HTML-special characters', () => {
  assert.equal(esc(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
});
