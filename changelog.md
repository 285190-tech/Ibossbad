# Changelog

Release notes for Ibossbad are tracked in the GitHub releases / commit history
of this repository: https://github.com/285190-tech/Ibossbad/releases

(The upstream [node-unblocker](https://github.com/nfriedly/node-unblocker) wiki
changelog no longer applies to this fork.)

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