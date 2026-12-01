import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

/**
 * Starts the app on a random port with an in-memory database.
 * opts.env overrides config env; opts.fetch mocks GitHub; opts.now sets the clock.
 */
export async function start(opts = {}) {
  const db = openDb(':memory:');
  const config = loadConfig({ GITHUB_TOKEN: 'test-token', ...opts.env });
  const clock = { t: opts.now ? opts.now.getTime() : Date.parse('2026-12-01T12:00:00Z') };
  const logs = [];
  const app = createApp({
    db,
    config,
    fetch: opts.fetch || (async () => { throw new Error('no fetch in test'); }),
    now: () => new Date(clock.t),
    clock: () => clock.t,
    log: (l) => logs.push(l),
  });
  const server = createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    db, config, clock, logs, base,
    req: (path, init = {}) => fetch(base + path, { redirect: 'manual', ...init }),
    post: (path, body, headers = {}) =>
      fetch(base + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}

/** Mock fetch recording calls and answering like GitHub's create-issue endpoint. */
export function githubMock({ status = 201, number = 42 } = {}) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    if (status instanceof Error) throw status;
    return new Response(
      JSON.stringify({ number, html_url: `https://github.com/omnitaskba/dokumenti/issues/${number}` }),
      { status, headers: { 'content-type': 'application/json' } },
    );
  };
  fn.calls = calls;
  return fn;
}

export const uuid = () => randomUUID();

export function batch(over = {}, events = [{ kind: 'start', t: '2026-12-01T11:00:00Z' }]) {
  return {
    schema: 1,
    installId: over.installId || '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b',
    app: 'tabele',
    appVersion: '1.1.0',
    build: '20261130.1',
    os: 'macOS 15.1',
    arch: 'arm64',
    locale: 'bs',
    events,
    ...over,
  };
}
