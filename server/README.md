# dokumenti-server

Companion web service for the Dokumenti apps (Tabele, Slova (formerly Tekst), Skripta, later Prezentacije), served at
`https://dokumenti.omnitask.ba`:

- `POST /api/feedback` — problem reports and requests from the apps become GitHub issues.
- `POST /api/diagnostics`, `DELETE /api/diagnostics/<installId>` — opt-in anonymous diagnostics.
- `GET /api/updates/<app>`, `GET /api/updates/<app>/squirrel` — update feed from the GitHub releases
  (stores only anonymous daily totals of new and active installs, from the checks' `first=1` / `daily=1` flags;
  no identifier).
- `GET /`, `GET /privacy` — public landing and privacy pages (English and Bosnian).
- `GET /admin` — dashboard for the maintainers (password login).
- `GET /healthz`.

API contracts: [API.md](API.md).

Plain Node.js 24 (`node:http`, `node:sqlite`, `node:crypto`), no npm dependencies, no front-end build,
no client-side JavaScript. Data lives in one SQLite file (`/data/dokumenti.db`). No IP address or
User-Agent is stored; rate limits are in memory, keyed by a salted hash of the IP with a per-process
random salt.

## Environment

All configuration and secrets come from environment variables; see [.env.example](.env.example).

| Variable | Default | Purpose |
| --- | --- | --- |
| `GITHUB_TOKEN` | – | Fine-grained token, "Issues: read and write" on `GITHUB_REPO` only. Without it feedback answers 502. Also sent when reading releases for the update feed; if GitHub refuses it there, the (public) releases are read without it. |
| `GITHUB_REPO` | `omnitaskba/dokumenti` | Repository for feedback issues and the releases behind the update feed. Labels `problem`, `request`, `tabele`, `tekst` (Slova's app key), `prezentacije`, `skripta`, `xmlviewer` (XML Prikaz's app key), `from-app` must exist. |
| `FEEDBACK_DAILY_CAP` | `100` | Issues created per UTC day, all clients together. |
| `FEEDBACK_PER_IP` | `5` | Feedback requests per client per 10 minutes. |
| `DIAGNOSTICS_PER_IP` | `30` | Diagnostics requests per client per hour. |
| `UPDATES_CACHE_SECONDS` | `600` | How long the GitHub releases list is cached in memory. |
| `UPDATES_PER_IP` | `120` | Update-check requests per client per hour. |
| `PUBLIC_URL` | `https://dokumenti.omnitask.ba` | Base of the Squirrel feed URLs handed to the apps. |
| `RETENTION_DAYS` | `90` | Days before install-linked rows are rolled into anonymous totals and deleted. Also shown on the privacy page. |
| `ADMIN_PASSWORD_HASH` | – | From `npm run hash-password`. Without it nobody can log in. |
| `SESSION_SECRET` | random | Signs the admin cookie. If unset, admin sessions end on restart. |
| `SESSION_HOURS` | `12` | Admin session lifetime. |
| `CLIENT_IP_HEADER` | `cf-connecting-ip` | Header with the real client IP. Empty = TCP peer address. |
| `HOST`, `PORT`, `DB_PATH` | `0.0.0.0`, `3200`, `/data/dokumenti.db` | Set in the Dockerfile. |

## Local run

```
cd server
npm test
printf '%s' 'a-long-local-password' | npm run hash-password --silent   # copy the output
DB_PATH=./data/dokumenti.db PORT=3200 HOST=127.0.0.1 \
  ADMIN_PASSWORD_HASH='scrypt:…' SESSION_SECRET=dev npm start
```

Open `http://localhost:3200/`. The admin cookie is `Secure`; browsers accept that on `http://localhost`
but not on other plain-HTTP hosts.

## Deployment outline

1. On the server: clone the repository (or copy `server/`), `cd server`, `cp .env.example .env`, fill
   in `GITHUB_TOKEN`, `ADMIN_PASSWORD_HASH` (run `npm run hash-password` anywhere with Node 24, or
   `docker compose run --rm dokumenti node scripts/hash-password.js`) and `SESSION_SECRET`
   (`openssl rand -base64 48`). `chmod 600 .env`.
2. `docker compose up -d --build`. The container runs as the unprivileged `node` user with a read-only
   root filesystem, listens on `127.0.0.1:3200` only, keeps its database in the named volume
   `dokumenti-data`, restarts unless stopped and has a health check (`docker compose ps`).
3. nginx site for `dokumenti.omnitask.ba` (TLS with a Cloudflare origin certificate or Let's Encrypt):

   ```nginx
   server {
     listen 443 ssl;
     http2 on;
     server_name dokumenti.omnitask.ba;
     # ssl_certificate …; ssl_certificate_key …;

     # The privacy page promises no stored IPs: no access log for this site.
     access_log off;
     client_max_body_size 128k;

     location / {
       proxy_pass http://127.0.0.1:3200;
       proxy_set_header Host $host;
       # with nginx's realip module trusting only Cloudflare ranges, $remote_addr is the real client IP
       proxy_set_header CF-Connecting-IP $remote_addr;
       proxy_set_header X-Forwarded-Proto $scheme;
     }
   }
   ```

   Only accept connections from Cloudflare (firewall the origin to Cloudflare's IP ranges, or use
   authenticated origin pulls); otherwise a client talking to the origin directly can set its own
   `CF-Connecting-IP` and dodge the per-IP rate limits.
4. DNS: `dokumenti` A/AAAA record to the server, proxied (orange cloud). SSL mode "Full (strict)".
5. Optional: Cloudflare does not cache JSON by default. To let it absorb update checks, add a Cache Rule
   for `dokumenti.omnitask.ba/api/updates/*` ("Eligible for cache", respect origin `Cache-Control`); the
   origin sends `public, max-age=300` there and `no-store` everywhere else under `/api/` (and on update checks that
   carry a `first=1` / `daily=1` count flag, so those always reach the origin and are counted).
6. Check: `curl https://dokumenti.omnitask.ba/healthz` → `{"ok":true}`; log in at `/admin` (the Installs
   section shows new and active installs from update checks and GitHub's download counters; the Releases
   table shows whether each app's latest release has its dmg / zip / setup.exe);
   `curl 'https://dokumenti.omnitask.ba/api/updates/tabele?version=0.0.1&platform=darwin&arch=arm64'`.

Logs (`docker compose logs`) contain one line per request with method, path and status: no IP,
User-Agent, query string, body or install id.

## Backup

The database is a single SQLite file in WAL mode. Make a consistent copy while running:

```
docker compose exec dokumenti node --disable-warning=ExperimentalWarning scripts/backup.js /data/backups/dokumenti-$(date +%F).db
docker compose cp dokumenti:/data/backups/dokumenti-$(date +%F).db ./
```

(`scripts/backup.js` uses `VACUUM INTO`.) Restore: stop the container, copy the file into the volume as
`/data/dokumenti.db` (removing any `-wal`/`-shm` files), start again. Keep backups only as long as
`RETENTION_DAYS`, since they contain install-linked rows that the live database deletes.

## Layout

```
src/main.js         entry point, retention timer
src/app.js          routing
src/feedback.js     /api/feedback (validation/sanitising ported from ../relay)
src/diagnostics.js  /api/diagnostics: validation, scrubbing, grouping, storage, delete, retention
src/updates.js      /api/updates: GitHub releases cache, version/asset selection, Squirrel feed, install counting
src/admin.js        login/logout, dashboard, error detail
src/auth.js         scrypt hashes, sessions, CSRF
src/pages.js        landing and privacy pages (en/bs)
src/html.js         escaping, layout, inline-SVG charts
src/db.js           schema
static/             style.css, favicon.svg
scripts/            hash-password.js, backup.js
test/               node:test suites (npm test)
```
