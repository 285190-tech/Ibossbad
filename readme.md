# Ibossbad v9.1 — Scramjet + WISP v1/v2 Stealth Browser, Cine-Cloud OS, Arcade Mirror & Admin Suite

Ibossbad is a self-hosted stealth web browser, cloud gaming & media hub, productivity workspace, and multi-engine proxy combining **Mercury Workshop's Scramjet Service-Worker Engine**, **Protocol-Smart BareMux WASM TLS (`Libcurl` for WISP v1 + `Epoxy` for WISP v2)**, **GUST SW-Free Blob WISP Fallback**, and an **Acorn AST Server Stream Engine (`/proxy/`)** with **In-Memory Brotli/Gzip WASM Caching**, a **120 MB Normalized SW Asset Cache**, **200+ Direct-Mirrored HTML5/WebGL/Flash Games**, **106 AAA PC Cloud Games (`iboss://cinecloud`)**, **EmulatorJS Isolated Retro Lab**, **Focus & Study Launchpad (`iboss://launchpad`)**, and a full **`iboss://admin` Command Center**.

---

## Architecture & Highlights

### 1. Protocol-Smart WISP v1/v2 Transport & Turbo Speed Engine

- **Automatic WISP v1 / WISP v2 Transport Matching**: Automatically pairs `@mercuryworkshop/libcurl-transport` (`WISP v1` HTTP/2 + cached TLS sessions) on `Self-Hosted (/wisp/)` and universal WISP v1 relays, while seamlessly switching BareMux to `@mercuryworkshop/epoxy-transport` (`wisp_v2: true`) whenever a WISP v2 stealth server is selected.
- **Zero-Loop Recovery & Binary WISP Handshake Scanner (`iboss://servers`)**: Verifies real binary WISP stream handshakes across 21+ community and stealth relays without unsolicited background server swapping or reload loops.
- **Pre-Warmed Static Brotli/Gzip + HTTP `ETag`/`304` Cache**: Compresses `.wasm`, `.mjs`, `.js`, `.css`, and `.html` bundles in RAM with immutable headers for V8 WebAssembly native code caching.
- **LRU Memoized WHATWG URL Parser & Keep-Alive Upstream Pools**: Zero legacy `url.parse` deprecations, backed by LIFO keep-alive HTTP/HTTPS socket pools, TLS session ticket caching, and an in-memory TTL DNS cache.
- **120 MB Service Worker Asset Cache (`ibossbad-scramjet-v1`)**: Instant `<5ms` reloads for `.wasm`, `.data`, `.pck`, `.unityweb`, `.swf`, fonts, images, and audio, plus 260+ host O(1) domain-suffix Shield ad/tracker blocking.

### 2. Built-In `iboss://` Internal Hubs

- `iboss://newtab` — **Refurbished Dashboard** with live Session Pulse telemetry, Visual Bento Hub cards, Quick Launch grid, and 1-click Wallpaper Switcher.
- `iboss://games` — **260+ HTML5, Unity WebGL, Ruffle Flash & online games** via the `/mgg-games/` direct mirror with nightly mirror health checks, per-game availability/last-checked badges, ordered mirror failover, **⭐ Favorites**, **🕒 Recently Played**, **🎲 Surprise Me**, game details/cover-source notes, and a reversible hidden-titles filter.
- `iboss://cinecloud` — **Cine-Cloud OS Hub** featuring **106 AAA PC Cloud Titles**, **⭐ Favorites**, **🎲 Surprise Pick**, **Gamepad D-Pad/Stick Navigation**, and **9 Interactive Canvas Particle Modes**.
- `iboss://launchpad` — **Focus & Productivity Launchpad** with a **Pomodoro Study Timer**, **Cloud-Synced Quick Tasks**, and a **Procedural WebAudio Ambient Focus Mixer** (Brown Noise, Soft Rain, Deep Space Drone).
- `iboss://servers` — **Unblocked Server Finder** with live binary WISP v1/v2 round-trip latency benchmarks.
- `iboss://media` — **Ad-Free YouTube / Invidious / Piped Hub** & **Persistent Background Radio Mini-Bar** (auto-paused on Boss Key).
- `iboss://emulator` — **EmulatorJS Retro Console Lab** (NES, SNES, GBA, N64, Sega Genesis, PSX, NDS) inside a dedicated `COOP`/`COEP` `SharedArrayBuffer` sandbox (`/emulator-sandbox`).
- `iboss://tools`, `iboss://extensions`, `iboss://downloads`, `iboss://storage`, `iboss://editor`, `iboss://diagnostics`, `iboss://urls`, `iboss://changelog` & `iboss://admin`.

### 3. Smart Omnibox, Stealth & Multi-Tab Controls

- **Instant Omnibox Math & `!bang` Shortcuts**: Evaluate math expressions live in the address bar dropdown or jump straight to `!yt`, `!wiki`, `!gh`, `!reddit`, `!brave`, `!ddg`, and `!g`.
- **Stealth Controls**: `about:blank` untraceable cloak launcher, customizable Boss-Key school decoys (Google Docs, Desmos, Canvas, Khan Academy), tab title/favicon cloaking, and 10 curated theme presets (including **Cyberpunk Neon**, **Aurora Borealis**, **OLED Pitch Black**, and **Sakura Dusk**).

### 4. Security & `iboss://admin` Command Center

- **Lockdown-Safe Admin Recovery**: Dedicated **👑 Admin** sign-in tab directly on the Access Gate so administrators can always authenticate and toggle Maintenance Lockdown even after kicking active user sessions.
- **Live Room & Policy Controls**: Real-time Mass-Cloak, Broadcast banners, Force-Redirect, Freeze Screen, IP/CIDR bans, Domain Whitelist/Blacklist, 12-hour temporary keys, shareable invite links, and Supabase state persistence.

---

## Security boundary for proxied content

**Proxied pages can execute untrusted JavaScript in the application origin by default**, exposing application state and credentials. For untrusted sites, use the Stream engine with a separately hosted `PROXY_CONTENT_ORIGIN`. This setting does **not** isolate the default Scramjet engine. See [content-origin limitations and deployment guidance](docs/security-audit-notes.md#2026-12-03-full-review-remediation) before deploying.

## Quick Start & Environment Configuration

```bash
npm ci
npm test
cp .env.example .env   # edit passcode, admin password, session secret
npm start              # loads .env when present, then boots the server
```

`npm start` runs `scripts/start.js`, which reads `.env` from the repository root
if it exists and then boots `server.js`. Variables already present in the
environment always win, so exported values and orchestrator injection are never
overridden. A malformed `.env` line fails at startup with its file and line
number instead of being silently ignored.

`node server.js` remains the bare entry point and does **not** read `.env` — use
it for Docker, systemd, or any orchestrator that injects the environment itself
(`docker run --env-file .env`, compose `env_file`, `EnvironmentFile=`). Node
20.6+ is the minimum supported runtime (`node --env-file=.env server.js` also
works if you prefer the built-in flag).

`npm test` also runs the catalog/cover preflight (`npm run check:catalog`). See [`docs/game-catalog.md`](docs/game-catalog.md) for catalog contribution, image provenance, and the strict rights-review check. See [`ROADMAP.md`](ROADMAP.md) for the approved 100-item product backlog and phase status, [`docs/deployment.md`](docs/deployment.md) for Docker/compose/systemd and reverse-proxy setup, and [`docs/supabase-setup.md`](docs/supabase-setup.md) to enable cloud accounts/sync on your own Supabase project.

Configure production credentials via environment variables (never commit live secrets to source control):

| Variable            | Description                                                                             |
| ------------------- | --------------------------------------------------------------------------------------- |
| `PORT`              | HTTP/WebSocket listen port (default `8080`)                                             |
| `NODE_ENV`          | Runtime mode. `production` enables the production policies: weak/default `ADMIN_PASSWORD` makes startup fail, and shell assets are served with a 1-hour `Cache-Control` instead of always revalidating. Docker/compose already set it; a bare `node server.js` or `npm start` outside Docker leaves it unset unless you export it |
| `PROXY_PASSCODE`    | Site access gate passcode (set empty string `""` to disable the passcode gate). Note: the variable is `PROXY_PASSCODE`, **not** `PASSCODE` |
| `DISABLE_PASSCODE`  | Set to `true` to disable the passcode gate outright (equivalent to an empty `PROXY_PASSCODE`) |
| `REQUIRE_AUTH`      | Set to `false` to allow unauthenticated proxy use (the gate still applies to admin routes). It is only meaningful **while a passcode or 12h key is configured**: with no passcode the gate is open and the server logs a warning at startup |
| `ADMIN_PASSWORD`    | Administrator password for `iboss://admin` and Admin Gate recovery. Local development defaults to a built-in password; production refuses to start with that publicly known default or any password shorter than 12 characters. Set a unique secret (`IBOSSBAD_ALLOW_WEAK_ADMIN_PASSWORD=1` is only for local testing). Cloud admin-state sync remains disabled while the built-in default is active |
| `IBOSSBAD_ALLOW_WEAK_ADMIN_PASSWORD` | Set to `1` to let a non-production server start with the committed default or a password shorter than 12 characters. Ignored in production unless set there as well; local testing only, never on an instance you expose |
| `SESSION_SECRET`    | HMAC secret used to sign session and admin cookies. If unset, a random per-process secret is generated and all cookies are invalidated on restart |
| `TRUSTED_PROXIES`   | Comma-separated IPs/CIDRs of reverse proxies in front of the app. `X-Forwarded-For`/`CF-Connecting-IP`/`X-Real-IP` are honored only from these peers (default: loopback only), so clients cannot spoof their IP to evade bans or rate limits |
| `PROXY_PREFIX`      | URL prefix for the legacy `/proxy/` stream route (default `/proxy/`)                    |
| `PROXY_UPSTREAM_TIMEOUT_MS` | How long the proxy waits for an origin's response headers before aborting (default `120000`; `0` disables). Established streams such as SSE or large downloads are never cut off |
| `PROXY_HOST`        | Optional override for the host used when building proxied redirects                     |
| `PROXY_STRICT_SSL`  | Verifies origin TLS certificates on the legacy `/proxy/` route by default; set to `false` only when intentionally accepting invalid certificates |
| `PROXY_CONTENT_ORIGIN` | Optional separate origin (e.g. `https://content.example.com`) that serves legacy `/proxy/` Stream content, isolating proxied-site JavaScript from the shell/API origin. See [`docs/security-audit-notes.md`](docs/security-audit-notes.md) |
| `WISP_STREAM_LIMIT_TOTAL` | Maximum open streams per Wisp WebSocket (default: 256; must be a positive integer) |
| `WISP_STREAM_LIMIT_PER_HOST` | Maximum open streams to one host per Wisp WebSocket (default: 64; must be a positive integer) |
| `SCHEDULE_TIMEZONE` | IANA timezone for the time-of-day camouflage/lockdown schedule when the admin panel leaves the timezone field empty (default: the server's timezone). A schedule can also set its own timezone in the admin panel |
| `INTERNET_PROBE_HOST` / `INTERNET_PROBE_PORT` | Host and port used for the once-a-minute outbound reachability probe (default `1.1.1.1:443`) |
| `ADMIN_EMAILS`      | Optional comma-separated list of Supabase account emails granted permanent `ADMIN` role |
| `SUPABASE_URL`      | Your own Supabase project URL for cloud accounts/sync & persistent admin store. **Off by default** — no project is baked in. Run [`supabase/schema.sql`](supabase/schema.sql) first; see [`docs/supabase-setup.md`](docs/supabase-setup.md) |
| `SUPABASE_ANON_KEY` | Your Supabase publishable/anon key (paired with `SUPABASE_URL`)                         |
| `MGG_MIRRORS`       | Optional comma-separated ordered HTTP(S) mirror base URLs; first is primary, later entries are fallbacks (defaults to the bundled GitHub Raw, jsDelivr, and GitHub API mirrors) |
| `MGG_UPSTREAM_BASE_URL` / `MGG_FALLBACK_BASE_URL` | Optional single primary/fallback MGG mirror overrides |
| `GAME_AVAILABILITY_INTERVAL_MS` | Interval for the server-side mirror catalog sweep (default: 86,400,000 ms / 24 hours) |
| `GAME_AVAILABILITY_TIMEOUT_MS` | Per-request timeout for external game availability checks (default: 3500 ms) |

Requests are paced per client IP by the global limiter (`rateLimitPerMin` in
`iboss://admin` → Policies, default 240/min; `0` disables it). The shell's own
traffic — `/`, scripts and styles under `/ui/`, `/vendor/`, `/scram`, `/scramjet`,
`/baremux`, `/libcurl`, `/epoxy`, `sw.js`, the manifest, and the read-only
`/api/status`, `/api/games`, `/api/chat` and `/api/presence/heartbeat` polls —
is metered in a separate shell bucket with a 20× ceiling so that loading the
catalog (266 covers) or running several tabs behind one NAT address cannot lock
the UI out. Proxied content, downloads, chat posts and auth attempts keep the
strict budget, and a `429` now carries the real time left in the window in both
`Retry-After` and JSON `retryAfterSec`.

Server-side fetches are public-unicast-only by default: the legacy `/proxy/` HTTP/HTTPS and WebSocket paths, self-hosted `/wisp/` relay, MGG mirrors, safe downloads, external game checks, configured Supabase requests, and admin webhooks filter DNS answers and pin the selected address. The self-hosted Wisp relay rejects private/reserved targets, pins its filtered DNS result, **and enforces the admin domain whitelist/blacklist per CONNECT**; legacy `/proxy/` WebSocket upgrades apply the same domain policy. Bans, kicks, and Maintenance Lockdown also disconnect live relay/WebSocket tunnels, not just future requests. The browser's connection to an external Wisp relay is controlled by that relay operator, not by this app. Node's current outbound requests do not automatically follow redirects; any future redirect-following code must revalidate and pin every hop.

For trusted local development only, `createApp({ allowPrivateProxyTargets: true })` permits private targets through the legacy `/proxy/` route, `createApp({ allowPrivateMggTargets: true })` permits private MGG mirrors, and `createApp({ allowPrivateDownloadTargets: true })` permits private safe-download targets for local fixtures. Do not enable any of these on a public instance. Custom `httpAgent`/`httpsAgent` objects require `trustCustomProxyAgents: true` (or the proxy private-target opt-in) because custom agents can bypass the default egress checks; `requestMiddleware` is trusted executable code with the same responsibility. Supabase requests and webhooks remain public-only. See [`docs/server-egress.md`](docs/server-egress.md) for policy boundaries and [`docs/deployment.md`](docs/deployment.md) for Docker/compose/systemd, reverse-proxy trust, and graceful shutdown.

## Reporting security issues

Please do not open a public issue for a vulnerability. See
[`SECURITY.md`](SECURITY.md) for the private reporting channel, scope, and the
list of documented, accepted limitations before you report them.

## License

AGPL-3.0 — see [`LICENSE.txt`](LICENSE.txt). This project is a fork of
[node-unblocker](https://github.com/nfriedly/node-unblocker), which is also
AGPL-3.0.
