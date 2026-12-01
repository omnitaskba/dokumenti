import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { start, batch, uuid } from './helpers.js';
import { hashPassword, verifyPassword } from '../src/auth.js';

const PASSWORD = 'correct horse battery';
let HASH;
before(async () => { HASH = await hashPassword(PASSWORD); });

const env = () => ({ ADMIN_PASSWORD_HASH: HASH, SESSION_SECRET: 'test-secret' });

function cookiesOf(res) {
  return res.headers.getSetCookie();
}
const pair = (setCookie) => setCookie.split(';')[0];

async function getLoginForm(s) {
  const r = await s.req('/admin/login');
  assert.equal(r.status, 200);
  const html = await r.text();
  const token = html.match(/name="csrf" value="([^"]+)"/)[1];
  const cookie = cookiesOf(r).find((c) => c.startsWith('__Host-dk_csrf='));
  return { token, cookie: pair(cookie) };
}

async function login(s, password = PASSWORD, opts = {}) {
  const { token, cookie } = await getLoginForm(s);
  return s.req('/admin/login', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie, origin: s.base, ...opts.headers },
    body: new URLSearchParams({ csrf: opts.token ?? token, password }).toString(),
  });
}

test('password hashing round trip', async () => {
  assert.match(HASH, /^scrypt:16384:8:1:[\w-]+:[\w-]+$/);
  assert.ok(await verifyPassword(PASSWORD, HASH));
  assert.ok(!(await verifyPassword('wrong', HASH)));
  assert.ok(!(await verifyPassword(PASSWORD, 'garbage')));
});

test('/admin redirects to login without a session', async () => {
  const s = await start({ env: env() });
  try {
    const r = await s.req('/admin');
    assert.equal(r.status, 303);
    assert.equal(r.headers.get('location'), '/admin/login');
    assert.equal((await s.req('/admin/errors/0123456789abcdef0123456789abcdef')).status, 303);
  } finally { await s.close(); }
});

test('wrong password is refused; right password sets a strict session cookie', async () => {
  const s = await start({ env: env() });
  try {
    const bad = await login(s, 'nope');
    assert.equal(bad.status, 401);
    assert.ok(!cookiesOf(bad).some((c) => c.startsWith('__Host-dk_session=')));

    const ok = await login(s);
    assert.equal(ok.status, 303);
    assert.equal(ok.headers.get('location'), '/admin');
    const sc = cookiesOf(ok).find((c) => c.startsWith('__Host-dk_session='));
    assert.ok(sc);
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.ok(sc.includes(flag), flag);

    const dash = await s.req('/admin', { headers: { cookie: pair(sc) } });
    assert.equal(dash.status, 200);
    assert.match(await dash.text(), /Active installs per day/);

    // tampered cookie is refused
    const tampered = pair(sc).replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));
    assert.equal((await s.req('/admin', { headers: { cookie: tampered } })).status, 303);
  } finally { await s.close(); }
});

test('login without ADMIN_PASSWORD_HASH never succeeds', async () => {
  const s = await start({ env: { ADMIN_PASSWORD_HASH: '' } });
  try {
    assert.equal((await login(s, '')).status, 401);
  } finally { await s.close(); }
});

test('login CSRF: missing/wrong token or cross-origin is refused', async () => {
  const s = await start({ env: env() });
  try {
    assert.equal((await login(s, PASSWORD, { token: 'forged' })).status, 403);
    assert.equal((await login(s, PASSWORD, { headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await login(s, PASSWORD, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
    // no csrf cookie at all
    const r = await s.req('/admin/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ csrf: 'x', password: PASSWORD }).toString(),
    });
    assert.equal(r.status, 403);
  } finally { await s.close(); }
});

test('login is rate limited per IP', async () => {
  const s = await start({ env: env() });
  try {
    const h = { 'cf-connecting-ip': '203.0.113.9' };
    for (let i = 0; i < 10; i++) assert.equal((await login(s, 'wrong', { headers: h })).status, 401);
    // even the right password is refused while limited
    const r = await login(s, PASSWORD, { headers: h });
    assert.equal(r.status, 429);
    assert.match(await r.text(), /Too many attempts/);
    s.clock.t += 15 * 60_000;
    assert.equal((await login(s, PASSWORD, { headers: h })).status, 303);
  } finally { await s.close(); }
});

test('logout requires the session CSRF token', async () => {
  const s = await start({ env: env() });
  try {
    const sc = pair(cookiesOf(await login(s)).find((c) => c.startsWith('__Host-dk_session=')));
    const dash = await (await s.req('/admin', { headers: { cookie: sc } })).text();
    const token = dash.match(/name="csrf" value="([^"]+)"/)[1];
    const post = (csrf) => s.req('/admin/logout', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: sc, origin: s.base },
      body: `csrf=${encodeURIComponent(csrf)}`,
    });
    assert.equal((await post('forged')).status, 403);
    assert.equal((await s.req('/admin', { headers: { cookie: sc } })).status, 200);
    assert.equal((await post(token)).status, 303);
    assert.equal((await s.req('/admin', { headers: { cookie: sc } })).status, 303); // session gone
    assert.equal((await s.req('/admin/logout')).status, 405);
  } finally { await s.close(); }
});

test('dashboard and error detail escape attacker-controlled strings', async () => {
  const s = await start({ env: env() });
  try {
    const evil = '<script>alert(1)</script><img src=x onerror=alert(2)>"\'';
    await s.post('/api/diagnostics', batch({ installId: uuid(), os: `macOS ${evil}` }, [
      { kind: 'start', t: '2026-12-01T10:00:00Z' },
      { kind: 'error', t: '2026-12-01T10:00:00Z', process: 'renderer', name: `X${evil}`, message: evil, stack: `Error\n    at ${evil} (a.js:1:1)` },
      { kind: 'usage', t: '2026-12-01T10:00:00Z', counts: { 'cell.bold': 2 } },
      { kind: 'file', t: '2026-12-01T10:00:00Z', action: 'open', format: 'xlsx', ok: false, errorClass: 'Bad' },
    ]));
    const sc = pair(cookiesOf(await login(s)).find((c) => c.startsWith('__Host-dk_session=')));
    const dash = await (await s.req('/admin', { headers: { cookie: sc } })).text();
    assert.ok(!dash.includes('<script>') && !dash.includes('<img'), 'no raw markup');
    assert.ok(dash.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.match(dash, /cell\.bold/);
    const fp = dash.match(/\/admin\/errors\/([0-9a-f]{32})/)[1];
    const detail = await (await s.req(`/admin/errors/${fp}`, { headers: { cookie: sc } })).text();
    assert.ok(!detail.includes('<script>') && !detail.includes('<img'));
    assert.ok(detail.includes('&lt;img src=x onerror=alert(2)&gt;&quot;&#39;'));
    assert.equal((await s.req('/admin/errors/nothex', { headers: { cookie: sc } })).status, 404);
    const d90 = await s.req('/admin?range=90', { headers: { cookie: sc } });
    assert.equal(d90.status, 200);
  } finally { await s.close(); }
});

test('dashboard shows a Releases table with missing assets', async () => {
  const D = 'https://github.com/omnitaskba/dokumenti/releases/download';
  const rel = (tag, names) => ({
    tag_name: tag, draft: false, prerelease: false, published_at: '2026-11-25T09:30:00Z',
    html_url: `https://github.com/omnitaskba/dokumenti/releases/tag/${tag}`, body: '',
    assets: names.map((name) => ({ name, state: 'uploaded', size: 1, browser_download_url: `${D}/${tag}/${name}` })),
  });
  const fetch = async () => new Response(JSON.stringify([
    rel('tabele-v1.0.2', ['Tabele-1.0.2-universal.dmg', 'Tabele-1.0.2-universal.zip', 'Tabele-1.0.2-win-x64-setup.exe']),
    rel('tekst-v1.0.1', ['Tekst-1.0.1-universal.dmg']),
  ]), { status: 200 });
  const s = await start({ env: env(), fetch });
  try {
    const sc = pair(cookiesOf(await login(s)).find((c) => c.startsWith('__Host-dk_session=')));
    const dash = await (await s.req('/admin', { headers: { cookie: sc } })).text();
    const section = dash.slice(dash.indexOf('<h2>Releases</h2>'), dash.indexOf('Recent feedback'));
    assert.match(section, /<th>dmg<\/th><th>zip<\/th><th>setup\.exe<\/th>/);
    assert.match(section, /<td>Tabele<\/td><td><a href="[^"]+tabele-v1\.0\.2">1\.0\.2<\/a><\/td><td>2026-11-25 09:30<\/td>\s*<td>universal<\/td><td>universal<\/td><td>x64<\/td>/);
    assert.match(section, /<td>Tekst<\/td>.*1\.0\.1.*<td>universal<\/td><td><strong>missing<\/strong><\/td><td><strong>missing<\/strong><\/td>/s);
    assert.match(section, /<td>Prezentacije<\/td><td colspan="5" class="muted">No release<\/td>/);
    assert.match(section, /GitHub data from/);
  } finally { await s.close(); }
});
