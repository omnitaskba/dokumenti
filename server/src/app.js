// Request routing. createApp() returns a node:http request listener; all
// dependencies (db, config, fetch, clock) are injected so tests can swap them.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SECURITY_HEADERS, sendJson, sendHtml, redirect } from './http.js';
import { RateLimiter, hashIp, clientIp } from './ratelimit.js';
import { handleFeedback } from './feedback.js';
import { handleDiagnostics, handleDeleteInstall } from './diagnostics.js';
import { handleReport } from './report.js';
import { servePage } from './pages.js';
import { UpdateFeed, handleUpdateCheck, handleSquirrel } from './updates.js';
import { Sessions } from './auth.js';
import { currentSession, showLogin, handleLogin, handleLogout, serveDashboard, serveErrorDetail } from './admin.js';
import { page, html } from './html.js';

const STATIC_DIR = new URL('../static/', import.meta.url);
const STATIC = {
  'style.css': 'text/css; charset=utf-8',
  'favicon.svg': 'image/svg+xml',
};
const staticFiles = Object.fromEntries(
  Object.keys(STATIC).map((f) => [f, readFileSync(fileURLToPath(new URL(f, STATIC_DIR)))]),
);

export function createApp({ db, config, fetch = globalThis.fetch, now = () => new Date(), log = console.log, clock = () => Date.now() }) {
  const ctx = {
    db,
    config,
    fetch,
    now,
    log,
    limits: {
      feedback: new RateLimiter(config.feedbackPerIp, 10 * 60_000, clock),
      diagnostics: new RateLimiter(config.diagnosticsPerIp, 60 * 60_000, clock),
      reports: new RateLimiter(config.reportsPerIp, 60 * 60_000, clock),
      login: new RateLimiter(10, 15 * 60_000, clock),
      loginGlobal: new RateLimiter(100, 15 * 60_000, clock),
      updates: new RateLimiter(config.updatesPerIp, 60 * 60_000, clock),
    },
    updates: new UpdateFeed({ config, fetch, clock, log }),
    sessions: new Sessions(config.sessionSecret, config.sessionHours, clock),
  };

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const m = req.method;
    const ipKey = () => hashIp(clientIp(req, config.clientIpHeader));
    const isGet = m === 'GET' || m === 'HEAD';

    // ----- API (JSON only, no CORS) -----
    if (path.startsWith('/api/')) {
      if (path === '/api/feedback') {
        if (m !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { allow: 'POST' });
        return handleFeedback(ctx, req, res, ipKey());
      }
      if (path === '/api/diagnostics') {
        if (m !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { allow: 'POST' });
        return handleDiagnostics(ctx, req, res, ipKey());
      }
      if (path === '/api/report') {
        if (m !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { allow: 'POST' });
        return handleReport(ctx, req, res, ipKey());
      }
      const upd = path.match(/^\/api\/updates\/([^/]+)(\/squirrel)?$/);
      if (upd) {
        if (!isGet) return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { allow: 'GET, HEAD' });
        return (upd[2] ? handleSquirrel : handleUpdateCheck)(ctx, req, res, ipKey(), upd[1], url);
      }
      const del = path.match(/^\/api\/diagnostics\/([^/]+)$/);
      if (del) {
        if (m !== 'DELETE') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { allow: 'DELETE' });
        return handleDeleteInstall(ctx, req, res, ipKey(), del[1].toLowerCase());
      }
      return sendJson(res, 404, { ok: false, error: 'not_found' });
    }

    if (path === '/healthz') {
      if (!isGet) return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { allow: 'GET, HEAD' });
      return sendJson(res, 200, { ok: true });
    }

    if (path.startsWith('/static/')) {
      const name = path.slice('/static/'.length);
      if (!isGet || !Object.hasOwn(STATIC, name)) return notFound(res);
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'content-type': STATIC[name],
        'cache-control': 'public, max-age=3600',
        'content-length': staticFiles[name].length,
      });
      return res.end(m === 'HEAD' ? undefined : staticFiles[name]);
    }
    if (path === '/favicon.ico') return redirect(res, '/static/favicon.svg');

    // ----- public pages -----
    if (path === '/' || path === '/privacy' || path === '/terms') {
      if (!isGet) return methodNotAllowed(res, 'GET, HEAD');
      return servePage(ctx, req, res, url, path === '/' ? 'landing' : path.slice(1));
    }

    // ----- admin -----
    if (path === '/admin/login') {
      if (m === 'POST') return handleLogin(ctx, req, res, ipKey());
      if (!isGet) return methodNotAllowed(res, 'GET, HEAD, POST');
      if (currentSession(ctx, req)) return redirect(res, '/admin');
      return showLogin(ctx, req, res);
    }
    if (path === '/admin/logout') {
      if (m !== 'POST') return methodNotAllowed(res, 'POST');
      return handleLogout(ctx, req, res);
    }
    if (path === '/admin' || path.startsWith('/admin/errors/')) {
      if (!isGet) return methodNotAllowed(res, 'GET, HEAD');
      const session = currentSession(ctx, req);
      if (!session) return redirect(res, '/admin/login');
      if (path === '/admin') return serveDashboard(ctx, req, res, url, session);
      return serveErrorDetail(ctx, req, res, path.slice('/admin/errors/'.length), session);
    }

    return notFound(res);
  }

  return async function handler(req, res) {
    const started = Date.now();
    res.on('finish', () => {
      // No IP, no User-Agent, no query string, no install ids.
      const p = (req.url || '').split('?')[0].replace(/^\/api\/diagnostics\/.+/, '/api/diagnostics/:id').slice(0, 100);
      log(`${req.method} ${p} ${res.statusCode} ${Date.now() - started}ms`);
    });
    try {
      await route(req, res);
    } catch (e) {
      log(`error: ${e?.name || 'Error'}: ${String(e?.message || '').slice(0, 200)}`);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'internal' });
      else res.destroy();
    }
  };
}

function notFound(res) {
  sendHtml(res, 404, page({ title: 'Not found · Dokumenti', body: html`<section class="card"><h1>Not found</h1><p><a href="/">Dokumenti</a></p></section>` }));
}

function methodNotAllowed(res, allow) {
  sendHtml(res, 405, page({ title: 'Method not allowed', body: html`<section class="card"><h1>Method not allowed</h1></section>` }), { allow });
}
