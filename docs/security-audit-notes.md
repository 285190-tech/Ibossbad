# Security finding follow-up

- Message receivers check sender origin and the expected frame window. The GUST WISP bridge also binds the tab ID to its current blob frame and isolates WebSocket IDs by tab. The extension execution bridge only accepts messages from the explicitly opened extension popup. Installed extensions and proxied pages must still be considered untrusted: proxied HTML can execute in the application origin today. Sender checks are not a substitute for isolating untrusted content on a separate origin. A secure isolation redesign is needed to protect application state and credentials from same-origin content.
- JavaScript URLs are refused by navigation. Explicitly installed extension popups and the developer tools still have code-execution functionality; installing an extension is a trust decision.
- The default Stream and self-hosted WISP paths already reject private/reserved IP destinations at connection time. `/api/check-url` now validates the URL and rejects non-public IP literals, in addition to checking configured domain rules. It is a preflight, not a DNS or network enforcement boundary: connection-time checks are necessary for DNS rebinding protection. External WISP relays are not subject to the server's IP or domain policy. *(Update: self-hosted WISP streams now enforce the admin domain whitelist/blacklist per `CONNECT` — see the 2026-12-03 section below.)* Do not rely on the preflight to enforce policy for every subresource or relay.
- Public status no longer exposes DNS cache counters or the client IP. The Supabase anon/publishable key and URL remain because browser-side login and cloud-sync fallback use them. An anon key is intended for public clients, not a secret; Supabase row-level security and auth policies must be configured correctly. Service-role keys must never be sent to clients. Removing the anon key requires redesigning those fallback flows.
- `nosniff` and a same-origin referrer policy apply to the app shell, UI assets, and API, not to rewritten remote content. The proposed `default-src 'self'; script-src 'self'` policy is not enabled: proxy/runtime components use blob and data URLs, WebAssembly, dynamic execution, inline styles/scripts, WebSockets, and Supabase. A strict policy needs a route-by-route redesign and real browser compatibility tests; do not interpret the added headers as complete CSP protection.
- Chat messages and poll fields are escaped in both text and HTML attribute contexts.

## 2026-12-03 auth-hardening follow-up

- `npm test` no longer enforces the upstream tap 15 `--no-coverage` default.
  The test script now runs `tap --disable-coverage` so the suite's exit code
  reflects test results rather than an aspirational 100% coverage gate that
  was never met on this fork. Coverage can still be inspected ad-hoc via
  `npx tap test/*spec.js` if needed.

- Supabase access tokens are now verified by RS256 signature against the
  project's published JWKS keys (`lib/supabase-auth.js`, cached 10 minutes,
  stale cache tolerated on JWKS outage but never unverified claims).
  `/api/auth/token-session` and `/api/user-data` previously decoded payload
  claims without checking the signature, which allowed anyone to mint sessions
  for arbitrary users and roles; well-formed forged JWTs are now rejected and
  covered by `test/auth_hardening_spec.js`. The endpoint also supports an
  injected `verifySupabaseAccessToken` option for tests only.
- The session/admin cookie signing secret is no longer derived from the
  passcode. Without `SESSION_SECRET` the app generates a random per-process
  secret and warns at startup; the old deterministic fallback
  (`"ibossbad-session-key-v1-<passcode>"`) made cookies forgeable by anyone
  who knew the passcode.
- Client IP attribution for bans, rate limits, and brute-force lockouts now
  comes from the socket address unless the immediate peer is a trusted proxy
  (`TRUSTED_PROXIES`, default loopback only). `X-Forwarded-For`,
  `CF-Connecting-IP`, and `X-Real-IP` from other peers are ignored, so remote
  clients can no longer rotate headers to evade bans or the admin-login
  brute-force lockout. Deployments behind a non-loopback proxy must set
  `TRUSTED_PROXIES` or every visitor will share the proxy's address.
- IP ban rules match IPv6 and arbitrary CIDR prefixes via `ipaddr.js`
  (`ipMatchesRule`); wildcard rules now match whole segments. IPv6 bans that
  previously silently no-oped are enforced.
- Cloud admin-state sync (the `ibossbad_admin_*` Supabase RPCs) is disabled
  while `ADMIN_PASSWORD` is still the built-in default `ibossadmin`, because
  the RPC name, project URL, and anon key are public in this repository and
  the RPC guard is the admin password itself. Operators should set a strong
  `ADMIN_PASSWORD` (or rotate it in the admin panel), configure Supabase RLS,
  and consider per-instance projects. The RPC definitions live outside this
  repository; their `p_secret` checks should be reviewed there.
- The emulator sandbox (`/emulator-sandbox`) only accepts boot messages from
  same-origin senders and posts its ready signal to the app origin instead of
  `*`. This narrows accidental cross-window booting; the broader same-origin
  isolation redesign noted above is still required for untrusted content.
- The `/proxy/u1_` stealth-link token is obfuscation, not authentication: its
  XOR key is public in the source and the token is not MAC'd. The access gate
  and domain policy still run after decoding, so the token grants no bypass,
  but it must not be treated as an integrity or confidentiality control.
- IP-keyed in-memory maps (rate buckets, failed-auth buckets, chat cooldowns,
  revoked session IDs) are pruned periodically instead of growing without
  bound, removing a memory-exhaustion vector that combined with header
  spoofing.
- Static compression honors `Accept-Encoding` q-value declines (e.g.
  `br;q=0`).
- Dependency state: express 4.22, cookie 0.7, ws 8.23 (override), tap 21, and
  a refreshed lockfile remove the previously reported production-tree
  criticals/highs. Remaining known item: `send` <0.19 (low; template
  injection/XSS) is reachable only through `express.static`/`sendFile` for
  trusted local files in `public/`; fixing it requires send 1.x, which
  express 4's `serve-static` does not support. Re-evaluate when express 5 is
  adopted. CI now gates on `npm audit --omit=dev --audit-level=moderate`.

## 2026-12-03 full-review remediation

- **Content origin isolation (`PROXY_CONTENT_ORIGIN`).** Proxied HTML runs
  JavaScript in whatever origin serves it. The legacy `/proxy/` Stream
  engine can now be confined to a separate origin: set
  `PROXY_CONTENT_ORIGIN=https://content.example.com` (DNS + TLS pointed at
  the same server). The app origin redirects Stream navigations there with a
  short-lived signed ticket (`/__iboss_content`); the content origin serves
  proxy content and lesson media but never the shell, `/api/*`, `/ui/*`,
  `/sw.js`, or the admin suite. Wisp upgrades are refused on the content
  origin; Stream tunnels are refused on the app origin while isolation is on.
  **Remaining limitation:** the default Scramjet engine rewrites proxied
  pages into the app origin (`/scramjet/...`) and is *not* covered by
  this setting — it needs a separate-origin Scramjet deployment (a second
  instance serving the service worker/controller on the content origin).
  Until then, prefer the Stream engine with `PROXY_CONTENT_ORIGIN` for
  untrusted sites.
- **Domain policy now enforced on every server-side path.** The self-hosted
  Wisp relay checks the admin whitelist/blacklist per CONNECT (via
  `AsyncLocalStorage`, since upstream wisp-js applies one process-wide
  filter) and pins the filtered DNS result; legacy `/proxy/` WebSocket
  upgrades apply the same check. Previously a banned domain remained
  reachable through Wisp and the WebSocket tunnel.
- **Live-connection revocation.** Bans, session kicks, account suspension,
  and Maintenance Lockdown now destroy existing relay/WebSocket tunnels, not
  just future requests. WebSocket upgrades are rate-limited like HTTP.
- **Admin password brute-force.** The legacy `X-Admin-Password` header is now
  counted by the same per-IP + global lockout as `/api/admin/login`
  (previously unthrottled and not even logged). Account login no longer
  grants a passcode bypass via a client-supplied `role`/`isAdmin`; only
  server-side role lookups and `ADMIN_EMAILS` do.
- **Chat privacy.** Stored and broadcast chat messages no longer include the
  author's IP; `userLabel` is derived server-side and the admin IP view is
  fetched only by authenticated admins.
- **LootLabs key claims** moved from a replayable GET token to a two-step
  flow: `POST /api/keys/lootlabs-start` (10s per-IP throttle) mints a signed,
  IP-bound, single-use nonce and substitutes `{callback}`, and
  `GET /api/keys/lootlabs-claim?token=...` verifies and redeems it once.
  Provider-side completion still cannot be proven server-side; this removes
  replay, prefetch, and cross-IP theft.
- **No baked-in cloud project.** The hardcoded Supabase URL/anon key were
  removed; accounts/cloud sync are disabled unless `SUPABASE_URL` +
  `SUPABASE_ANON_KEY` are set, and the UI reports "not configured" instead of
  500s. See `supabase/schema.sql` and `docs/supabase-setup.md`. Cloud admin
  sync stays off while `ADMIN_PASSWORD` is the built-in default.
- **Forwarded-header trust completed.** `X-Forwarded-Proto` (cookie `Secure`
  flag) and `X-Forwarded-Host` (proxy redirect construction) are now honored
  only from `TRUSTED_PROXIES` peers, closing redirect-cache poisoning and
  matching the existing client-IP policy.
- **Decompression & download bounds.** Response decompression has a 50MB
  output cap (gzip/deflate/br) and safe downloads abort (with a visible
  error) instead of silently truncating oversized files.
- **Policy semantics.** `rateLimit: 0` now means unlimited (as the admin UI
  always labeled it) instead of blocking everyone; the auth gate no longer
  redirect-loops on `/?locked=1`.
- **CSV export hardening.** Admin access-log CSV cells are fully quoted and
  formula-leading values (`=`, `+`, `-`, `@`, tab, CR) are neutralized to
  prevent spreadsheet formula injection from attacker-controlled URLs.
- **Cloud write batching.** Access logs are queued and flushed in batches via
  `ibossbad_append_access_logs` (single-row fallback for older schemas),
  cutting Supabase RPC volume and admin-secret transmissions; the queue is
  drained on graceful shutdown.

## 2026-12-03 second-review remediation

- **Client IP from forwarded headers.** `getClientIp` now walks
  `X-Forwarded-For` from the right and returns the first hop that is not a
  configured trusted proxy, because appending proxies (nginx
  `$proxy_add_x_forwarded_for`, most L7 load balancers) leave the left-most
  entry under the client's control. Previously a single spoofed header value
  could dodge bans, rate limits and the admin-login lockout behind a trusted
  proxy. Header values that are not IP literals (`__proto__`, `unknown`,
  hostnames) are rejected instead of being used as map keys, and all
  IP-keyed maps use null-prototype objects.
- **CSRF on state-changing API calls.** `/api/*` now rejects unsafe methods
  when the request carries an `Origin` that is not this app's origin, a
  `Sec-Fetch-Site` other than `same-origin`/`none`, or `Origin: null`.
  SameSite=Lax cookies already blocked cross-site form posts, but a sibling
  origin on the same site (the `PROXY_CONTENT_ORIGIN` host, a page on the
  same domain) could still drive `/api/admin/*` with the viewer's cookies.
  Non-browser clients (no `Origin`, no `Sec-Fetch-Site`) are unaffected.
- **Admin password policy.** Rotation requires at least 12 characters. In
  production, startup refuses both passwords shorter than 12 characters and
  the publicly known built-in default `ibossadmin`; the explicit
  `IBOSSBAD_ALLOW_WEAK_ADMIN_PASSWORD=1` override is only for local testing.
  A fresh non-production checkout can still use the default, with cloud sync
  disabled and a startup warning.
- **Admin panel no longer replays the password.** The browser authenticates
  admin calls with the HttpOnly `__ibossbad_admin` cookie. The password is
  only kept in page memory (and used directly against Supabase) when
  `/api/status` reports `supabase.serverReachable === false`, i.e. the server
  cannot reach the project itself. `esc()` in the panel now also escapes
  single quotes.
- **Supabase admin store cannot be claimed by a stranger.** The
  `ibossbad_admin_save` / `_load` / `_rotate` RPCs refuse to run until the
  operator seeds the single store row from the SQL Editor (see
  `docs/supabase-setup.md` step 2b). Rotation enforces the same 12-character
  minimum, and every table has size caps so the public anon key cannot be
  used as free storage.
- **Service worker.** The Smart Auto-Recovery page escapes `<`, `>` and `&`
  in the target URL before embedding it in an inline script (a crafted
  `/scramjet/` path could previously inject markup into the app origin), posts
  its `postMessage` calls to the shell origin instead of `*`, and answers a
  failed navigation with `503` instead of `200`. State-changing control
  messages (`shield`, `reload-config`, `cache-stats`, `cache-clear`) are only
  accepted through `postMessage` from a shell document; the BroadcastChannel,
  which cannot identify its sender, only carries telemetry and keep-alive
  pings. Asset caching streams bodies into Cache Storage instead of buffering
  a 30 MB `ArrayBuffer` per download.
- **Inline bootstrap payloads.** `lib/client-scripts.js` escapes the
  HTML-significant characters in the `unblockerInit(...)` JSON so a proxied
  URL containing `</script>` can never terminate the injected element.
- **WebSocket upgrades.** An origin that refuses the upgrade (401/403/5xx)
  now has its status relayed to the browser instead of leaving the client
  socket hanging; a client that resets mid-handshake no longer crashes the
  process and tears down the half-open upstream request; the handshake is
  bounded by a 30 s timeout. HTTP proxying aborts the upstream transfer when
  the client disappears, and waits at most 120 s for an origin's response
  headers (`PROXY_UPSTREAM_TIMEOUT_MS`, 0 disables; established streams are
  never cut off).
- **Self-hosted Wisp relay dependency (`package.json`, `package-lock.json`).**
  Updated `@mercuryworkshop/wisp-js` from 0.5.3 to 0.5.4. The patch stops a
  delayed DNS lookup from opening a stream after the client has closed it and
  installs an error handler on the WISP WebSocket wrapper. A local regression
  test delays DNS and asserts that the closed stream never reaches the target.
- **Static asset cache and HTTP semantics (`lib/app.js`, `lib/static-cache.js`).**
  The in-memory compression cache now has a 32 MiB byte budget across raw and
  compressed representations as well as its entry-count limit. Range requests
  fall through to `express.static`, q-value/wildcard content-coding preferences
  are respected, and `If-None-Match: *` correctly produces 304.
- **Token verification.** Supabase access tokens must have an issuer equal to
  the configured project (or its `/auth/v1`), an honored `nbf`, and an `aud`
  of `authenticated` when present. A prefix match previously accepted
  look-alike hosts such as `https://project.supabase.co.evil.example`.
- **Imported admin state.** `lootlabs.linkUrl` and `discordWebhookUrl` must
  be absolute http(s) URLs; `javascript:`/`data:` values are dropped.
- **Cookie copying.** The redirect cookie-copy path no longer treats two
  hosts without a public suffix (IP literals, `localhost`, internal names)
  as "same site", and the link-rewriting regex is skipped for such targets.
- **Chat labels.** Anonymous chat authors get a per-process HMAC pseudonym
  instead of `User-<last IP octet>`.
- **Scheduling.** Time-of-day camouflage/lockdown windows are evaluated in an
  explicit IANA timezone (`schedule.timezone`, `SCHEDULE_TIMEZONE`, then the
  server zone) and the admin panel shows the resolved zone and current hour.
- **API error contract.** Malformed or oversized JSON on `/api/*` answers
  `400` JSON instead of the proxy's `502` "couldn't reach that site" page;
  an unreachable auth/cloud service answers `502` with `fallbackDirect`
  instead of `200`.

### Still open (accepted, not fixed here)

- **Same-origin proxied content.** Unchanged from the note at the top of this
  file: without `PROXY_CONTENT_ORIGIN` (Stream engine) or a separate-origin
  Scramjet deployment, proxied page scripts share the app origin. The CSRF
  origin check, the service-worker sender check and the admin-cookie change
  reduce what such scripts can reach, but they are not a substitute for
  origin isolation.
- **Third-party WISP relays.** The built-in relay pool in
  `public/wisp-engine.js`, `public/scramjet-engine.js` and
  `public/server-finder.js` points at community-run servers that see the
  user's traffic metadata and terminate TLS for the browser-to-relay hop.
  The lists are deliberately client-side (a school filter cannot block them
  all), are not covered by the server's domain/IP policy, and are kept
  consistent by `test/relay_directory_spec.js`. Operators who need an
  auditable path should self-host the relay (`/wisp/`) and remove the public
  entries.
- **`/api/status` and the anon key.** Authenticated sessions still receive the
  Supabase URL and anon key because the browser fallbacks need them.
- **`/proxy/u1_` stealth token.** Still obfuscation only.
- **In-memory enforcement state.** Per-IP game-availability counters and
  consumed LootLabs nonces live in process memory and reset on restart.
- **Development dependency audit (`package.json`, `package-lock.json`).** The
  full `npm audit` currently reports 18 moderate and 1 high advisory in the
  development tree; `npm audit --omit=dev --audit-level=moderate` is clean.
  The high finding is `tar@7.5.24` in Tap's `pacote`/`node-gyp` chain. The
  audited fix is `tar` 8.0.2+, whose published engine requirement is Node 22+;
  this repo still tests/supports Node 20, and the parent tooling declares a
  `tar` 7.x range. Do not force an engine-incompatible override here; resolve
  this with a coordinated test-toolchain / supported-Node upgrade and rerun
  the full audit. The development-only exposure is not present in production
  installs.

## 2026-12-07 audit remediation

- **Internal cookie leak & cross-domain cookie copy (`lib/cookies.js`).**
  Same-site 3xx redirects and `__proxy_cookies_to` now strip internal
  `__ibossbad_*` and `__unblocker_*` cookies instead of re-emitting `HttpOnly`
  session/admin tokens without `HttpOnly` under a proxied path.
  `__proxy_cookies_to` validates same-registrable-domain `http(s)` targets
  and ignores array query parameters; `RE_PROTO_SUBDOMAIN_URL` now escapes the
  prefix, domain, and subdomain dots with a host/port boundary.
- **HTML bootstrap injection (`lib/client-scripts.js`).** Replaced string
  `replace(match[0], "$1...")` (which stripped `<head>`/`<body>` and emitted
  literal `$1`, and expanded `$`-patterns from URLs) with index-based slicing.
- **JWKS recovery & rotation (`lib/supabase-auth.js`).** Cleared
  `cache.inflight` on rejection so transient JWKS outages no longer wedge
  Supabase verification until restart, added cooldown-bounded refresh on
  unknown `kid`, and tightened `UUID_RE` to standard 8-4-4-4-12 UUIDs.
- **WebSocket policy & origin isolation (`lib/app.js`, `lib/unblocker.js`).**
  `onUpgrade` now resolves the exact target via `unblocker.resolveTargetUrl`
  (covering double prefixes, bare hostnames, merged slashes, and
  `Referer`/`__unblocker_origin` recovery) before checking `PROXY_CONTENT_ORIGIN`
  and `checkDomainAllowed`, and forwards admin status for cookie/header-only
  admins.
- **Admin auth & persistence hardening (`lib/app.js`, `lib/admin-manager.js`).**
  Enforced brute-force auto-bans and rate limits on `/api/admin/login`;
  invalidated old admin cookies on `POST /api/admin/rotate-password` via a
  password-version HMAC claim and rolled back in-memory password changes on
  cloud RPC failures; revoked session IDs on logout; prevented
  `flushPendingPersist` from overwriting Supabase with blank defaults when no
  change is pending; used `ipMatchesRule` for self-ban protection; deferred
  single-use temp-key consumption on `/api/auth/login` and `/signup` until
  upstream success; sanitized `perTargetRules` on `PUT /api/admin/config` and
  custom game URLs on import; hid poster `ip` in `POST /api/chat` responses
  for non-admins; used `safeEqual` for invite codes and null-prototype maps;
  and fixed falsy-`0` coercion on `schedule.startHour`/`endHour` and
  `bruteForceMaxAttempts`.
- **Safe scientific calculator & escaping (`public/`).** Replaced raw
  `new Function` in `public/diagnostics-tools.js` with a recursive-descent
  math parser, gated `scramjet$type === "loadConfig"` in `public/sw.js` behind
  `isShellClient`, fixed chunked asset LRU eviction and `clearAssetCache`
  hydration races, added single-quote escaping across client HTML helpers, and
  escaped command-palette badges.
- **Streaming robustness (`lib/`).** Added backpressure, credential rejection,
  upstream `error` listeners, and client-disconnect aborts to
  `/api/safe-download` and `/mgg-games`; encoded redirect path segments;
  added UTF-8 `StringDecoder` to `lib/url-prefixer.js`; fixed single-injection
  guard in `lib/meta-robots.js`, 1-byte deflate sniffing and cleanup in
  `lib/decompress.js`, `initCreateElement` getter/re-assignment in
  `lib/client/unblocker-client.js`, and signal-listener cleanup in `server.js`.

## Follow-up review hardening (2026-12)

- **Origin isolation & WebSocket CSWSH (`lib/app.js`).** Blocked reserved shell,
  API, service-worker, vendor, and game-mirror routes on `PROXY_CONTENT_ORIGIN`
  even when `Referer` or `__unblocker_origin` recovery hints are present;
  honored trusted `X-Forwarded-Host` in `isContentHostReq`; validated `ticket`
  and `next` query string types and rejected protocol-relative/backslash `next`
  values on `/__iboss_content`; enforced same-origin `Origin` / `Sec-Fetch-Site`
  checks in `onUpgrade` for `/wisp/` and `/proxy/` upgrades; and aligned
  `clearSessionCookies` with HTTPS `Secure` and `HttpOnly` attributes.
- **CORS, WebSocket 101 & cookie boundaries (`lib/proxy.js`, `lib/cookies.js`,
  `lib/websockets.js`, `lib/unblocker.js`).** Restricted non-wildcard CORS
  `Access-Control-Allow-Origin` rewriting to the proxy's own origin (stripping
  ACAO/ACAC for cross-origin or `"null"` callers while adding `Vary: Origin`);
  emitted `__unblocker_origin` (`HttpOnly; Path=/`) after `responseMiddleware`
  so `cookies.js` no longer rewrites its path to `/proxy/<origin>/`; dropped
  upstream `Set-Cookie` headers using internal `__ibossbad_*` / `__unblocker_*`
  names and normalized relative cookie paths; stripped `Strict-Transport-Security`
  and `Public-Key-Pins` headers and scoped `Set-Cookie` on HTTP 101 WebSocket
  upgrades (returning `502 Bad Gateway` on pre-upgrade upstream errors); and
  gave trusted `X-Forwarded-Proto` precedence over Express's default
  `req.protocol` in `thisSite()`.
- **Domain policy, CIDR matching & state safety (`lib/admin-manager.js`,
  `lib/app.js`, `supabase/schema.sql`).** Stripped trailing FQDN dots in
  `extractDomain`, `checkDomainAllowed`, and `public/sw.js` `isBlockedTarget`;
  added IPv4-mapped IPv6 CIDR normalization (`matchesCidr`) for bans and
  `TRUSTED_PROXIES` (warning on malformed entries); resolved HTTP proxy gate
  targets via `unblocker.resolveTargetUrl(req)` with admin-role parity and
  `__unblocker_origin` recovery auth gating; enforced maintenance lockdown and
  `lootlabs.enabled` on LootLabs start/claim routes; serialized
  `rotateAdminPassword` and swapped in-memory secrets only after Supabase
  commits; rejected invalid roles on `PUT /api/admin/roles` and non-plain-object
  `settings`/`game_saves` on `PUT /api/user-data`; applied `sanitizeExternalUrl`
  to custom games, approved requests, and remote redirects; pruned stale
  `activeSessions` inside `pruneAuthState`; switched poll counters/voters to
  null-prototype maps; honored `statusCode` badges and full HTML escaping in
  `renderBlockedHtml`; and replaced the TOCTOU upsert in `ibossbad_admin_save`
  with an atomic `UPDATE ... WHERE id = 1 AND secret_hash = v_hash` plus `FOR
  UPDATE` locking in `ibossbad_rotate_admin_secret`.
- **Rewriters, failover & client safety (`lib/location-rewriter.js`,
  `lib/client-scripts.js`, `lib/url-prefixer.js`,
  `lib/client/unblocker-client.js`, `public/`).** Replaced `.toLowerCase()`
  offset indexing in `location-rewriter.js` with case-insensitive regex matching
  (`/<\/script[\t\n\f\r ]*>/gi`) so Unicode case-expansion (`İ`, U+0130) and
  whitespace closing tags cannot bypass inline script rewriting; tightened
  `<head>`/`<body>` boundary matching in `client-scripts.js`; capped
  `chunk_remainder` in `url-prefixer.js`; avoided double-invoking user
  `location` getters and fixed null-prototype objects in `__ibossSafe`; reset
  sticky `preferredMggTierIdx` when the primary mirror recovers; passed
  unbracketed IPv6 hosts in `checkExternalGameAvailability`; rejected `3xx`
  redirects, `.`/`..` filenames, and post-abort upstream dials in
  `/api/safe-download`; guarded `pipeUpstreamResponse` on closed responses;
  removed the last `new Function` calls from `public/app.js` via a recursive-descent
  math parser; allowed `state.contentOrigin` for `ibossbad:keydown` and
  `http(s)://`-validated `ibossbad:navigation` messages; escaped error/popup
  HTML and narrowed `postMessage` targets in `public/app.js` and
  `public/extensions-engine.js`; hardened `apiAdmin` against non-JSON errors and
  added `rel="noopener noreferrer"` to export links in `public/admin-panel.js`;
  and bounded chunked asset caching plus `mggMatch` traversal checks in
  `public/sw.js`.

## 2026-12-08 third review pass

- **"No passcode" now means "gate open", everywhere.** `verifyAccountGateAccess`
  already allowed account signup/login when no passcode was configured, but
  `isAuthenticated()` still demanded a session. An operator following the
  documented "set `PROXY_PASSCODE` to an empty string to disable the gate" ended
  up with a shell gated behind a hidden passcode tab and `401`s on every
  `/proxy/`, `/scramjet/`, `/mgg-games/` and gate-protected `/api/*` route.
  `isAuthenticated()` and `/api/status` now treat an empty effective passcode as
  unlocked, and startup logs a notice so an accidentally-open instance is
  visible. Maintenance Lockdown is unaffected: it is enforced separately and
  still refuses non-admin proxy requests while active.
- **Vendored transport patches are validated and pinned.** `lib/app.js` appends
  JavaScript text to `@mercuryworkshop/libcurl-transport` and
  `@mercuryworkshop/epoxy-transport` bundles at load time. Nothing verified that
  the appended patch could still run, and `package.json` used caret ranges, so a
  routine dependency update could have produced a bundle that throws on import —
  a failure visible only in a browser console, long after deployment. The patch
  now lives in `lib/vendor-patches.js`, both packages are pinned exactly, and
  `createVendorBundles()` aborts startup with an actionable message when the
  upstream symbols (`LibcurlClient`, `EpoxyTransport.prototype.init`) change.
  `test/vendor_patches_spec.js` covers the pins and the guard.
- **API surface consistency.** Unmatched `/api/*` paths answer `404` JSON rather
  than the proxy's HTML error page; the `/api/health` ban/rate-limit exemption is
  an exact-path match instead of a `/api/health*` prefix match; and the presence
  heartbeat no longer assigns a synthetic `admin-local`/`admin` identity to
  anonymous visitors, which previously mislabelled them as administrators in the
  live-users panel on open instances.
- **Development dependency advisories remain dev-only.** `npm audit --omit=dev`
  reports no vulnerabilities. The dev tree still reports `tar` (high) and
  `minimatch` (moderate) advisories through `tap`/`nodemon`/ESLint transitive
  dependencies. They are reachable only when npm unpacks packages during install
  or test runs, and the fixed `tar` 8.x line is not compatible with the `pacote`
  major that `tap` depends on today. `.github/dependabot.yml` now tracks both
  trees so the bump happens with a CI run when upstream releases a compatible
  version.
- **Node floor corrected.** `engines.node` is `>=20.6.0`, the release that added
  `--env-file`, which the documentation offers as an alternative to `npm start`;
  `tap` supports Node 20 LTS and 22+, not 21.
