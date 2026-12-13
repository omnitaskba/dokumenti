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

test('security headers on pages, API and errors; no CORS; no inline script', async () => {
  const s = await start();
  try {
    for (const [path, init] of [['/', {}], ['/healthz', {}], ['/nope', {}], ['/api/feedback', { method: 'POST', body: '{}' }], ['/admin/login', {}]]) {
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
