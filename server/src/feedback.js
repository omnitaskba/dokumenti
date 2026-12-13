// POST /api/feedback: user reports from the apps become GitHub issues.
// Validation and sanitising are ported from ../relay/src/index.js (the
// Cloudflare Worker variant) so both behave identically for the apps.

import { readBody, mediaType, sendJson, HttpError } from './http.js';
import { dayOf } from './db.js';

export const FEEDBACK_MAX_BYTES = 16 * 1024;
const USER_AGENT = 'dokumenti-feedback';

// Key → display name. The key is the machine identifier (issue label, DB rows, API paths) and never changes;
// Tekst was renamed Slova in 1.1.0, so its key stays "tekst" while issues and the dashboard say "Slova".
// XML Prikaz (an XML viewer) keeps its working key "xmlviewer" (folder, tags xmlviewer-v…, update feed).
export const APPS = { tabele: 'Tabele', tekst: 'Slova', prezentacije: 'Prezentacije', skripta: 'Skripta', xmlviewer: 'XML Prikaz' };
const TYPES = ['problem', 'request'];
const LOCALES = { en: 'English', bs: 'Bosanski' };
const ZWSP = '\u200B';

// ---------- sanitising ----------

// C0/C1 controls except \t and \n, plus invisible formatting characters that
// can disguise text (bidi overrides/isolates, zero-width chars, BOM, U+2028/9).
const CONTROL_MULTILINE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g;
const CONTROL_SINGLELINE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g;

/** Single-line field: control chars become spaces, whitespace collapsed. */
export function cleanLine(s) {
  return s.replace(CONTROL_SINGLELINE, ' ').replace(/\s+/g, ' ').trim();
}

/** Multi-line field: CRLF/CR normalised, other control chars removed. */
export function cleanMultiline(s) {
  return s.replace(/\r\n?/g, '\n').replace(CONTROL_MULTILINE, '').trim();
}

/**
 * Breaks GitHub @mentions and #123 / GH-123 / owner/repo#123 autolinks by
 * putting a zero-width space after every '@' and '#': nobody is notified and
 * no issue is cross-referenced, but the text reads the same.
 */
export function neutraliseRefs(s) {
  return s.replace(/@/g, '@' + ZWSP).replace(/#/g, '#' + ZWSP).replace(/\b(GH)-(\d)/gi, '$1-' + ZWSP + '$2');
}

function inlineCode(s) {
  const v = neutraliseRefs(s.replace(/`/g, "'").replace(/</g, '\uFF1C'));
  return v ? '`' + v + '`' : '_(none)_';
}

/**
 * The description goes into a fenced code block, which GitHub renders
 * verbatim: links, images, raw HTML and autolinks are inert. The fence is
 * longer than any backtick run in the text so the text cannot close it.
 */
export function fenced(text) {
  const runs = text.match(/`+/g) || [];
  const longest = runs.reduce((m, r) => Math.max(m, r.length), 0);
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}text\n${neutraliseRefs(text)}\n${fence}`;
}

/** Titles: refs neutralised, '<' and '>' replaced with full-width look-alikes. */
export function safeTitle(appName, title) {
  const t = neutraliseRefs(title).replace(/</g, '\uFF1C').replace(/>/g, '\uFF1E');
  return `[${appName}] ${t}`;
}

export function buildBody(f) {
  return [
    fenced(f.description),
    '',
    '---',
    `**App:** ${APPS[f.app]}  `,
    `**Version:** ${inlineCode(f.appVersion)}  `,
    `**OS:** ${inlineCode(f.os)}  `,
    `**Language:** ${LOCALES[f.locale]}`,
    '',
    '<sub>Sent from the app via dokumenti.omnitask.ba.</sub>',
  ].join('\n');
}

// ---------- validation ----------

const len = (s) => [...s].length; // code points

/** Returns { fields } or { field } naming the first invalid field. */
export function validateFeedback(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { field: 'body' };
  const { app, type, title, description, appVersion, os, locale } = data;
  if (typeof app !== 'string' || !Object.hasOwn(APPS, app)) return { field: 'app' };
  if (typeof type !== 'string' || !TYPES.includes(type)) return { field: 'type' };
  if (typeof title !== 'string') return { field: 'title' };
  const t = cleanLine(title);
  if (len(t) < 3 || len(t) > 120) return { field: 'title' };
  if (typeof description !== 'string') return { field: 'description' };
  const d = cleanMultiline(description);
  if (len(d) < 10 || len(d) > 5000) return { field: 'description' };
  if (typeof appVersion !== 'string') return { field: 'appVersion' };
  const v = cleanLine(appVersion);
  if (len(v) > 40) return { field: 'appVersion' };
  if (typeof os !== 'string') return { field: 'os' };
  const o = cleanLine(os);
  if (len(o) > 80) return { field: 'os' };
  if (typeof locale !== 'string' || !Object.hasOwn(LOCALES, locale)) return { field: 'locale' };
  return { fields: { app, type, title: t, description: d, appVersion: v, os: o, locale } };
}

// ---------- GitHub ----------

async function createIssue(ctx, f) {
  const { githubToken, githubRepo } = ctx.config;
  if (!githubToken || !/^[\w.-]+\/[\w.-]+$/.test(githubRepo)) return null;
  let res;
  try {
    res = await ctx.fetch(`https://api.github.com/repos/${githubRepo}/issues`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${githubToken}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'content-type': 'application/json',
        'user-agent': USER_AGENT,
      },
      body: JSON.stringify({
        title: safeTitle(APPS[f.app], f.title),
        body: buildBody(f),
        labels: [f.type, f.app, 'from-app'],
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    ctx.log('feedback: github network error');
    return null;
  }
  if (res.status !== 201) {
    ctx.log(`feedback: github status ${res.status}`);
    return null;
  }
  try {
    const issue = await res.json();
    if (typeof issue.number !== 'number' || typeof issue.html_url !== 'string') return null;
    if (!issue.html_url.startsWith('https://github.com/')) return null;
    return { number: issue.number, url: issue.html_url };
  } catch {
    return null;
  }
}

// ---------- handler ----------

export async function handleFeedback(ctx, req, res, ipKey) {
  if (!ctx.limits.feedback.hit(ipKey)) return sendJson(res, 429, { ok: false, error: 'rate_limited' });

  let raw;
  try {
    raw = await readBody(req, FEEDBACK_MAX_BYTES);
  } catch (e) {
    if (e instanceof HttpError) return sendJson(res, e.status, e.body);
    throw e;
  }
  if (mediaType(req) !== 'application/json') return sendJson(res, 400, { ok: false, error: 'invalid', field: 'body' });

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return sendJson(res, 400, { ok: false, error: 'invalid', field: 'body' });
  }

  // Honeypot: pretend success, create nothing.
  if (data && typeof data === 'object' && data.website !== undefined && data.website !== '') {
    return sendJson(res, 200, { ok: true });
  }

  const { fields, field } = validateFeedback(data);
  if (!fields) return sendJson(res, 400, { ok: false, error: 'invalid', field });

  const now = ctx.now();
  const today = dayOf(now);
  const { n } = ctx.db.prepare('SELECT count(*) AS n FROM feedback_log WHERE day = ?').get(today);
  if (n >= ctx.config.feedbackDailyCap) return sendJson(res, 429, { ok: false, error: 'rate_limited' });

  const issue = await createIssue(ctx, fields);
  if (!issue) return sendJson(res, 502, { ok: false, error: 'upstream' });

  ctx.db
    .prepare('INSERT INTO feedback_log (created_at, day, app, type, number, url) VALUES (?, ?, ?, ?, ?, ?)')
    .run(now.toISOString(), today, fields.app, fields.type, issue.number, issue.url);
  return sendJson(res, 200, { ok: true, number: issue.number, url: issue.url });
}
