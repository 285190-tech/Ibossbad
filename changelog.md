# Changelog

Release notes for Ibossbad are tracked in the GitHub releases / commit history
of this repository: https://github.com/285190-tech/Ibossbad/releases

(The upstream [node-unblocker](https://github.com/nfriedly/node-unblocker) wiki
changelog no longer applies to this fork.)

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