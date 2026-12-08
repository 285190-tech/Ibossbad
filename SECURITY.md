# Security policy

Ibossbad is a self-hosted proxy: it accepts arbitrary URLs from its users and
connects to them from the server. A bug here can expose the host's network, the
admin panel, or the accounts of everyone using the instance. Please report
security issues privately instead of opening a public issue.

## Supported versions

Security fixes land on `master` and are released as patch versions of the
current minor line. Older minor versions do not receive backports; the
recommended upgrade path is to pull the latest `master` (or the newest release
tag) and restart.

| Version | Supported |
| ------- | --------- |
| 9.1.x   | ✅        |
| < 9.1   | ❌        |

## Reporting a vulnerability

1. Open the repository's **Security** tab and choose **Report a vulnerability**
   (GitHub private security advisories). This keeps the report private and
   gives us a place to coordinate a fix and a CVE if one is warranted.
2. Include: affected version/commit, the deployment shape (Stream engine,
   Scramjet, self-hosted Wisp, Supabase enabled, content origin set), a minimal
   reproduction, and the impact you believe it has.
3. Do **not** include live secrets, other people's data, or a working exploit
   against an instance you do not own. A description of the technique is
   enough.

We aim to acknowledge a report within 5 business days, agree on a disclosure
timeline with you, and credit you in the release notes unless you prefer to stay
anonymous.

## In scope

- Authentication and authorization bypasses: access gate, admin cookie,
  session signing, temporary keys, invites, LootLabs claims, Maintenance
  Lockdown, IP bans and rate limits.
- Server-side request forgery and egress-policy escapes: private/loopback/
  link-local/metadata destinations, DNS rebinding, redirect handling, the
  self-hosted `/wisp/` relay, `/proxy/` HTTP and WebSocket paths, safe downloads,
  MGG mirror fetching, Supabase and webhook calls.
- Cross-site scripting or HTML injection in the application shell, admin panel,
  service worker recovery pages, or chat/poll rendering.
- Cross-site request forgery, cross-site WebSocket hijacking, and
  `PROXY_CONTENT_ORIGIN` isolation bypasses.
- Secret or credential exposure: admin password, `SESSION_SECRET`, Supabase
  service keys, other users' IP addresses, session cookies.
- Denial of service that a single unauthenticated client can trigger
  (unbounded memory, decompression bombs, header/stream exhaustion).

## Out of scope

- Anything that requires the admin password, shell access to the host, or the
  ability to run code on the server already.
- Vulnerabilities in proxied third-party sites, in the games/media served from
  mirrors, or in the Scramjet/Vendor browser bundles upstream. Report those
  upstream; tell us if Ibossbad's wiring makes them worse.
- Self-XSS, missing security headers on proxied content (see below), or
  clickjacking of pages you alone can see.
- Operator misconfiguration: leaving the built-in `ADMIN_PASSWORD`, exposing the
  port without TLS, enabling `allowPrivateProxyTargets`, or running multiple
  instances in one process. These are documented as unsafe in
  [`readme.md`](../readme.md) and [`docs/server-egress.md`](server-egress.md).
- The `u1_` stealth-link token being reversible: it is documented as
  obfuscation, not authentication, and grants no policy bypass.
- Reports produced solely by a scanner with no demonstrated impact.

## Known, documented limitations

These are accepted risks tracked in
[`docs/security-audit-notes.md`](security-audit-notes.md) — please read that
document before reporting them:

- Proxied pages run JavaScript in the application origin unless
  `PROXY_CONTENT_ORIGIN` is configured; the Scramjet engine is **not** isolated
  by that setting.
- No strict Content-Security-Policy is applied to the shell (the runtime needs
  `blob:`/`data:` URLs, WASM, and dynamic execution).
- The Supabase admin store is protected by the admin password via RPCs defined
  outside this repository.
- External WISP relays apply their own egress policy, not this server's.

## Hardening checklist for operators

- Set a unique `ADMIN_PASSWORD` (≥ 12 characters) and a stable
  `SESSION_SECRET`; the server refuses to start in production with the built-in
  default.
- Put TLS in front of the app and list the proxy in `TRUSTED_PROXIES`.
- Configure `PROXY_CONTENT_ORIGIN` when untrusted sites are proxied through the
  Stream engine.
- Restrict outbound traffic at the network boundary as described in
  [`docs/server-egress.md`](server-egress.md).
- Keep the dependency tree current; CI gates production dependencies with
  `npm audit --omit=dev`.
