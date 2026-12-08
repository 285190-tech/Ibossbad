# Changelog

## Unreleased — fourth review pass

Rate-limit correctness, documentation and developer tooling.

### Fixed
- **Shell traffic no longer starves the global rate limiter**
  (`lib/app.js`, `lib/admin-manager.js`). The per-IP limiter (default 240/min)
  charged the shell's own scripts, styles, vendored bundles, game covers and its
  `/api/status`, `/api/chat` and presence-heartbeat polls to the same budget as
  proxied traffic. A single catalog visit (207 cover images) or a few tabs
  behind one school NAT exhausted the window, and the server then answered `429`
  for the shell, `/api/status` and the tunnel bootstrap for a full minute. Those
  requests are now metered in a separate shell bucket with a 20× ceiling
  (`checkRateLimit(ip, session, { bucket, limitMultiplier })`) while proxied
  content, downloads, chat posts and auth attempts keep the strict budget.
  Regression test: `test/shell_rate_limit_spec.js`.
- `429` responses now report the time actually left in the window in
  `Retry-After` (and JSON `retryAfterSec`) instead of a hard-coded 30 seconds,
  and the HTML block page quotes that value.

### Added
- `npm run test-coverage` runs the spec suite with Istanbul instrumentation and
  prints a coverage summary, so untested modules are visible without editing the
  `tap` invocation by hand (`CONTRIBUTING.md`).

### Docs
- `NODE_ENV` is documented in `readme.md`, `.env.example` and
  `docs/deployment.md`: production refuses the committed/weak `ADMIN_PASSWORD`
  and serves shell assets with a one-hour `Cache-Control`, so leaving it unset on
  a real deployment silently changes both behaviours.
- `IBOSSBAD_ALLOW_WEAK_ADMIN_PASSWORD` is now a documented row instead of a
  comment buried in `.env.example`, and the new rate-limit bucketing is described
  where operators configure `rateLimitPerMin`.

Release notes for Ibossbad are tracked in the GitHub releases / commit history
of this repository: https://github.com/285190-tech/Ibossbad/releases

(The upstream [node-unblocker](https://github.com/nfriedly/node-unblocker) wiki
changelog no longer applies to this fork.)

## Unreleased — third review pass

Correctness fixes, dependency/patch hardening, operational tests and DX
cleanups.

### Fixed
- **Disabling the passcode now actually opens the gate.** With
  `PROXY_PASSCODE=""`, `DISABLE_PASSCODE=true`, or an empty admin passcode
  override, `/api/status` reported `passcodeEnabled:false` but still required a
  session, so the shell rendered a gate with no passcode tab and every
  `/proxy/`, `/scramjet/`, `/mgg-games/`, `/api/chat`, `/api/check-url` and
  `/api/safe-download` request answered `401`. "No passcode configured" is now
  treated as unlocked everywhere `verifyAccountGateAccess()` already did, and a
  startup notice makes an accidentally-open instance visible in the logs.
- Unknown `/api/*` paths answer `404` JSON instead of the proxy's HTML 404 page,
  so a mistyped route name no longer surfaces as a JSON parse error in API
  clients and the shell.
- The presence heartbeat no longer synthesizes an `admin`/`admin-local` session
  for every visitor on an open (passcode-less) instance, which used to make
  anonymous users look like administrators in the live-users panel.
- The `/api/health` ban/rate-limit exemption now matches the exact path instead
  of any prefix beginning with `/api/health`.

### Changed
- `@mercuryworkshop/libcurl-transport` and `@mercuryworkshop/epoxy-transport`
  are pinned to exact versions and the runtime patch moved to
  `lib/vendor-patches.js`, which validates the upstream bundle shape and refuses
  to serve a patch that would throw in the browser (a caret bump used to be able
  to break the transport silently). Covered by `test/vendor_patches_spec.js`.
- `npm start` now loads `.env` from the repository root through
  `scripts/start.js`/`lib/load-env.js` (existing environment values win), so
  `cp .env.example .env && npm start` behaves as documented. `node server.js`
  remains the bare, env-injecting entry point for Docker/systemd.
- Minimum Node is now 20.6.0 (the release that added `--env-file`), and
  CONTRIBUTING notes that Node 21 is unsupported by `tap`.

### Added
- `SECURITY.md` with the private reporting channel, in-scope/out-of-scope lists
  and the accepted, documented limitations.
- `test/health_and_gate_spec.js` (healthcheck contract, ban exemption, JSON API
  404s, gate open/closed behavior) and `test/load_env_spec.js`.
- `.github/dependabot.yml` (grouped weekly npm updates, monthly action updates,
  with the byte-patched transports and the ESLint/Prettier major migrations
  held back for review) and a CI job that builds the Docker image and boots it
  against its own healthcheck.
- `.editorconfig` matching the existing Prettier settings.

## Unreleased — second review pass

Security fixes, robustness fixes, new regression suites and
developer-experience cleanups.

### Security
- Closed `PROXY_CONTENT_ORIGIN` isolation bypass where `Referer` or
  `__unblocker_origin` let proxied pages reach reserved shell/API/SW/mirror
  routes on the content origin, and honored trusted `X-Forwarded-Host` in
  `isContentHostReq`.
- Added same-origin `Origin` / `Sec-Fetch-Site` enforcement to WebSocket
  upgrades (`/wisp/` and `/proxy/`) to block cross-site WebSocket hijacking.
- Restricted CORS `Access-Control-Allow-Origin` rewriting in `lib/proxy.js` to
  the proxy's own origin instead of reflecting arbitrary or `"null"` origins.
- Filtered `Strict-Transport-Security` / `Public-Key-Pins` and scoped/filtered
  `Set-Cookie` headers on upstream WebSocket 101 responses; dropped internal
  `__ibossbad_*` / `__unblocker_*` upstream cookies in `lib/cookies.js` and
  fixed `__unblocker_origin` being rewritten off `Path=/` (now `HttpOnly`).
- Fixed trailing-dot FQDN domain-policy bypass (`blocked.com.`) and
  IPv4-mapped IPv6 CIDR matching (`::ffff:192.0.2.0/120`) in
  `lib/admin-manager.js` and `public/sw.js`.
- Resolved HTTP proxy gate targets via `unblocker.resolveTargetUrl(req)` with
  admin parity, gated `__unblocker_origin` recovery, enforced lockdown and
  enabled flags on LootLabs start/claim, serialized `rotateAdminPassword`, and
  closed the TOCTOU update race in `supabase/schema.sql`.
- Fixed Unicode `İ` (U+0130) index-shift bypass and `</script >` closing tags
  in `lib/location-rewriter.js`, `<header>` injection in `lib/client-scripts.js`,
  unbounded `chunk_remainder` in `lib/url-prefixer.js`, and replaced the last
  `new Function` evaluators in `public/app.js` with a recursive-descent parser.
- Client IP resolution walks `X-Forwarded-For` from the right (first
  untrusted hop) instead of trusting the spoofable left-most entry; non-IP
  header values are rejected and IP-keyed maps use null prototypes.
- Cross-origin state-changing `/api/*` requests are rejected (Origin /
  Sec-Fetch-Site check), closing CSRF from sibling origins.
- Admin password rotation and `ADMIN_PASSWORD` require >= 12 characters;
  production refuses to boot on a shorter value.
- The admin panel authenticates with the HttpOnly admin cookie instead of
  replaying the password in `X-Admin-Password`; the browser only keeps the
  password when the server reports it cannot reach Supabase.
- The Supabase admin store can no longer be claimed by the first caller
  (operators seed the row; see `docs/supabase-setup.md` step 2b); tables have
  size caps and rotation enforces the 12-character minimum.
- Supabase token verification requires an exact issuer, honors `nbf`, and
  rejects tokens for another audience.
- Service worker: recovery page escapes `</script>` in the target URL, posts
  to the shell origin instead of `*`, returns `503` for failed navigations,
  and only accepts control commands via `postMessage` from the shell document.
- `lib/client-scripts.js` escapes HTML-significant characters in the injected
  `unblockerInit(...)` payload.
- Imported admin state drops `javascript:`/`data:` URLs; cookies are no longer
  copied between hosts that have no public suffix; chat author labels no
  longer leak the last IP octet.

### Fixed
- A refused WebSocket upgrade now relays the upstream status instead of
  hanging; a client reset mid-handshake no longer crashes the process; the
  handshake has a 30 s timeout.
- A client that disconnects mid-response aborts the upstream transfer; the
  proxy waits at most 120 s for an origin's response headers.
- Malformed JSON on `/api/*` answers 400 JSON instead of the proxy's 502 page;
  unreachable auth/cloud services answer 502 with `fallbackDirect`.
- `jsonRequest` bounds the response size and survives mid-body stream errors.
- Reflected `Access-Control-Allow-Origin` responses now send `Vary: Origin`, so a
  shared cache cannot hand one origin's allow-header to another.
- Static asset responses honor byte ranges instead of compressing the whole
  file as a `200`; `If-None-Match: *` now revalidates; encoding negotiation
  honors q-value preference and wildcard acceptance.
- The static source/compression cache is bounded to 32 MiB across raw, gzip,
  and Brotli variants (plus the existing entry-count cap); oversized files are
  served without being retained.
- `flushAccessLogs` waits for an in-flight batch during shutdown; pending
  debounced state is written before exit.
- Schedule windows are evaluated in an explicit timezone.
- `server.js` exits on a failed listen and waits for both the socket drain
  and the instance flush before exiting.
- Streaming HTML rewriters (`lib/meta-robots.js`, `lib/client-scripts.js`,
  `lib/cookies.js`, `lib/charsets.js` MetaCharsetReplacerStream) no longer
  corrupt multi-byte UTF-8 characters that span chunk boundaries; they carry
  incomplete sequences through `string_decoder.StringDecoder` instead of
  `chunk.toString()`. The client-script snippet is now also buffered until
  the `<head>`/`<body>` marker is seen (bounded at 64 KB), so a marker split
  across chunks no longer drops `unblockerInit`, and `</HEAD>` in any case
  gets the NOINDEX meta.
- `server.js` validates `PORT` (decimal integer, 1–65535) and exits with a
  clear error instead of crashing with a bare `ERR_SOCKET_BAD_PORT` stack
  when `PORT` is set to garbage such as `abc` or `0x50`.
- `lib/referer.js` no longer crashes when constructed without a config
  (the prefix defaults to `/proxy/`, matching `redirects.js`).

### Added
- Regression suites: `review_security_fixes_spec.js`, `relay_directory_spec.js`,
  `sw_asset_cache_spec.js`, `lib_units_spec.js`, `repo_hygiene_spec.js`; new
  WebSocket refusal/reset cases in `websockets_spec.js`; static-cache memory,
  range/validator, and delayed-WISP-DNS race coverage.
- Admin panel timezone field for schedules; "no matching ban rule" feedback
  when unbanning.
- `.dockerignore`; CI `permissions` + `concurrency`; recursive `test-spec`
  glob; readme/package version consistency check.
- `test/stream_utf8_spec.js`: regression coverage for split multi-byte
  characters and split marker tags in the rewriting streams, standalone
  referer construction, and `lib/resolve-port.js` validation.
- `npm run start:env` (`node --env-file=.env server.js`) and a readme note
  that `npm start` does not read `.env`.
- `.nvmrc` (Node 22, matching the Docker image).
- CI job timeout (20 minutes) and npm dependency caching in
  `.github/workflows/node.js.yml`.

### Changed
- `nodemon` 2 → 3.1.14 (drops the vulnerable `simple-update-notifier` 1.x /
  `semver@7.0.0` chain; 4 high-severity dev advisories down to 1 — the
  remaining `tar` advisory has no fix compatible with `pacote`/`node-gyp`'s
  declared `^7` ranges, and our audit gate only covers production deps,
  which are clean). ESLint 9 migration stays scoped as its own follow-up PR
  per `docs/maintainability.md`.
- `@mercuryworkshop/wisp-js` 0.5.3 → 0.5.4: the relay now abandons a
  stream whose DNS lookup finishes after the client closed it, and the WISP
  WebSocket wrapper handles error events so malformed frames cannot surface
  as an unhandled process-level error.
- `package.json` `files` now includes `scripts/` so the published package
  can run `npm run check:catalog`.
- Cloud admin-state writes are debounced (leading + trailing edge) instead of
  one full-state RPC per chat message, vote, or key redemption.
- Ban lookups use an exact-address index plus a pattern list; traffic-bucket
  pruning runs once per minute.
- The built-in WISP relay lists are kept consistent across the three engines
  (PGIS was missing from `wisp-engine.js`) and documented as third-party
  trust in `docs/security-audit-notes.md`.

## 9.1.0

Security hardening and operational maturity from the full code review.

### Security
- Legacy `/proxy/` Stream content can be isolated on a separate origin via
  `PROXY_CONTENT_ORIGIN` (signed ticket handoff); the content origin never
  serves the shell, API, or admin suite. Scramjet isolation remains a
  documented limitation (needs a separate-origin deployment).
- Admin domain whitelist/blacklist now enforced on the self-hosted Wisp relay
  (per CONNECT) and on legacy `/proxy/` WebSocket upgrades.
- Bans, kicks, suspension, and Maintenance Lockdown destroy live relay/WS
  tunnels; WebSocket upgrades are rate-limited.
- Legacy `X-Admin-Password` header is brute-force lockout-protected and
  failure-logged; account login no longer accepts client-supplied role bypass.
- Chat no longer stores/broadcasts author IPs; admin IP view is auth-gated.
- LootLabs key claims require a single-use, IP-bound, signed nonce via POST
  (`/api/key/claim` issues it) with a 10s throttle.
- Hardcoded Supabase project removed; cloud features off unless configured
  (`supabase/schema.sql` + `docs/supabase-setup.md` provided). Cloud admin sync
  stays off while the admin password is the built-in default.
- `X-Forwarded-Proto`/`X-Forwarded-Host` honored only from `TRUSTED_PROXIES`
  (redirect-cache poisoning and Secure-cookie correctness).
- Decompression output capped at 50MB; safe downloads abort (not truncate)
  oversized files and report the error.
- Admin CSV export: full quoting + formula-injection neutralization.
- Imported admin config/lists are sanitized and length-bounded server-side.

### Fixed
- Auth gate redirect loop on `/?locked=1` / `/?key_claimed=1` / `/?key_error=1`.
- `rateLimit: 0` now means unlimited (matching the admin UI label) instead of
  blocking all traffic.

### Added
- Batched cloud access-log writes (`ibossbad_append_access_logs`) with
  single-row fallback and graceful-shutdown drain.
- Graceful shutdown in `server.js` (SIGTERM/SIGINT drain, tunnel disconnect,
  10s hard cap); `startServer({ port, bindHost })` export.
- `Dockerfile`, `compose.yaml`, `.env.example`, `docs/deployment.md`,
  `docs/maintainability.md` (monolith-split + lint-upgrade plan).
- Regression suites: `review_auth_fixes_spec.js`, `review_proxy_fixes_spec.js`,
  `content_origin_spec.js`, `decompress_bomb_spec.js`.

### Changed
- `server.js` drains queued cloud logs and disconnects tunnels before exit;
  intentional entry-point `process.exit` calls are lint-annotated.
- Maintainability follow-ups (lib/app.js module split; ESLint 9 / Prettier 3
  migration) are scoped in `docs/maintainability.md` rather than landed as a
  large, gate-destabilizing refactor in this security release.

## 9.0.0

Security and hardening release:

- Supabase access tokens are now verified by RS256 signature against the
  project's JWKS keys (`lib/supabase-auth.js`); `/api/auth/token-session` and
  `/api/user-data` no longer accept decoded-but-unverified JWT claims.
- The session signing secret is never derived from the passcode. Without
  `SESSION_SECRET` the app now generates a random per-process secret and warns
  at startup (sessions do not survive restarts until `SESSION_SECRET` is set).
- Client IPs for bans, rate limits, and brute-force lockouts come from the
  socket unless the immediate peer is a configured trusted proxy
  (`TRUSTED_PROXIES`, default: loopback only), so `X-Forwarded-For` and
  friends can no longer be spoofed to evade controls.
- IP ban rules now match IPv6 and arbitrary CIDR prefixes via `ipaddr.js`,
  and wildcard rules match whole segments.
- Cloud admin-state sync (Supabase RPCs) is disabled while `ADMIN_PASSWORD`
  is still the built-in default, and the admin password is no longer the only
  guard exposed to public RPC callers.
- Rate-limit / failed-auth / revoked-session maps are pruned instead of
  growing without bound.
- Static-file compression honors `Accept-Encoding` q-value declines.
- The emulator sandbox only boots ROMs from same-origin messages and posts
  its ready signal to the same origin instead of `*`.
- Dependencies refreshed (express 4.22, cookie 0.7, ws 8.23, tap 21); test
  suite migrated to tap 21 with new auth-hardening regression specs.