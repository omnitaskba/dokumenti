// Update feed: GET /api/updates/<app> (JSON for the apps) and
// GET /api/updates/<app>/squirrel (Electron autoUpdater / Squirrel.Mac format).
//
// The source of truth is the GitHub releases list of GITHUB_REPO, cached in
// memory. An update check must never break an app, so when GitHub is
// unreachable the last good data is served, and with no data at all the answer
// is "no update".
//
// Anonymous counting: a check may carry first=1 (the copy has never been
// counted) and/or daily=1 (its first check of the UTC day). They only add 1 to
// a daily total per app, version, platform and arch (install_counts); no install
// id, IP address, User-Agent or time of day is stored with them.

import { sendJson, SECURITY_HEADERS } from './http.js';
import { APPS, cleanMultiline } from './feedback.js';
import { dayOf } from './db.js';

const USER_AGENT = 'dokumenti-updates';
const NOTES_MAX = 4000;
const RETRY_AFTER_FAILURE_MS = 60_000;
export const UPDATE_CACHE_CONTROL = 'public, max-age=300';

const PLATFORMS = ['darwin', 'win32'];
const ARCHES = ['arm64', 'x64'];

// ---------- versions ----------

const SEMVER = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** Parses "1.2.3", "1.2.3-beta.1", "1.2.3+build" (no leading "v"); null if it does not parse. */
export function parseVersion(s) {
  if (typeof s !== 'string' || s.length > 64) return null;
  const m = SEMVER.exec(s);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split('.') : [], text: s };
}

/** Semver precedence: <0, 0, >0. Build metadata is ignored. */
export function compareVersions(a, b) {
  for (const k of ['major', 'minor', 'patch']) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  if (!a.pre.length || !b.pre.length) return b.pre.length - a.pre.length; // a release outranks its prereleases
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i], y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) { if (Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1; }
    else if (nx !== ny) return nx ? -1 : 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** "tabele-v1.0.1" → { app: "tabele", version }; null for other apps or unparseable tags. */
export function parseTag(tag) {
  const m = /^([a-z]+)-v(.+)$/.exec(String(tag ?? ''));
  if (!m || !Object.hasOwn(APPS, m[1])) return null;
  const version = parseVersion(m[2]);
  return version ? { app: m[1], version } : null;
}

// ---------- assets ----------

/** Architecture token in an asset name: "universal" | "arm64" | "x64" | null (none). */
function archOf(name) {
  const m = /(?:^|[-_. ])(universal|arm64|x64)(?=[-_. ]|$)/i.exec(name);
  return m ? m[1].toLowerCase() : null;
}

/** Classifies an asset by file name: dmg / zip (macOS) or exe (Windows installer). */
export function classifyAsset(name) {
  const n = String(name);
  if (/\.dmg$/i.test(n)) return { kind: 'dmg', platform: 'darwin', arch: archOf(n) };
  if (/\.zip$/i.test(n) && !/(?:^|[-_. ])win(?:32|64)?(?=[-_. ]|$)/i.test(n)) return { kind: 'zip', platform: 'darwin', arch: archOf(n) };
  if (/\.exe$/i.test(n)) return { kind: 'exe', platform: 'win32', arch: archOf(n) };
  return null;
}

/** Only download URLs of the configured repository are accepted. */
export function allowedAssetUrl(url, repo) {
  if (typeof url !== 'string' || url.length > 1000) return false;
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' || u.host !== 'github.com' || u.username || u.password || u.search || u.hash) return false;
  const prefix = `/${repo}/releases/download/`.toLowerCase();
  if (!u.pathname.toLowerCase().startsWith(prefix)) return false;
  // The URL parser resolves "..", so the prefix check above holds for the final path; reject encoded tricks too.
  return !/%2e|%2f|%5c/i.test(u.pathname) && url === u.href;
}

function allowedPageUrl(url, repo) {
  if (typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.host === 'github.com' && !u.search && !u.hash &&
      u.pathname.toLowerCase().startsWith(`/${repo}/releases/`.toLowerCase()) && url === u.href;
  } catch { return false; }
}

/**
 * Does the asset serve this architecture? Universal serves both; an asset with
 * no architecture in its name counts as x64 (electron-builder's naming).
 */
const servesArch = (asset, arch) => asset.arch === 'universal' || asset.arch === arch || (asset.arch === null && arch === 'x64');
// Prefer the arch-specific build (smaller), then universal, then unlabelled.
const archRank = (asset, arch) => (asset.arch === arch ? 0 : asset.arch === 'universal' ? 1 : 2);

function pickAsset(release, kind, arch) {
  const c = release.assets.filter((a) => a.kind === kind && servesArch(a, arch));
  c.sort((a, b) => archRank(a, arch) - archRank(b, arch));
  return c[0] || null;
}

const HEX64 = /^[0-9a-f]{64}$/i;

/**
 * sha256 of `asset` from the release body: a line "sha256(<asset name>)= <hex>"
 * (also "SHA256(…)=" / "SHA2-256(…)=", as openssl prints it)
 * naming it (exactly one such line), or else a single line "SHA-256: <hex>"
 * when the release has exactly one asset of that kind. Otherwise null.
 */
export function extractSha256(body, asset, assets) {
  const lines = String(body ?? '').split(/\r?\n/).map((l) => l.trim());
  const named = [];
  const generic = [];
  for (const l of lines) {
    let m = /^sha(?:-?|2-)256\s*\((.+)\)\s*=\s*([0-9a-f]+)$/i.exec(l);
    if (m) { if (m[1].trim() === asset.name && HEX64.test(m[2])) named.push(m[2].toLowerCase()); continue; }
    m = /^sha-?256\s*:\s*([0-9a-f]+)$/i.exec(l);
    if (m && HEX64.test(m[1])) generic.push(m[1].toLowerCase());
  }
  if (named.length) return named.length === 1 ? named[0] : null;
  const sameKind = assets.filter((a) => a.kind === asset.kind);
  if (generic.length === 1 && sameKind.length === 1 && sameKind[0] === asset) return generic[0];
  return null;
}

/** Release body as plain text for the app: control characters removed, at most 4000 characters. */
export function cleanNotes(body) {
  const t = cleanMultiline(String(body ?? '')).replace(/<!--[\s\S]*?-->/g, '').trim();
  const cps = [...t];
  return cps.length > NOTES_MAX ? cps.slice(0, NOTES_MAX - 1).join('') + '…' : t;
}

/**
 * GitHub's releases list → { tabele: [release, …newest first], … }. Drafts,
 * prereleases, other tags and assets outside the allow-list are dropped.
 */
export function normalizeReleases(list, repo) {
  const out = Object.fromEntries(Object.keys(APPS).map((a) => [a, []]));
  if (!Array.isArray(list)) return out;
  for (const r of list) {
    if (!r || typeof r !== 'object' || r.draft !== false || r.prerelease !== false) continue;
    const tag = parseTag(r.tag_name);
    if (!tag) continue;
    const assets = [];
    for (const a of Array.isArray(r.assets) ? r.assets : []) {
      if (!a || typeof a.name !== 'string' || !allowedAssetUrl(a.browser_download_url, repo)) continue;
      if (a.state !== undefined && a.state !== 'uploaded') continue;
      const c = classifyAsset(a.name);
      if (!c) continue;
      assets.push({
        name: a.name, url: a.browser_download_url, size: Number.isSafeInteger(a.size) ? a.size : null,
        downloads: Number.isSafeInteger(a.download_count) && a.download_count >= 0 ? a.download_count : 0, // GitHub's counter, admin only
        ...c,
      });
    }
    const published = typeof r.published_at === 'string' && !Number.isNaN(Date.parse(r.published_at))
      ? new Date(r.published_at).toISOString() : null;
    const release = {
      version: tag.version,
      tag: r.tag_name,
      published,
      page: allowedPageUrl(r.html_url, repo) ? r.html_url : `https://github.com/${repo}/releases`,
      notes: cleanNotes(r.body),
      assets,
    };
    for (const a of assets) if (a.kind === 'exe') a.sha256 = extractSha256(r.body, a, assets);
    out[tag.app].push(release);
  }
  for (const app of Object.keys(out)) out[app].sort((a, b) => compareVersions(b.version, a.version));
  return out;
}

/**
 * The answer for one client. The offered release is the newest one that has a
 * human installer (dmg / setup.exe) for this platform and architecture.
 */
export function findUpdate(releases, { version, platform, arch, feedBase, app }) {
  if (!releases || !releases.length) return { ok: true, update: false };
  const kind = platform === 'darwin' ? 'dmg' : 'exe';
  let best = null, installer = null;
  for (const r of releases) {
    const a = pickAsset(r, kind, arch);
    if (a) { best = r; installer = a; break; }
  }
  const latest = (best || releases[0]).version.text;
  if (!best || compareVersions(best.version, version) <= 0) return { ok: true, update: false, latest };

  let auto = null;
  if (platform === 'darwin') {
    if (pickAsset(best, 'zip', arch)) {
      const q = new URLSearchParams({ version: version.text, arch });
      auto = { kind: 'squirrel-mac', feed: `${feedBase}/api/updates/${app}/squirrel?${q}` };
    }
  } else {
    auto = { kind: 'installer', url: installer.url, sha256: installer.sha256 ?? null, size: installer.size };
  }
  return {
    ok: true,
    update: true,
    latest,
    notes: best.notes,
    published: best.published,
    page: best.page,
    download: installer.url,
    auto,
  };
}

/** Squirrel.Mac answer: null (→ 204) or the JSON body for the newest release with a zip for this arch. */
export function findSquirrel(releases, { version, arch }) {
  for (const r of releases || []) {
    const zip = pickAsset(r, 'zip', arch);
    if (!zip) continue;
    if (compareVersions(r.version, version) <= 0) return null;
    const body = { url: zip.url, name: r.version.text, notes: r.notes };
    if (r.published) body.pub_date = r.published;
    return body;
  }
  return null;
}

/**
 * For the landing page: { mac, win }. mac is the newest release's DMG (universal preferred) or that
 * release's page; win is the newest release's x64 installer (exe). Either is null when no release has one.
 */
export function landingDownload(releases) {
  let mac = null;
  let win = null;
  for (const r of releases || []) {
    if (!mac) {
      const dmgs = r.assets.filter((a) => a.kind === 'dmg');
      if (dmgs.length) {
        const universal = dmgs.find((a) => a.arch === 'universal');
        mac = universal ? universal.url : r.page;
      }
    }
    if (!win) win = pickAsset(r, 'exe', 'x64')?.url || null;
    if (mac && win) break;
  }
  return { mac, win };
}

// ---------- GitHub, cached ----------

export class UpdateFeed {
  constructor({ config, fetch, clock = () => Date.now(), log = () => {} }) {
    this.config = config;
    this.fetch = fetch;
    this.clock = clock;
    this.log = log;
    this.data = null; // { apps, fetchedAt }
    this.failedAt = -Infinity;
    this.lastError = null;
    this.inflight = null;
  }

  get ttlMs() { return this.config.updatesCacheSeconds * 1000; }

  /** Cached data (refreshed when older than the TTL), the last good data if GitHub fails, or null. */
  async get() {
    const t = this.clock();
    if (this.data && t - this.data.fetchedAt < this.ttlMs) return this.data;
    if (t - this.failedAt < Math.min(RETRY_AFTER_FAILURE_MS, this.ttlMs || RETRY_AFTER_FAILURE_MS)) return this.data;
    await this.refresh();
    return this.data;
  }

  /** One refresh at a time; concurrent callers share it. Never throws. */
  refresh() {
    if (!this.inflight) {
      this.inflight = this.load()
        .then((apps) => { this.data = { apps, fetchedAt: this.clock() }; this.lastError = null; })
        .catch((e) => {
          this.failedAt = this.clock();
          this.lastError = String(e?.message || e).slice(0, 200);
          this.log(`updates: github failed: ${this.lastError}`);
        })
        .finally(() => { this.inflight = null; });
    }
    return this.inflight;
  }

  async load() {
    const { githubToken, githubRepo } = this.config;
    if (!/^[\w.-]+\/[\w.-]+$/.test(githubRepo)) throw new Error('bad GITHUB_REPO');
    const url = `https://api.github.com/repos/${githubRepo}/releases?per_page=100`;
    const call = (token) => this.fetch(url, {
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': USER_AGENT,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(10_000),
    });
    let res = await call(githubToken);
    // The token may be scoped to issues only; the repository is public, so retry without it.
    if (githubToken && (res.status === 401 || res.status === 403 || res.status === 404)) {
      this.log(`updates: github status ${res.status} with token, retrying without`);
      res = await call('');
    }
    if (res.status !== 200) throw new Error(`status ${res.status}`);
    const list = await res.json();
    if (!Array.isArray(list)) throw new Error('not a list');
    return normalizeReleases(list, githubRepo);
  }
}

// ---------- handlers ----------

/** Validates the query; returns { value } or { field }. */
function readQuery(app, url, needPlatform) {
  if (!Object.hasOwn(APPS, app)) return { field: 'app' };
  const version = parseVersion(url.searchParams.get('version') ?? '');
  if (!version) return { field: 'version' };
  let platform = 'darwin';
  if (needPlatform) {
    platform = url.searchParams.get('platform');
    if (!PLATFORMS.includes(platform)) return { field: 'platform' };
  }
  const arch = url.searchParams.get('arch');
  if (!ARCHES.includes(arch)) return { field: 'arch' };
  return { value: { app, version, platform, arch } };
}

async function releasesFor(ctx, app) {
  try {
    const d = await ctx.updates.get();
    return d ? d.apps[app] : null;
  } catch {
    return null;
  }
}

/** The count flags of a check: only the exact value "1" counts, anything else is ignored. */
export function countFlags(url) {
  return { first: url.searchParams.get('first') === '1', daily: url.searchParams.get('daily') === '1' };
}

const COUNT_SQL = `INSERT INTO install_counts (day, app, version, platform, arch, first, daily) VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (day, app, version, platform, arch) DO UPDATE SET first = first + excluded.first, daily = daily + excluded.daily`;

/** Adds one valid check's flags to the day's totals. Never throws: counting must not affect the answer. */
export function countCheck(ctx, { app, version, platform, arch }, { first, daily }) {
  if (!first && !daily) return;
  try {
    ctx.db.prepare(COUNT_SQL).run(dayOf(ctx.now()), app, version.text, platform, arch, first ? 1 : 0, daily ? 1 : 0);
  } catch (e) {
    ctx.log(`updates: counting failed: ${String(e?.message || e).slice(0, 200)}`);
  }
}

export async function handleUpdateCheck(ctx, req, res, ipKey, app, url) {
  if (!ctx.limits.updates.hit(ipKey)) return sendJson(res, 429, { ok: false, error: 'rate_limited' });
  const { value, field } = readQuery(app, url, true);
  if (!value) return sendJson(res, 400, { ok: false, error: 'invalid', field });
  const flags = countFlags(url);
  const counting = req.method === 'GET' && (flags.first || flags.daily);
  const releases = await releasesFor(ctx, app);
  const out = findUpdate(releases, { ...value, feedBase: ctx.config.publicUrl });
  // A counted check must reach this server, so no shared cache (Cloudflare) may answer it from a stored copy.
  sendJson(res, 200, out, { 'cache-control': counting ? 'no-store' : UPDATE_CACHE_CONTROL });
  if (counting) countCheck(ctx, value, flags); // after the answer is sent: never slows or fails it
}

export async function handleSquirrel(ctx, req, res, ipKey, app, url) {
  if (!ctx.limits.updates.hit(ipKey)) return sendJson(res, 429, { ok: false, error: 'rate_limited' });
  const { value, field } = readQuery(app, url, false);
  if (!value) return sendJson(res, 400, { ok: false, error: 'invalid', field });
  const releases = await releasesFor(ctx, app);
  const out = findSquirrel(releases, value);
  if (out) return sendJson(res, 200, out, { 'cache-control': UPDATE_CACHE_CONTROL });
  res.writeHead(204, { ...SECURITY_HEADERS, 'cache-control': UPDATE_CACHE_CONTROL });
  res.end();
}
