# Deployment guide

Ibossbad is a general-purpose proxy. Deploy it behind TLS, restrict its
network egress, and treat the admin password and session secret as
high-value secrets. This guide covers the common paths; see
[`server-egress.md`](server-egress.md) for the firewall policy the proxy
relies on as defense in depth.

## Environment

Copy [`.env.example`](../.env.example) to `.env` and fill it in. Options:

```bash
# npm start reads .env from the repository root when it exists
npm start

# bare entry point: does NOT read .env, so pass it explicitly (Node 20.6+)
node --env-file=.env server.js

# or export into the environment
set -a; . ./.env; set +a; node server.js
```

`npm start` runs `scripts/start.js`, which loads `.env` with
`lib/load-env.js`: existing environment variables always win, quotes and
trailing comments are handled, and a malformed line aborts startup with its file
and line number. Docker, compose and systemd inject the environment themselves
and keep using `node server.js`, so they are unaffected.

At minimum set `PROXY_PASSCODE`, a unique `ADMIN_PASSWORD` of at least 12
characters, and a stable `SESSION_SECRET` (otherwise every restart invalidates
all sessions). Production startup rejects the committed `ibossadmin` default as
well as any shorter password; the weak-password override is for local testing
only.

Set `NODE_ENV=production` on real deployments (the Dockerfile and compose file
already do). It is not cosmetic: production refuses the committed default
`ADMIN_PASSWORD` and anything shorter than 12 characters, and it serves shell
assets with a 1-hour `Cache-Control` instead of revalidating on every load.
A bare `node server.js`/`npm start` outside Docker leaves it unset, which means
"development".

An empty `PROXY_PASSCODE` (or `DISABLE_PASSCODE=true`) opens the gate to anyone
who can reach the port. That is intentional for local use, and the server logs a
notice at startup so an accidentally-open deployment is visible in the logs.

## Docker / Compose

```bash
cp .env.example .env   # edit it
docker compose up -d
```

The image runs as the unprivileged `node` user, exposes 8080, and includes a
health check against `/api/health`. `server.js` handles `SIGTERM`/`SIGINT`:
it stops background timers, disconnects live relay tunnels, flushes queued
cloud logs, and drains HTTP connections (10s hard cap). Compose sets
`stop_grace_period: 15s` to allow that.

## systemd (bare metal)

```ini
# /etc/systemd/system/ibossbad.service
[Unit]
Description=Ibossbad proxy
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=ibossbad
WorkingDirectory=/opt/ibossbad
EnvironmentFile=/opt/ibossbad/.env
ExecStart=/usr/bin/node server.js
Restart=on-failure
RestartSec=3
# Graceful shutdown: server.js drains on SIGTERM.
KillSignal=SIGTERM
TimeoutStopSec=15
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
# No ReadWritePaths needed: the server holds runtime state in memory (and
# optionally in Supabase) without writing to the local filesystem.

[Install]
WantedBy=multi-user.target
```

## Reverse proxy & client IPs

Terminate TLS at nginx/Caddy/your platform and forward to the app. **Add the
proxy's address to `TRUSTED_PROXIES`** so `X-Forwarded-For`/`CF-Connecting-IP`
/`X-Real-IP` are honored for bans, rate limits, and brute-force lockouts.
Forwarded headers from any other peer are ignored, so clients cannot spoof
their IP. Example nginx location:

```nginx
location / {
  proxy_pass http://127.0.0.1:8080;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
  # WebSocket / Wisp relay upgrades:
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_read_timeout 300s;
}
```

If the proxy is on another host, set `TRUSTED_PROXIES` to its IP/CIDR (the
default trusts loopback only).

## Origin isolation (recommended for the Stream engine)

Proxied sites execute JavaScript. By default the legacy `/proxy/` Stream
engine serves that content on the application origin, where it could call
`/api/*` with the viewer's cookies. Set `PROXY_CONTENT_ORIGIN` to a separate
origin (e.g. `https://content.example.com`, DNS + TLS pointing at the same
server) to confine Stream content there:

```bash
PROXY_CONTENT_ORIGIN=https://content.example.com
```

The app origin then hands Stream navigations to the content origin with a
short-lived signed ticket; the content origin serves proxy content but never
the shell, API, or admin suite. See
[`security-audit-notes.md`](security-audit-notes.md) for the remaining
Scramjet-engine limitation.

## Egress firewall

The app filters DNS answers and pins public unicast addresses on every
server-side fetch, but a general-purpose proxy should also be confined at the
network boundary. Deny outbound traffic to loopback, RFC1918/ULA, link-local,
carrier-grade NAT, multicast, reserved, and cloud-metadata ranges for **both
IPv4 and IPv6**, and allow only the resolver(s) and public services the
instance needs. [`server-egress.md`](server-egress.md) has the full checklist.

## Health & shutdown

- `GET /api/health` → `{ ok, uptime }` (unauthenticated, rate-limit exempt).
- `SIGTERM`/`SIGINT` → graceful drain (see above). Use it for zero-dropped-state
  deploys; queued cloud access logs are flushed before exit.
