# dokumenti-server

Companion web service for the Dokumenti apps (Tabele, Slova (formerly Tekst), Skripta, later Prezentacije), served at
`https://dokumenti.omnitask.ba`:

- `POST /api/feedback` — problem reports and requests from the apps become GitHub issues.
- `POST /api/diagnostics`, `DELETE /api/diagnostics/<installId>` — opt-in anonymous diagnostics.
- `POST /api/report` — a detailed error report the user chose to send from the app's "Send a report?" offer.
- `GET /api/updates/<app>`, `GET /api/updates/<app>/squirrel` — update feed from the GitHub releases
  (stores only anonymous daily totals of new and active installs, from the checks' `first=1` / `daily=1` flags;
  no identifier).
- `GET /`, `GET /privacy`, `GET /terms` — public landing, privacy and terms pages (English and Bosnian).
- `GET /admin` — dashboard for the maintainers (password login).
- `GET /healthz`.

API contracts: [API.md](API.md).

Plain Node.js 24 (`node:http`, `node:sqlite`, `node:crypto`), no npm dependencies, no front-end build,
no client-side JavaScript. Data lives in one SQLite file (`DB_PATH`; in production `/home/forge/dokumenti-data/dokumenti.db`). No IP address or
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
| `REPORTS_PER_IP` | `10` | Detailed error reports (`POST /api/report`) per client per hour. |
| `UPDATES_CACHE_SECONDS` | `600` | How long the GitHub releases list is cached in memory. |
| `UPDATES_PER_IP` | `120` | Update-check requests per client per hour. |
| `PUBLIC_URL` | `https://dokumenti.omnitask.ba` | Base of the Squirrel feed URLs handed to the apps. |
| `RETENTION_DAYS` | `90` | Days before install-linked rows are rolled into anonymous totals and deleted. Also shown on the privacy page. |
| `ADMIN_PASSWORD_HASH` | – | From `npm run hash-password`. Without it nobody can log in. |
| `SESSION_SECRET` | random | Signs the admin cookie. If unset, admin sessions end on restart. |
| `SESSION_HOURS` | `12` | Admin session lifetime. |
| `CLIENT_IP_HEADER` | `cf-connecting-ip` | Header with the real client IP. Empty = TCP peer address. |
| `HOST`, `PORT`, `DB_PATH` | `0.0.0.0`, `3200`, `/data/dokumenti.db` | Listen address and database file. Production sets `127.0.0.1`, `3201` and `/home/forge/dokumenti-data/dokumenti.db` in `app.env`; the Docker image uses the defaults. |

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

## Production

Since 2026-12-13 the server runs directly under Node on brera, as a Laravel Forge site; the Docker setup below
is no longer used there.

- **Site**: Forge site `dokumenti.omnitask.ba` on host brera, behind Cloudflare (proxied, SSL mode "Full (strict)").
  The site's nginx proxies to `127.0.0.1:3201`; the client IP comes from `CF-Connecting-IP` as before
  (`CLIENT_IP_HEADER` default).
- **Code**: checkout `/home/forge/dokumenti.omnitask.ba` (repository `omnitaskba/dokumenti`, branch `main`). The app
  runs from its `server/` folder as user `forge`, with Node 24 installed at `/opt/node/24/bin/node` (the system Node
  is not used):

  ```
  /opt/node/24/bin/node --disable-warning=ExperimentalWarning --env-file /home/forge/dokumenti-data/app.env src/main.js
  ```

  A Forge daemon keeps it running.
- **Data**: `/home/forge/dokumenti-data/` holds `dokumenti.db`, `backups/` and `app.env` (mode 600). `app.env` has
  the variables from [Environment](#environment) (`GITHUB_TOKEN`, `ADMIN_PASSWORD_HASH`, `SESSION_SECRET`, …) plus
  `NODE_ENV=production`, `HOST=127.0.0.1`, `PORT=3201` and `DB_PATH=/home/forge/dokumenti-data/dokumenti.db`. It
  lives outside the checkout, so `git pull` never touches it.
- **Restart** (as `forge`): `sudo -n /usr/bin/supervisorctl restart 'daemon-1296830:*'`.

### Deploy

The Forge deploy script:

1. `cd` to the site and remember `HEAD`;
2. `git pull --ff-only origin main`;
3. if `git diff --name-only <old> <new> -- server/` lists anything, restart the daemon, wait 2 s and
   `curl 127.0.0.1:3201/healthz`; otherwise no restart.

So a push that changes nothing under `server/` (app releases, docs elsewhere) deploys without a restart, and any
change under `server/`, docs included, restarts the server once. Deploy on push is on: a push to `main` on GitHub
calls Forge, which runs this script.

After a deploy, check:

- `curl https://dokumenti.omnitask.ba/healthz` → `{"ok":true}`;
- `https://dokumenti.omnitask.ba/privacy` and `/terms` load;
- an update check per app (`tabele`, `tekst`, `skripta`, `xmlviewer`), e.g.
  `curl 'https://dokumenti.omnitask.ba/api/updates/tabele?version=0.0.1&platform=darwin&arch=arm64'`;
- optionally log in at `/admin` (the Installs section shows new and active installs from update checks and GitHub's
  download counters; the Releases table shows whether each app's latest release has its dmg / zip / setup.exe).

### nginx and Cloudflare

The site's nginx config (managed in Forge, TLS with a Cloudflare origin certificate or Let's Encrypt) needs:

```nginx
# The privacy page promises no stored IPs: no access log for this site.
access_log off;
client_max_body_size 128k;

location / {
  proxy_pass http://127.0.0.1:3201;
  proxy_set_header Host $host;
  # with nginx's realip module trusting only Cloudflare ranges, $remote_addr is the real client IP
  proxy_set_header CF-Connecting-IP $remote_addr;
  proxy_set_header X-Forwarded-Proto $scheme;
}
```

Only accept connections from Cloudflare (firewall the origin to Cloudflare's IP ranges, or use authenticated
origin pulls); otherwise a client talking to the origin directly can set its own `CF-Connecting-IP` and dodge the
per-IP rate limits. DNS: `dokumenti` A/AAAA record to the server, proxied (orange cloud).

Optional: Cloudflare does not cache JSON by default. To let it absorb update checks, add a Cache Rule for
`dokumenti.omnitask.ba/api/updates/*` ("Eligible for cache", respect origin `Cache-Control`); the origin sends
`public, max-age=300` there and `no-store` everywhere else under `/api/` (and on update checks that carry a
`first=1` / `daily=1` count flag, so those always reach the origin and are counted).

The daemon's output (one line per request with method, path and status: no IP, User-Agent, query string, body or
install id) goes to its supervisor log, viewable in Forge.

## Backup

The database is a single SQLite file in WAL mode. Make a consistent copy while running, as `forge`:

```
cd /home/forge/dokumenti.omnitask.ba/server && DB_PATH=/home/forge/dokumenti-data/dokumenti.db /opt/node/24/bin/node --disable-warning=ExperimentalWarning scripts/backup.js /home/forge/dokumenti-data/backups/dokumenti-$(date +%F).db
```

(`scripts/backup.js` uses `VACUUM INTO`.) No scheduled backup exists yet; run it by hand. Restore: stop the
daemon, replace `/home/forge/dokumenti-data/dokumenti.db` with the backup (removing any `-wal`/`-shm` files next to
it), start the daemon. Keep backups only as long as `RETENTION_DAYS`, since they contain install-linked rows that
the live database deletes.

## Alternative: Docker

The `Dockerfile` and `docker-compose.yml` stay in the repository as another way to run the server (self-hosting,
local use); production no longer uses them. The old container on brera is stopped and kept for rollback for now.

1. Clone the repository (or copy `server/`), `cd server`, `cp .env.example .env`, fill in `GITHUB_TOKEN`,
   `ADMIN_PASSWORD_HASH` (run `npm run hash-password` anywhere with Node 24, or
   `docker compose run --rm dokumenti node scripts/hash-password.js`) and `SESSION_SECRET`
   (`openssl rand -base64 48`). `chmod 600 .env`.
2. `docker compose up -d --build`. The container runs as the unprivileged `node` user with a read-only root
   filesystem, listens on `127.0.0.1:3200` only, keeps its database in the named volume `dokumenti-data`
   (`/data/dokumenti.db` inside the container), restarts unless stopped and has a health check
   (`docker compose ps`). Put nginx in front as above, with `proxy_pass http://127.0.0.1:3200;`.
3. Logs: `docker compose logs`. Backup:

   ```
   docker compose exec dokumenti node --disable-warning=ExperimentalWarning scripts/backup.js /data/backups/dokumenti-$(date +%F).db
   docker compose cp dokumenti:/data/backups/dokumenti-$(date +%F).db ./
   ```

   Restore: stop the container, copy the file into the volume as `/data/dokumenti.db` (removing any `-wal`/`-shm`
   files), start again.

## Layout

```
src/main.js         entry point, retention timer
src/app.js          routing
src/feedback.js     /api/feedback (validation/sanitising ported from ../relay)
src/diagnostics.js  /api/diagnostics: validation, scrubbing, grouping, storage, delete, retention
src/report.js       /api/report: the user-sent detailed error report (validation, deep sanitiser, storage)
src/updates.js      /api/updates: GitHub releases cache, version/asset selection, Squirrel feed, install counting
src/admin.js        login/logout, dashboard, error detail
src/auth.js         scrypt hashes, sessions, CSRF
src/pages.js        landing, privacy and terms pages (en/bs)
src/html.js         escaping, layout, inline-SVG charts
src/db.js           schema
static/             style.css, favicon.svg
scripts/            hash-password.js, backup.js
test/               node:test suites (npm test)
```
