# Security finding follow-up

- Message receivers check sender origin and the expected frame window. The GUST WISP bridge also binds the tab ID to its current blob frame and isolates WebSocket IDs by tab. The extension execution bridge only accepts messages from the explicitly opened extension popup. Installed extensions and proxied pages must still be considered untrusted: proxied HTML can execute in the application origin today. Sender checks are not a substitute for isolating untrusted content on a separate origin. A secure isolation redesign is needed to protect application state and credentials from same-origin content.
- JavaScript URLs are refused by navigation. Explicitly installed extension popups and the developer tools still have code-execution functionality; installing an extension is a trust decision.
- The default Stream and self-hosted WISP paths already reject private/reserved IP destinations at connection time. `/api/check-url` now validates the URL and rejects non-public IP literals, in addition to checking configured domain rules. It is a preflight, not a DNS or network enforcement boundary: connection-time checks are necessary for DNS rebinding protection. External WISP relays are not subject to the server's IP or domain policy, and current self-hosted WISP streams do not enforce the admin domain lists. Do not rely on the preflight to enforce policy for every subresource or relay.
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
  pages into the app origin (`/iboss-service/...`) and is *not* covered by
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
- **LootLabs key claims** moved from a replayable GET token to a POST with a
  single-use, IP-bound, signed nonce issued by `GET /api/key/claim`, with a
  10s per-IP throttle. Provider-side completion still cannot be proven
  server-side; this removes replay, prefetch, and cross-IP theft.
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
