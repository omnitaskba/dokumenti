// /admin: login, logout and the dashboard. Every stored string shown here was
// sent by a client and is attacker-controlled: it only reaches the page
// through html`` (escaped) interpolation.

import { html, page, lineChart, bar, ACCENTS, fmtNum } from './html.js';
import { readBody, mediaType, sendHtml, redirect, parseCookies, HttpError } from './http.js';
import { verifyPassword, safeEqual, Sessions, SESSION_COOKIE, LOGIN_CSRF_COOKIE, newToken, sameOrigin } from './auth.js';
import { dayOf } from './db.js';
import { APPS } from './feedback.js';

const FORM_MAX_BYTES = 4096;
const DAY_MS = 86_400_000;

export function currentSession(ctx, req) {
  return ctx.sessions.get(parseCookies(req)[SESSION_COOKIE]);
}

async function readForm(req) {
  const raw = await readBody(req, FORM_MAX_BYTES);
  if (mediaType(req) !== 'application/x-www-form-urlencoded') throw new HttpError(400, null);
  return new URLSearchParams(raw);
}

function adminNav(session) {
  if (!session) return '';
  return html`<nav class="topnav"><a href="/admin">Dashboard</a><form method="post" action="/admin/logout" class="inline"><input type="hidden" name="csrf" value="${session.csrf}"><button type="submit" class="linkish">Log out</button></form></nav>`;
}

function adminPage(title, body, session) {
  return page({ title: `${title} · Dokumenti admin`, body, nav: adminNav(session), bodyClass: 'admin' });
}

// ---------- login / logout ----------

function loginPage(token, message = '') {
  return adminPage(
    'Log in',
    html`<section class="card login">
  <h1>Admin</h1>
  ${message ? html`<p class="error" role="alert">${message}</p>` : ''}
  <form method="post" action="/admin/login">
    <input type="hidden" name="csrf" value="${token}">
    <label for="pw">Password</label>
    <input id="pw" name="password" type="password" autocomplete="current-password" required autofocus>
    <button type="submit" class="button">Log in</button>
  </form>
</section>`,
    null,
  );
}

function csrfCookie(token) {
  return `${LOGIN_CSRF_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=1800`;
}

export function showLogin(ctx, req, res, message = '', status = 200) {
  const token = newToken();
  sendHtml(res, status, loginPage(token, message), { 'set-cookie': csrfCookie(token) });
}

export async function handleLogin(ctx, req, res, ipKey) {
  if (!ctx.limits.login.hit(ipKey) || !ctx.limits.loginGlobal.hit('all')) {
    return showLogin(ctx, req, res, 'Too many attempts. Try again later.', 429);
  }
  let form;
  try {
    form = await readForm(req);
  } catch (e) {
    if (e instanceof HttpError) return showLogin(ctx, req, res, 'Invalid request.', e.status === 413 ? 413 : 400);
    throw e;
  }
  const cookieToken = parseCookies(req)[LOGIN_CSRF_COOKIE];
  if (!sameOrigin(req) || !safeEqual(form.get('csrf'), cookieToken)) {
    return showLogin(ctx, req, res, 'The form expired. Please try again.', 403);
  }
  const ok = ctx.config.adminPasswordHash && (await verifyPassword(form.get('password') || '', ctx.config.adminPasswordHash));
  if (!ok) return showLogin(ctx, req, res, 'Wrong password.', 401);
  const { cookie } = ctx.sessions.create();
  redirect(res, '/admin', { 'set-cookie': [ctx.sessions.cookieHeader(cookie), Sessions.clearCookie(LOGIN_CSRF_COOKIE)] });
}

export async function handleLogout(ctx, req, res) {
  const session = currentSession(ctx, req);
  let form;
  try {
    form = await readForm(req);
  } catch (e) {
    if (e instanceof HttpError) return sendHtml(res, 400, 'Bad request');
    throw e;
  }
  if (!session || !sameOrigin(req) || !safeEqual(form.get('csrf'), session.csrf)) {
    return sendHtml(res, 403, adminPage('Forbidden', html`<section class="card"><p>Forbidden.</p></section>`, null));
  }
  ctx.sessions.destroy(session.id);
  redirect(res, '/admin/login', { 'set-cookie': Sessions.clearCookie() });
}

// ---------- dashboard ----------

function lastDays(now, n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push(dayOf(new Date(now.getTime() - i * DAY_MS)));
  return out;
}

const appName = (a) => APPS[a] || a;
const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : '–');

function legend(series) {
  return html`<ul class="legend">${series.map(
    (s) => html`<li><svg width="12" height="12" aria-hidden="true"><rect width="12" height="12" rx="3" fill="${s.color}"/></svg>${s.name} <span class="muted">${s.note}</span></li>`,
  )}</ul>`;
}

function rangeNav(range) {
  return html`<p class="range">Range: ${[30, 90].map((r) =>
    r === range ? html`<strong>${r} days</strong> ` : html`<a href="/admin?range=${r}">${r} days</a> `,
  )}</p>`;
}

export function dashboardData(db, now, range) {
  const days = lastDays(now, range);
  const from = days[0];
  const q = (sql, ...p) => db.prepare(sql).all(...p);

  const activeDaily = q(
    `SELECT day, app, count(*) AS n FROM active WHERE day >= ? GROUP BY day, app
     UNION ALL SELECT day, app, sum(installs) FROM active_agg WHERE day >= ? GROUP BY day, app`,
    from, from,
  );
  const byVersion = q(`SELECT app, app_version AS k, count(DISTINCT install_id) AS n FROM active WHERE day >= ? GROUP BY app, app_version ORDER BY n DESC LIMIT 40`, from);
  const byOs = q(`SELECT os AS k, count(DISTINCT install_id) AS n FROM active WHERE day >= ? GROUP BY os ORDER BY n DESC LIMIT 40`, from);
  const byArch = q(`SELECT arch AS k, count(DISTINCT install_id) AS n FROM active WHERE day >= ? GROUP BY arch ORDER BY n DESC`, from);
  const totalInstalls = q(`SELECT app, count(DISTINCT install_id) AS n FROM active WHERE day >= ? GROUP BY app`, from);

  const errors = q(
    `SELECT g.fingerprint, g.app, g.process, g.name, g.sample_message, g.first_seen, g.last_seen, g.count,
       (SELECT coalesce(sum(count), 0) FROM error_daily d WHERE d.fingerprint = g.fingerprint AND d.day >= ?1) AS recent,
       (SELECT count(DISTINCT install_id) FROM error_installs i WHERE i.fingerprint = g.fingerprint AND i.day >= ?1) AS installs,
       (SELECT group_concat(app_version, ', ') FROM (SELECT app_version FROM error_versions v WHERE v.fingerprint = g.fingerprint ORDER BY last_seen DESC LIMIT 6)) AS versions,
       (SELECT count(*) FROM error_reports r WHERE r.fingerprint = g.fingerprint) AS reports
     FROM error_groups g WHERE g.last_seen >= ?1 ORDER BY recent DESC, g.last_seen DESC LIMIT 50`,
    from,
  );

  const usage = q(
    `SELECT app, command, sum(count) AS n FROM (
       SELECT app, command, count FROM usage WHERE day >= ?1
       UNION ALL SELECT app, command, count FROM usage_agg WHERE day >= ?1)
     GROUP BY app, command ORDER BY app, n DESC`,
    from,
  );

  const files = q(
    `SELECT app, action, format, sum(count) AS total, sum(CASE WHEN ok = 1 THEN count ELSE 0 END) AS ok FROM (
       SELECT app, action, format, ok, count FROM file_ops WHERE day >= ?1
       UNION ALL SELECT app, action, format, ok, count FROM file_ops_agg WHERE day >= ?1)
     GROUP BY app, action, format ORDER BY total DESC LIMIT 60`,
    from,
  );
  const fileErrors = q(
    `SELECT app, action, format, error_class, sum(count) AS n FROM (
       SELECT app, action, format, error_class, count FROM file_ops WHERE day >= ?1 AND ok = 0
       UNION ALL SELECT app, action, format, error_class, count FROM file_ops_agg WHERE day >= ?1 AND ok = 0)
     GROUP BY app, action, format, error_class ORDER BY n DESC`,
    from,
  );

  const feedback = q(`SELECT created_at, app, type, number, url FROM feedback_log ORDER BY id DESC LIMIT 25`);
  // detailed reports users chose to send (POST /api/report), newest first
  const reports = q(`SELECT fingerprint, at, app, name, message, note IS NOT NULL AS has_note FROM error_reports ORDER BY at DESC, id DESC LIMIT 20`);

  // anonymous update-check counts (install_counts): new installs (first=1) and active installs (daily=1)
  const installs = {
    allTime: q(`SELECT app, sum(first) AS first FROM install_counts GROUP BY app`),
    daily: q(`SELECT day, app, sum(first) AS first, sum(daily) AS daily FROM install_counts WHERE day >= ? GROUP BY day, app`, from),
    bySystem: q(
      `SELECT app, platform || ' ' || arch AS k, sum(first) AS first, sum(daily) AS daily FROM install_counts WHERE day >= ?
       GROUP BY app, platform, arch ORDER BY app, daily DESC, first DESC`,
      from,
    ),
    byVersion: q(
      `SELECT app, version AS k, sum(first) AS first, sum(daily) AS daily FROM install_counts WHERE day >= ?
       GROUP BY app, version ORDER BY daily DESC, first DESC LIMIT 60`,
      from,
    ),
  };
  return { days, activeDaily, byVersion, byOs, byArch, totalInstalls, errors, reports, usage, files, fileErrors, feedback, installs };
}

function splitTable(title, rows, withApp = false) {
  const max = rows.reduce((m, r) => Math.max(m, r.n), 0);
  return html`<div class="split"><h3>${title}</h3>
<table><thead><tr>${withApp ? html`<th>App</th>` : ''}<th>${title}</th><th class="num">Installs</th><th></th></tr></thead><tbody>
${rows.length ? rows.map((r) => html`<tr>${withApp ? html`<td>${appName(r.app)}</td>` : ''}<td>${r.k}</td><td class="num">${fmtNum(r.n)}</td><td>${bar(r.n, max, withApp ? ACCENTS[r.app] : '#4a566b', 80)}</td></tr>`) : html`<tr><td colspan="4" class="muted">No data</td></tr>`}
</tbody></table></div>`;
}

const ASSET_KINDS = [['dmg', 'dmg'], ['zip', 'zip'], ['exe', 'setup.exe']];

function releasesSection(feed) {
  const apps = feed?.data?.apps;
  const status = feed?.data
    ? html`GitHub data from ${new Date(feed.data.fetchedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC${feed.lastError ? html` · last refresh failed: ${feed.lastError}` : ''}`
    : html`No release data${feed?.lastError ? html` (GitHub: ${feed.lastError})` : ''}`;
  const row = (app) => {
    const r = apps?.[app]?.[0];
    if (!r) return html`<tr><td>${appName(app)}</td><td colspan="${2 + ASSET_KINDS.length}" class="muted">No release</td></tr>`;
    return html`<tr><td>${appName(app)}</td><td><a href="${r.page}">${r.version.text}</a></td><td>${r.published ? r.published.slice(0, 16).replace('T', ' ') : '–'}</td>
    ${ASSET_KINDS.map(([kind]) => {
      const archs = r.assets.filter((a) => a.kind === kind).map((a) => a.arch || 'no arch');
      return archs.length ? html`<td>${archs.join(', ')}</td>` : html`<td><strong>missing</strong></td>`;
    })}</tr>`;
  };
  return html`<section class="card">
  <h2>Releases</h2>
  <p class="muted">${status}</p>
  <table><thead><tr><th>App</th><th>Latest</th><th>Published</th>${ASSET_KINDS.map(([, label]) => html`<th>${label}</th>`)}</tr></thead><tbody>
  ${Object.keys(APPS).map(row)}
  </tbody></table>
</section>`;
}

/** GitHub's download counters per app over the cached releases: installers (dmg, exe) and update payloads (zip). */
export function downloadCounts(apps) {
  const out = {};
  for (const app of Object.keys(APPS)) {
    const c = { installers: 0, updates: 0 };
    for (const r of apps?.[app] || []) {
      for (const a of r.assets) {
        if (a.kind === 'zip') c.updates += a.downloads || 0;
        else c.installers += a.downloads || 0;
      }
    }
    out[app] = c;
  }
  return out;
}

function installsSection(d, range, feed) {
  const I = d.installs;
  const today = d.days[d.days.length - 1];
  // averages over the full days of the range since counting started (today is still running)
  const firstDay = I.daily.reduce((m, r) => (m === null || r.day < m ? r.day : m), null);
  const fullDays = firstDay ? d.days.filter((day) => day >= firstDay && day < today).length : 0;
  const avg = (sum) => (fullDays ? fmtNum(sum / fullDays) : '–');
  const sumBy = (rows, app, k) => rows.filter((r) => r.app === app).reduce((n, r) => n + r[k], 0);
  // the latest full day with checks; today (still running) only when there is nothing before it
  const latest = (app) => {
    const rows = I.daily.filter((r) => r.app === app && r.daily > 0).sort((a, b) => (a.day < b.day ? 1 : -1));
    return rows.find((r) => r.day < today) || rows[0] || null;
  };
  const fullSum = (app) => I.daily.filter((r) => r.app === app && r.day < today).reduce((n, r) => n + r.daily, 0);
  const apps = Object.keys(APPS);

  const splitRows = (rows, title) => html`<div class="split"><h3>${title}</h3>
<table><thead><tr><th>App</th><th>${title}</th><th class="num">New</th><th class="num">Active checks</th></tr></thead><tbody>
${rows.length ? rows.map((r) => html`<tr><td>${appName(r.app)}</td><td>${r.k}</td><td class="num">${fmtNum(r.first)}</td><td class="num">${fmtNum(r.daily)}</td></tr>`) : html`<tr><td colspan="4" class="muted">No data</td></tr>`}
</tbody></table></div>`;

  const dl = feed?.data ? downloadCounts(feed.data.apps) : null;
  const perDay = new Map(I.daily.map((r) => [`${r.day} ${r.app}`, r]));
  return html`<section class="card">
  <h2>Installs and active copies, from update checks</h2>
  <p class="muted">Counted from update checks: “new” is a copy’s first answered check, “active” a copy that checked on that UTC day. Copies with update checks turned off are not counted. Anonymous daily totals only.</p>
  <div class="scroll"><table><thead><tr><th>App</th><th class="num">New, all time</th><th class="num">New, ${range} days</th><th class="num">Active, latest day</th><th>Latest day</th><th class="num">Active, avg per full day</th></tr></thead><tbody>
  ${apps.map((app) => {
    const all = I.allTime.find((r) => r.app === app)?.first || 0;
    const l = latest(app);
    return html`<tr><td>${appName(app)}</td><td class="num">${fmtNum(all)}</td><td class="num">${fmtNum(sumBy(I.daily, app, 'first'))}</td>
    <td class="num">${l ? fmtNum(l.daily) : '–'}</td><td>${l ? html`${l.day}${l.day === today ? html` <span class="muted">(today, so far)</span>` : ''}` : '–'}</td><td class="num">${avg(fullSum(app))}</td></tr>`;
  })}
  </tbody></table></div>
  <p class="muted">Average over ${fullDays} full ${fullDays === 1 ? 'day' : 'days'} in the range${firstDay ? html` (counting since ${firstDay})` : ''}. In the splits below, “Active checks” adds up the daily counts over the range (one copy active on 5 days counts 5).</p>
  <div class="splits">
    ${splitRows(I.bySystem, 'System')}
    ${splitRows(I.byVersion, 'Version')}
  </div>
  <details><summary>Per day (new / active)</summary>
  <div class="scroll"><table><thead><tr><th>Day</th>${apps.map((app) => html`<th class="num">${appName(app)}</th>`)}</tr></thead><tbody>
  ${[...d.days].reverse().map((day) => html`<tr><td>${day}</td>${apps.map((app) => {
    const r = perDay.get(`${day} ${app}`);
    return html`<td class="num">${r ? `${fmtNum(r.first)} / ${fmtNum(r.daily)}` : '0 / 0'}</td>`;
  })}</tr>`)}
  </tbody></table></div></details>
  <h3>GitHub downloads (downloads, not installs)</h3>
  ${dl ? html`<table><thead><tr><th>App</th><th class="num">Installers (.dmg, .exe)</th><th class="num">Updates (.zip)</th></tr></thead><tbody>
  ${apps.map((app) => html`<tr><td>${appName(app)}</td><td class="num">${fmtNum(dl[app].installers)}</td><td class="num">${fmtNum(dl[app].updates)}</td></tr>`)}
  </tbody></table>
  <p class="muted">GitHub’s download counters, all time, over the published releases the update feed reads (drafts and prereleases left out). Every download counts, including repeats and automated ones.</p>`
    : html`<p class="muted">No release data${feed?.lastError ? html` (GitHub: ${feed.lastError})` : ''}</p>`}
</section>`;
}

export function renderDashboard(d, range, session, feed = null) {
  const series = Object.keys(APPS).map((app) => {
    const values = new Map();
    for (const r of d.activeDaily) if (r.app === app) values.set(r.day, (values.get(r.day) || 0) + r.n);
    const total = d.totalInstalls.find((t) => t.app === app)?.n || 0;
    return { name: APPS[app], color: ACCENTS[app], values, note: `${fmtNum(total)} sending diagnostics in ${range} days` };
  });

  const usageByApp = Object.keys(APPS).map((app) => ({ app, rows: d.usage.filter((u) => u.app === app).slice(0, 25) }));
  const errClasses = (f) =>
    d.fileErrors
      .filter((e) => e.app === f.app && e.action === f.action && e.format === f.format)
      .slice(0, 3)
      .map((e) => `${e.error_class || 'unknown'} (${e.n})`)
      .join(', ');

  const body = html`
<h1>Dashboard</h1>
${rangeNav(range)}

${installsSection(d, range, feed)}

<section class="card">
  <h2>Active installs per day, diagnostics only</h2>
  <p class="muted">Only installs that send diagnostics (opted in). The active copies counted from update checks are in the section above.</p>
  ${legend(series)}
  ${lineChart(d.days, series.filter((s) => s.values.size), { label: 'Active installs sending diagnostics per day by app' })}
  <details><summary>Table</summary>
  <div class="scroll"><table><thead><tr><th>Day</th>${series.map((s) => html`<th class="num">${s.name}</th>`)}</tr></thead><tbody>
  ${[...d.days].reverse().map((day) => html`<tr><td>${day}</td>${series.map((s) => html`<td class="num">${s.values.get(day) || 0}</td>`)}</tr>`)}
  </tbody></table></div></details>
  <div class="splits">
    ${splitTable('Version', d.byVersion, true)}
    ${splitTable('OS', d.byOs)}
    ${splitTable('Arch', d.byArch)}
  </div>
</section>

<section class="card">
  <h2>Top error groups</h2>
  <div class="scroll"><table>
  <thead><tr><th>App</th><th>Error</th><th class="num">In range</th><th class="num">Total</th><th class="num">Installs</th><th>Versions</th><th>First seen</th><th>Last seen</th></tr></thead>
  <tbody>
  ${d.errors.length ? d.errors.map((e) => html`<tr>
    <td><span class="tag tag-${e.app}">${appName(e.app)}</span></td>
    <td class="err"><a href="/admin/errors/${e.fingerprint}"><strong>${e.name}</strong></a> <span class="muted">${e.process}${e.reports ? html` · ${e.reports} ${e.reports === 1 ? 'report' : 'reports'}` : ''}</span><br><span class="msg">${e.sample_message ?? '(sample deleted)'}</span></td>
    <td class="num">${fmtNum(e.recent)}</td><td class="num">${fmtNum(e.count)}</td><td class="num">${fmtNum(e.installs)}</td>
    <td>${e.versions}</td><td>${e.first_seen.slice(0, 10)}</td><td>${e.last_seen.slice(0, 16).replace('T', ' ')}</td>
  </tr>`) : html`<tr><td colspan="8" class="muted">No errors in this range</td></tr>`}
  </tbody></table></div>
</section>

<section class="card">
  <h2>Sent reports</h2>
  <p class="muted">Detailed reports users chose to send when something went wrong (latest 20; with diagnostics on or off).</p>
  <div class="scroll"><table><thead><tr><th>Received</th><th>App</th><th>Error</th></tr></thead><tbody>
  ${d.reports.length ? d.reports.map((r) => html`<tr>
    <td>${r.at.slice(0, 16).replace('T', ' ')}</td><td><span class="tag tag-${r.app}">${appName(r.app)}</span></td>
    <td class="err"><a href="/admin/errors/${r.fingerprint}"><strong>${r.name}</strong></a>${r.has_note ? html` <span class="muted">· note</span>` : ''}<br><span class="msg">${r.message.slice(0, 160)}</span></td>
  </tr>`) : html`<tr><td colspan="3" class="muted">None yet</td></tr>`}
  </tbody></table></div>
</section>

<section class="card">
  <h2>Feature use</h2>
  <div class="splits">
  ${usageByApp.map(({ app, rows }) => {
    const max = rows.reduce((m, r) => Math.max(m, r.n), 0);
    return html`<div class="split"><h3>${APPS[app]}</h3><table><thead><tr><th>Command</th><th class="num">Count</th><th></th></tr></thead><tbody>
    ${rows.length ? rows.map((r) => html`<tr><td><code>${r.command}</code></td><td class="num">${fmtNum(r.n)}</td><td>${bar(r.n, max, ACCENTS[app], 80)}</td></tr>`) : html`<tr><td colspan="3" class="muted">No data</td></tr>`}
    </tbody></table></div>`;
  })}
  </div>
</section>

<section class="card">
  <h2>File open and save</h2>
  <div class="scroll"><table><thead><tr><th>App</th><th>Action</th><th>Format</th><th class="num">Total</th><th class="num">Succeeded</th><th></th><th>Top failures</th></tr></thead><tbody>
  ${d.files.length ? d.files.map((f) => html`<tr><td>${appName(f.app)}</td><td>${f.action}</td><td><code>${f.format}</code></td><td class="num">${fmtNum(f.total)}</td><td class="num">${pct(f.ok, f.total)}</td><td>${bar(f.ok, f.total, '#047857', 80)}</td><td class="msg">${errClasses(f)}</td></tr>`) : html`<tr><td colspan="7" class="muted">No data</td></tr>`}
  </tbody></table></div>
</section>

${releasesSection(feed)}

<section class="card">
  <h2>Recent feedback</h2>
  <table><thead><tr><th>Issue</th><th>App</th><th>Type</th><th>Sent</th></tr></thead><tbody>
  ${d.feedback.length ? d.feedback.map((f) => html`<tr><td><a href="${f.url}">#${f.number}</a></td><td>${appName(f.app)}</td><td>${f.type}</td><td>${f.created_at.slice(0, 16).replace('T', ' ')}</td></tr>`) : html`<tr><td colspan="4" class="muted">None yet</td></tr>`}
  </tbody></table>
</section>`;
  return adminPage('Dashboard', body, session);
}

export async function serveDashboard(ctx, req, res, url, session) {
  const range = url.searchParams.get('range') === '90' ? 90 : 30;
  const d = dashboardData(ctx.db, ctx.now(), range);
  await ctx.updates.get().catch(() => null);
  sendHtml(res, 200, renderDashboard(d, range, session, ctx.updates));
}

export function serveErrorDetail(ctx, req, res, fp, session) {
  const notFound = () => sendHtml(res, 404, adminPage('Not found', html`<section class="card"><p>Not found.</p></section>`, session));
  if (!/^[0-9a-f]{32}$/.test(fp)) return notFound();
  const g = ctx.db.prepare('SELECT * FROM error_groups WHERE fingerprint = ?').get(fp);
  const reports = ctx.db.prepare('SELECT * FROM error_reports WHERE fingerprint = ? ORDER BY at DESC, id DESC').all(fp);
  if (!g && !reports.length) return notFound();
  const pretty = (label, json) => {
    if (json === null) return '';
    let text = json;
    try { text = JSON.stringify(JSON.parse(json), null, 2); } catch { /* show as stored */ }
    return html`<h3>${label}</h3><pre class="stack">${text}</pre>`;
  };
  const reportsSection = html`
  <h2 id="reports">Sent reports</h2>
  ${reports.length ? reports.map((x) => html`<div class="sample">
    <p class="muted">${x.at.slice(0, 19).replace('T', ' ')} · ${x.app_version}${x.build ? html` (${x.build})` : ''} · ${x.os} ${x.arch} · ${x.locale} · ${x.process}${x.source ? html` · source <code>${x.source}</code>` : ''} · ${x.install_id ? 'with diagnostics ID' : 'no ID'}</p>
    ${x.note !== null ? html`<h3>User's note (their own words)</h3><pre class="stack">${x.note}</pre>` : ''}
    <p class="msg">${x.message}</p><pre class="stack">${x.stack || '(no stack)'}</pre>
    ${pretty('Breadcrumbs', x.crumbs)}${pretty('Context', x.context)}${pretty('File', x.file)}${pretty('Extra', x.extra)}
  </div>`) : html`<p class="muted">No sent reports for this error.</p>`}`;
  if (!g) {
    const r = reports[0];
    const body = html`
<p><a href="/admin">← Dashboard</a></p>
<section class="card">
  <h1><span class="tag tag-${r.app}">${appName(r.app)}</span> ${r.name}</h1>
  <p class="muted">No diagnostics group (sent with diagnostics off) · fingerprint <code>${fp}</code></p>
  ${reportsSection}
</section>`;
    return sendHtml(res, 200, adminPage(r.name, body, session));
  }
  const versions = ctx.db.prepare('SELECT app_version, count, last_seen FROM error_versions WHERE fingerprint = ? ORDER BY last_seen DESC').all(fp);
  const days = lastDays(ctx.now(), 90);
  const daily = new Map(ctx.db.prepare('SELECT day, count FROM error_daily WHERE fingerprint = ? AND day >= ?').all(fp, days[0]).map((r) => [r.day, r.count]));
  const samples = ctx.db.prepare('SELECT * FROM error_samples WHERE fingerprint = ? ORDER BY at DESC, id DESC').all(fp);
  const body = html`
<p><a href="/admin">← Dashboard</a></p>
<section class="card">
  <h1><span class="tag tag-${g.app}">${appName(g.app)}</span> ${g.name}</h1>
  <p class="muted">Process ${g.process} · ${fmtNum(g.count)} occurrences · first seen ${g.first_seen.slice(0, 16).replace('T', ' ')} · last seen ${g.last_seen.slice(0, 16).replace('T', ' ')} · fingerprint <code>${g.fingerprint}</code>${reports.length ? html` · <a href="#reports">${reports.length} sent ${reports.length === 1 ? 'report' : 'reports'}</a>` : ''}</p>
  <h2>Occurrences per day (90 days)</h2>
  ${lineChart(days, [{ name: g.name, color: ACCENTS[g.app] || '#4a566b', values: daily }], { label: 'Occurrences per day', height: 160 })}
  <h2>Sample</h2>
  ${g.sample_message !== null ? html`<p class="msg">${g.sample_message}</p><pre class="stack">${g.sample_stack || '(no stack)'}</pre><p class="muted">Sample from ${g.sample_at.slice(0, 10)}.</p>` : html`<p class="muted">The sample was deleted (retention or a delete request). The next occurrence becomes the new sample.</p>`}
  <h2>Latest samples</h2>
  ${samples.length ? samples.map((x) => html`<div class="sample">
    <p class="muted">${x.at.slice(0, 19).replace('T', ' ')} · ${x.app_version} · ${x.os} ${x.arch} · ${x.process}${x.source ? html` · source <code>${x.source}</code>` : ''}</p>
    <p class="msg">${x.message}</p><pre class="stack">${x.stack || '(no stack)'}</pre>
    ${pretty('Breadcrumbs', x.crumbs)}${pretty('Context', x.context)}${pretty('File', x.file)}
  </div>`) : html`<p class="muted">No stored samples (retention or delete requests remove them).</p>`}
  ${reportsSection}
  <h2>Grouped by</h2>
  <pre class="stack">${g.frames || '(no frames: grouped by message shape)'}</pre>
  <h2>Versions</h2>
  <table><thead><tr><th>Version</th><th class="num">Count</th><th>Last seen</th></tr></thead><tbody>
  ${versions.map((v) => html`<tr><td>${v.app_version}</td><td class="num">${fmtNum(v.count)}</td><td>${v.last_seen.slice(0, 16).replace('T', ' ')}</td></tr>`)}
  </tbody></table>
</section>`;
  sendHtml(res, 200, adminPage(g.name, body, session));
}
