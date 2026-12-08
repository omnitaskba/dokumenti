import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, githubMock } from './helpers.js';
import { neutraliseRefs, fenced } from '../src/feedback.js';

const valid = () => ({
  app: 'tabele', type: 'problem', title: 'Crash on save',
  description: 'Saving a file with two sheets crashes the app.',
  appVersion: '1.0.1', os: 'macOS 15.1', locale: 'en', website: '',
});

test('valid feedback creates the right GitHub issue', async () => {
  const gh = githubMock({ number: 7 });
  const s = await start({ fetch: gh, env: { GITHUB_TOKEN: 'secret-token-123' } });
  try {
    const r = await s.post('/api/feedback', valid());
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, number: 7, url: 'https://github.com/omnitaskba/dokumenti/issues/7' });
    assert.equal(gh.calls.length, 1);
    const { url, init, body } = gh.calls[0];
    assert.equal(url, 'https://api.github.com/repos/omnitaskba/dokumenti/issues');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['user-agent'], 'dokumenti-feedback');
    assert.equal(init.headers.authorization, 'Bearer secret-token-123');
    assert.equal(body.title, '[Tabele] Crash on save');
    assert.deepEqual(body.labels, ['problem', 'tabele', 'from-app']);
    assert.match(body.body, /Saving a file with two sheets/);
    assert.match(body.body, /\*\*App:\*\* Tabele/);
    assert.match(body.body, /\*\*Version:\*\* `1\.0\.1`/);
    assert.match(body.body, /\*\*OS:\*\* `macOS 15\.1`/);
    assert.match(body.body, /\*\*Language:\*\* English/);
    // stored: number only, no text
    const row = s.db.prepare('SELECT * FROM feedback_log').get();
    assert.equal(row.number, 7);
    assert.equal(row.app, 'tabele');
    assert.ok(!JSON.stringify(row).includes('Crash'));
    // token and body never logged
    assert.ok(!s.logs.join('\n').includes('secret-token-123'));
    assert.ok(!s.logs.join('\n').includes('Saving a file'));
  } finally { await s.close(); }
});

test('labels and display names for tekst/request (shown as Slova, label stays tekst), GITHUB_REPO override', async () => {
  const gh = githubMock();
  const s = await start({ fetch: gh, env: { GITHUB_REPO: 'someone/else' } });
  try {
    const r = await s.post('/api/feedback', { ...valid(), app: 'tekst', type: 'request', locale: 'bs' });
    assert.equal(r.status, 200);
    assert.equal(gh.calls[0].url, 'https://api.github.com/repos/someone/else/issues');
    assert.equal(gh.calls[0].body.title, '[Slova] Crash on save');
    assert.deepEqual(gh.calls[0].body.labels, ['request', 'tekst', 'from-app']);
    assert.match(gh.calls[0].body.body, /Bosanski/);
    assert.match(gh.calls[0].body.body, /\*\*App:\*\* Slova {2}\n/);
    assert.doesNotMatch(JSON.stringify(gh.calls[0].body), /Tekst/);
    // "slova" is a display name, not an app key
    assert.equal((await s.post('/api/feedback', { ...valid(), app: 'slova' })).status, 400);
  } finally { await s.close(); }
});

const invalidCases = [
  ['app', { app: 'word' }], ['type', { type: 'bug' }], ['title', { title: '  ab  ' }],
  ['title', { title: 'x'.repeat(121) }], ['title', { title: 5 }], ['description', { description: 'too short' }],
  ['description', { description: 'x'.repeat(5001) }], ['appVersion', { appVersion: 'v'.repeat(41) }],
  ['os', { os: 'o'.repeat(81) }], ['locale', { locale: 'de' }], ['locale', { locale: undefined }],
];
for (const [field, patch] of invalidCases) {
  test(`invalid ${field}: ${JSON.stringify(patch).slice(0, 40)}`, async () => {
    const gh = githubMock();
    const s = await start({ fetch: gh });
    try {
      const r = await s.post('/api/feedback', { ...valid(), ...patch });
      assert.equal(r.status, 400);
      assert.deepEqual(await r.json(), { ok: false, error: 'invalid', field });
      assert.equal(gh.calls.length, 0);
    } finally { await s.close(); }
  });
}

test('limits are inclusive, measured after trimming, in code points', async () => {
  const gh = githubMock();
  const s = await start({ fetch: gh });
  try {
    const r = await s.post('/api/feedback', { ...valid(), title: '  ' + 'č'.repeat(120) + '  ', description: ' ' + 'đ'.repeat(10) });
    assert.equal(r.status, 200);
  } finally { await s.close(); }
});

test('non-JSON, wrong content type, array body and oversize body', async () => {
  const gh = githubMock();
  const s = await start({ fetch: gh, env: { FEEDBACK_PER_IP: '100' } });
  try {
    assert.equal((await s.post('/api/feedback', '{nope')).status, 400);
    assert.equal((await s.post('/api/feedback', JSON.stringify(valid()), { 'content-type': 'text/plain' })).status, 400);
    assert.deepEqual(await (await s.post('/api/feedback', '[]')).json(), { ok: false, error: 'invalid', field: 'body' });
    const big = await s.post('/api/feedback', { ...valid(), description: 'x'.repeat(20000) });
    assert.equal(big.status, 413);
    assert.equal(gh.calls.length, 0);
    assert.equal((await s.req('/api/feedback')).status, 405);
  } finally { await s.close(); }
});

test('honeypot filled: 200 ok, nothing created', async () => {
  const gh = githubMock();
  const s = await start({ fetch: gh });
  try {
    const r = await s.post('/api/feedback', { ...valid(), website: 'http://spam.example' });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true });
    assert.equal(gh.calls.length, 0);
    assert.equal(s.db.prepare('SELECT count(*) AS n FROM feedback_log').get().n, 0);
  } finally { await s.close(); }
});

test('per-IP rate limit: 5 per 10 minutes, keyed by CF-Connecting-IP', async () => {
  const gh = githubMock();
  const s = await start({ fetch: gh });
  try {
    const a = { 'cf-connecting-ip': '203.0.113.1' };
    for (let i = 0; i < 5; i++) assert.equal((await s.post('/api/feedback', valid(), a)).status, 200);
    const r = await s.post('/api/feedback', valid(), a);
    assert.equal(r.status, 429);
    assert.deepEqual(await r.json(), { ok: false, error: 'rate_limited' });
    // another client is unaffected
    assert.equal((await s.post('/api/feedback', valid(), { 'cf-connecting-ip': '203.0.113.2' })).status, 200);
    // window passes
    s.clock.t += 10 * 60_000;
    assert.equal((await s.post('/api/feedback', valid(), a)).status, 200);
    assert.equal(gh.calls.length, 7);
  } finally { await s.close(); }
});

test('global daily cap stops issue creation, resets the next UTC day', async () => {
  const gh = githubMock();
  const s = await start({ fetch: gh, env: { FEEDBACK_DAILY_CAP: '3', FEEDBACK_PER_IP: '100' } });
  try {
    for (let i = 0; i < 3; i++) assert.equal((await s.post('/api/feedback', valid())).status, 200);
    assert.equal((await s.post('/api/feedback', valid())).status, 429);
    assert.equal(gh.calls.length, 3);
    s.clock.t += 24 * 3600_000;
    assert.equal((await s.post('/api/feedback', valid())).status, 200);
  } finally { await s.close(); }
});

test('upstream failures give 502 and do not count toward the cap', async () => {
  for (const gh of [githubMock({ status: 500 }), githubMock({ status: 401 }), githubMock({ status: new Error('net') })]) {
    const s = await start({ fetch: gh });
    try {
      const r = await s.post('/api/feedback', valid());
      assert.equal(r.status, 502);
      assert.deepEqual(await r.json(), { ok: false, error: 'upstream' });
      assert.equal(s.db.prepare('SELECT count(*) AS n FROM feedback_log').get().n, 0);
    } finally { await s.close(); }
  }
  const gh = githubMock();
  const s = await start({ fetch: gh, env: { GITHUB_TOKEN: '' } });
  try {
    assert.equal((await s.post('/api/feedback', valid())).status, 502);
    assert.equal(gh.calls.length, 0);
  } finally { await s.close(); }
});

test('mentions, refs, markdown, HTML and control chars are neutralised', async () => {
  const gh = githubMock();
  const s = await start({ fetch: gh });
  try {
    const r = await s.post('/api/feedback', {
      ...valid(),
      title: 'Hi @octocat see #12 <img src=x>\u202E\u0007',
      description: 'Ping @omnitaskba/team, fixes #1 and owner/repo#2 GH-3\n![x](https://evil.example/x.png) [click](https://evil.example)\n<script>alert(1)</script>\n```\nbreak out\n```\u0000',
      appVersion: '1.0 @me',
      os: 'macOS `#5` <b>',
    });
    assert.equal(r.status, 200);
    const { title, body } = gh.calls[0].body;
    assert.ok(!/@[a-z]/i.test(title) && !/#\d/.test(title), title);
    assert.ok(!title.includes('<') && !/[\u0000-\u001f\u202E]/.test(title));
    assert.ok(!/@[a-z]/i.test(body), 'no live mention');
    assert.ok(!/#\d/.test(body), 'no live issue ref');
    assert.ok(!/GH-\d/.test(body));
    assert.ok(!body.includes('\u0000'));
    // description is inside a fence longer than any backtick run in it
    assert.match(body, /^````text\n/);
    const fenceEnd = body.indexOf('\n````\n');
    assert.ok(fenceEnd > body.indexOf('![x]'), 'image markdown is inside the fence');
    assert.ok(fenceEnd > body.indexOf('<script>'), 'HTML is inside the fence');
    // footer values: no '<', no backtick break-out
    const footer = body.slice(fenceEnd);
    assert.ok(!footer.includes('<b>'));
    assert.match(footer, /\*\*OS:\*\* `macOS '#\u200B5' \uFF1Cb>`/);
  } finally { await s.close(); }
});

test('helpers', () => {
  assert.equal(neutraliseRefs('@a #1'), '@\u200Ba #\u200B1');
  assert.equal(fenced('a ``` b'), '````text\na ``` b\n````');
});
