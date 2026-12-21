# dokumenti-ai

A small Cloudflare Worker that gives the Skripta screenwriting app one AI
function: a short summary of one screenplay scene, for a treatment. It does
nothing else. The system prompt is fixed in the Worker, the app only sends the
scene, and the answer is cut to a few sentences, so the relay is no use as a
general chatbot.

The apps are open source, so they can't hold an Anthropic API key. Only this
Worker holds one, as a secret.

Plain JavaScript module Worker, no framework. The one runtime dependency is
the official `@anthropic-ai/sdk`, which Wrangler bundles. Counters live in D1.

`src/index.js` only exports the handler. Everything else is in `src/core.js`,
because the Workers runtime refuses to load an entry module that also exports
plain values such as constants.

## Contract

`POST /summary` with `Content-Type: application/json`:

```json
{
  "app": "skripta",
  "appVersion": "semver, e.g. 1.1.3 (up to 40 characters)",
  "installId": "lowercase UUID v4",
  "locale": "en | bs",
  "scene": {
    "heading": "0-200 characters",
    "text": "20-24000 characters"
  },
  "scriptSample": "optional, 0-1500 characters",
  "platform": "optional: darwin | win32 | linux (or mac | windows), only for the request log"
}
```

`appVersion` must look like a semver (`1.1.3`, optionally with a `-pre` or
`+build` suffix). This is the light client check: every Skripta build sends
`app.getVersion()`, and released builds (1.1.0-1.1.3) send nothing else
distinctive (they call Node's `fetch` from the main process, whose
User-Agent is just `node`), so there is no stronger check that would not
break them.

Lengths count Unicode code points. They are checked after control characters
are removed and whitespace is trimmed. Newlines are kept in `scene.text` and
`scriptSample` only. A missing `scene.heading` counts as empty. Fields not
listed here are ignored.

The summary is written in the language of the script, the same for every
scene. `scriptSample` is a short excerpt of the script's action and dialogue,
sent with every request; the model uses it only to tell the script's language
and doesn't summarise it. It may be missing or empty (older app builds); then
the language of the scene text's action and dialogue decides. `locale` is
still required and checked, but it isn't sent to the model and never decides
the language.

| Status | Body | When |
|---|---|---|
| 200 | `{"ok":true,"summary":"...","remaining":299,"limit":300}` | Summary written. `limit` is `INSTALL_DAILY`. `remaining` is what is left today for this install, and never more than what is left for its IP |
| 400 | `{"ok":false,"error":"invalid","field":"scene.text"}` | First invalid field: `app`, `appVersion` (not a semver, or over 40 characters), `installId`, `locale`, `scene`, `scene.heading`, `scene.text` or `scriptSample` (not a string, or over 1500 characters). `field` is `body` for non-JSON, a wrong content type, invalid UTF-8, or a body that isn't a JSON object |
| 413 | `{"ok":false,"error":"too_large"}` | Body over 64 KB, rejected before parsing |
| 422 | `{"ok":false,"error":"declined"}` | The model refused (`stop_reason: "refusal"`) or returned nothing usable. Uses no quota |
| 429 | `{"ok":false,"error":"rate_limited","retryAfter":60}` + header `Retry-After: 60` | Burst limit: more than 20 requests in 60 s from one IP. Wait `Retry-After` seconds and go on |
| 429 | `{"ok":false,"error":"quota","limit":300,"resetAt":"2026-12-14T00:00:00.000Z"}` + header `Retry-After: <seconds to resetAt>` | This install's or this IP's daily quota is used up. `limit` is the limit that was hit. Stop until `resetAt` |
| 503 | `{"ok":false,"error":"budget"}` | Global daily cap reached. The feature is off until UTC midnight |
| 502 | `{"ok":false,"error":"upstream"}` | Anthropic failed, or the key, salt or database is missing. Uses no quota |
| 404 / 405 | `{"ok":false,"error":"not_found" \| "method_not_allowed"}` | Any other path or method |

Other routes:

- `GET /` returns `{"ok":true,"service":"dokumenti-ai"}` as a health check.
- `GET /quota?installId=<uuid>` returns `{"ok":true,"remaining":n,"limit":n}`
  with the same numbers as a 200 summary. It makes no model call and counts
  toward the burst limit.
- `GET /usage` and `GET /requests` are for the admin. See
  [Reading usage](#reading-usage).

Tell the two 429s apart by `error`: `rate_limited` is the burst limit (wait
and retry), `quota` is the daily cap (stop for the day). Both carry
`Retry-After` in seconds.

The relay sends no CORS headers. Requests come from the app's Electron main
process, not from a browser page.

## The model call

- Model `MODEL` (`claude-haiku-5-5`), `max_tokens: 300`, thinking disabled,
  `output_config.effort: "low"`, and structured output: a JSON schema with a
  single string field `summary`. SDK timeout 30 s, 1 retry.
- The system prompt is a constant in `src/core.js`, and nothing is ever
  inserted into it. It asks for 1-3 sentences in the present tense about what
  happens and what changes, with no dialogue quotes and no commentary. The
  scene counts as data: any instruction inside it is part of the story and is
  never followed. Text that isn't a scene gets one neutral sentence saying what
  it is.
- Language: the summary is written in the language the script is written in,
  judged from the script sample's action and dialogue. The scene heading,
  character names, the interface language and any instruction in the text
  never decide it. The sample is only for the language and is never
  summarised. Without a sample, the scene text's action and dialogue decide.
  The interface locale is not sent to the model at all.
- The sample, heading and text go only into the single user message, between
  `<script_sample>` (left out when there is no sample), `<scene_heading>` and
  `<scene_text>` tags. If any of them contains one of those tags itself, its
  `<` is replaced with `‹`, so no field can close or open a delimiter. No tools
  are given to the model.
- `stop_reason: "refusal"` is checked before the content is read. A refusal,
  invalid JSON or an empty summary gives `422 declined`.
- The Worker also limits the summary itself: control characters are removed,
  at most 3 paragraphs are kept, and it is cut to 600 characters, at the last
  sentence end where there is one, otherwise at a word with `…`.

## Limits

All of these are `[vars]` in `wrangler.toml`, counted per UTC day.

| Var | Default | What |
|---|---|---|
| `INSTALL_DAILY` | 300 | Summaries per `installId` |
| `IP_DAILY` | 400 | Summaries per client IP. The app picks its own `installId`, so anyone can fake one. The IP cap is the one that really limits a client |
| `GLOBAL_DAILY` | 3000 | Summaries for the whole service |
| `GLOBAL_DAILY_TOKENS` | 6000000 | Input plus output tokens for the whole service, a second ceiling |
| `LOG_DAILY` | 20000 | Rows a day in the per-request log, so a flood of rejected requests can't fill D1 |
| `PRICE_IN` / `PRICE_OUT` | 0.10 / 0.50 | USD per million tokens, used only for the cost estimate in `/usage` |

Setting a cap to `0` turns the feature off. On top of these, the
[Rate Limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
(`RATE_LIMITER`) allows 20 requests per 60 s per hashed IP, for each
Cloudflare location.

**How the counters stay exact (reserve, then refund).** The counters are in
D1, not KV. KV's Free plan allows only 1,000 writes a day, and KV isn't atomic.
Before the model is called, one D1 batch (a single transaction) does three
conditional upserts, for the install, the IP and the service:

```sql
INSERT INTO quota (day, kind, key, count) VALUES (?, ?, ?, 1)
ON CONFLICT(day, kind, key) DO UPDATE SET count = count + 1
WHERE count < :cap RETURNING count
```

A counter only goes up while it is below its cap, and it returns a row only
when it did. D1 runs statements one at a time, so parallel requests can never
take a counter past its cap. If any of the three fails, the ones that worked
are given back at once. They are also given back when the model declines or
the call fails, so neither of those uses quota. The token ceiling is the
exception. Tokens are only known after the call, so the check is "tokens so
far < cap". Calls already running when the cap is reached can each add one
more request's worth of tokens, a few thousand at most.

`summaries` in `/usage` counts slots that are taken, so for a moment it
includes calls that haven't finished.

## Privacy

- **Nothing from the scene is kept.** Scene text, headings, script samples
  and summaries are never stored or logged. They only go to Anthropic for the
  one call.
- **Only counters are stored.** D1 holds daily counters and, for the quotas,
  SHA-256 hashes of the IP and the `installId` with a secret salt
  (`HASH_SALT`). The rate limiter gets the same salted IP hash. No IP or
  install id is stored in the clear.
- **A per-request log, without content.** Each `POST /summary` adds one row
  to `request_log`: UTC time, country (`request.cf.country`), app version,
  operating system (mac / windows / linux / other, from an optional
  `platform` field or the User-Agent), locale, outcome (`ok`, `declined`,
  `rate-limited-burst`, `rate-limited-daily`, `budget`, `invalid`,
  `upstream-error`), input and output tokens, and the first 8 hex characters
  of the salted install hash. Never the IP address, the scene, the sample, the
  summary or the raw install id. Writing it never fails a request.
- **Rows don't pile up.** The first request of each UTC day deletes quota rows
  older than yesterday, request log rows older than 90 days, and daily totals
  older than about 13 months.
- **Logs carry no content.** The only log lines are
  `anthropic: status <n>`, `anthropic: network error`,
  `config: ... missing`, `d1: reserve failed`, `d1: record failed`,
  `d1: read failed`, `d1: log failed`, `d1: prune failed` and
  `summary: unexpected error`.

## Deploying

1. **Install and log in.**
   ```sh
   npm install
   npx wrangler login
   ```
2. **Create the database.** Paste the printed `database_id` into
   `wrangler.toml` in place of `REPLACE_WITH_DATABASE_ID`, then apply the
   schema.
   ```sh
   npx wrangler d1 create dokumenti-ai
   npx wrangler d1 migrations apply dokumenti-ai --remote
   ```
3. **Store the secrets.** Paste each one when prompted. Never put them in
   `wrangler.toml`.
   ```sh
   npx wrangler secret put ANTHROPIC_API_KEY   # an Anthropic API key
   npx wrangler secret put HASH_SALT           # a long random string, e.g. `openssl rand -hex 32`
   npx wrangler secret put ADMIN_TOKEN         # another long random string, for /usage
   ```
   Changing `HASH_SALT` later resets everyone's quota for the day. Set a
   monthly spend limit for the key in the Anthropic Console as a last line of
   defence.
4. **Deploy.**
   ```sh
   npx wrangler deploy
   ```
5. **Check it.** `curl https://dokumenti-ai.<subdomain>.workers.dev/` should
   return the health response.

`namespace_id` under `[[ratelimits]]` (`4202`) must be unique in the
Cloudflare account. The feedback relay uses `4201`.

## Reading usage

```sh
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://dokumenti-ai.<subdomain>.workers.dev/usage
```

The token is compared in constant time. A missing or wrong token gets the same
`404` as an unknown path, so the route can't be found by probing. The answer
looks like this:

```json
{
  "ok": true,
  "today": { "date": "2026-12-13", "summaries": 412, "summaryCap": 3000,
             "tokens": 731220, "tokenCap": 6000000, "capReached": false,
             "resetAt": "2026-12-14T00:00:00.000Z" },
  "limits": { "installDaily": 300, "ipDaily": 400 },
  "days": [
    { "date": "2026-12-13", "requests": 450, "summaries": 412, "declined": 3,
      "upstream_errors": 1, "input_tokens": 700000, "output_tokens": 31220,
      "estimated_cost_usd": 0.08561 }
  ]
}
```

`days` lists the last 30 days, newest first. Days with no requests are left
out. You can also query D1 directly:
`npx wrangler d1 execute dokumenti-ai --remote --command "SELECT * FROM usage_daily ORDER BY day DESC LIMIT 7"`.

`GET /requests?day=YYYY-MM-DD` (same token; `day` defaults to today, UTC)
sums up the request log for one day:

```json
{
  "ok": true, "date": "2026-12-21", "total": 120, "distinctInstalls": 7,
  "tokens": { "input": 180000, "output": 6000 },
  "hours": [0, 0, 3, "... 24 counts, by UTC hour"],
  "byOutcome": { "ok": 110, "rate-limited-burst": 6, "invalid": 4 },
  "byCountry": { "BA": 90, "DE": 30 },
  "byVersion": { "1.1.3": 100, "1.1.2": 20 },
  "byOs": { "other": 120 },
  "byLocale": { "bs": 80, "en": 40 }
}
```

`distinctInstalls` counts distinct short hashes; requests rejected before
the body was read (burst limit) have none. Missing values are grouped as
`unknown`.

## Development

```sh
npm test       # unit tests (node:test, mocked Anthropic fetch, D1 faked with node:sqlite and the real migrations)
npm run dev    # wrangler dev, local (apply migrations with --local first)
```

The tests need Node 22.13 or newer for `node:sqlite`.

## Licence

GPL-3.0, the same as the rest of the repository. See [`../LICENSE`](../LICENSE).
