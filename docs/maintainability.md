# Maintainability plan

The 9.1.0 security release intentionally did **not** bundle a large structural
refactor, to keep the test gate stable while security behavior changed. This
document scopes the two remaining maintainability items from the code review
so they can land as focused, independently-reviewed follow-up PRs.

## 1. Split the `lib/app.js` monolith

`lib/app.js` is ~5,000 lines and wires ~29 route groups plus middleware,
upgrade handling, relay policy, and shutdown into one closure.
`lib/admin-manager.js` (~2,600 lines) and the browser bundles
(`public/app.js` ~5,500 lines, `public/admin-panel.js` ~1,550 lines) are
similarly large. The goal is smaller, single-responsibility modules with
explicit dependencies — not a rewrite.

### Proposed module boundaries (server)

Extract pure / low-coupling helpers first (safest, no shared closure state):

| New module | Contents (today, inline in `lib/app.js`) |
| ---------- | ---------------------------------------- |
| `lib/content-origin.js` | `contentOrigin` parsing/validation, `isContentHostReq`, ticket sign/verify, `/__iboss_content` handoff, content-host allowlist |
| `lib/relay-policy.js` | Wisp `AsyncLocalStorage` context, per-CONNECT domain filter, `liveTunnelSockets` registry + destroy/enforce/close helpers |
| `lib/safe-download.js` | `safe-download` handler + size-cap options |
| `lib/lootlabs.js` | nonce issue/verify, claim throttle, key-claim routes |
| `lib/routes/auth.js` | passcode/login/signup/token-session routes |
| `lib/routes/admin.js` | admin config/dashboard/keys/roles/logs routes |
| `lib/routes/games.js` | catalog/availability/mirror routes |
| `lib/upgrade.js` | `onUpgrade` (WS rate limit, ban/lockdown checks, content-host rules, `/proxy/` WS domain check, Wisp attach) |

Keep `createApp(options)` as the composition root that constructs the admin
manager, builds the agents/egress policy, and mounts the extracted routers.
Shared state (admin manager, agents, session secret, config) is passed in
explicitly rather than captured from a giant closure.

### Extraction order (each step keeps `npm test` green)

1. `content-origin.js` and `safe-download.js` — already covered by
   `content_origin_spec.js` / `review_proxy_fixes_spec.js`; move + re-export,
   run the suite.
2. `relay-policy.js` + `upgrade.js` — covered by `review_proxy_fixes_spec.js`.
3. `lootlabs.js`, then the route groups — covered by `review_auth_fixes_spec.js`
   and the existing auth/admin specs.
4. Browser bundles: split `public/app.js` into engine adapters, UI panels, and
   state modules behind the existing global entry points; add a build step only
   if the no-bundler constraint is lifted (see CONTRIBUTING).

Each PR should move code without changing behavior, keep the regression specs
as the safety net, and add a module-level unit spec where one is missing.

## 2. ESLint / Prettier modernization

Current stack: ESLint `^7` with `.eslintrc.js`, `eslint-plugin-node`
(deprecated, no ESLint 9 support), `eslint-plugin-prettier`,
`eslint-config-prettier`, and Prettier `2.2.1`.

### Migration steps

1. Replace `eslint-plugin-node` with the maintained `eslint-plugin-n`
   (rule renames: `node/*` → `n/*`).
2. Upgrade ESLint 7 → 9 and convert `.eslintrc.js` to flat config
   (`eslint.config.js`), preserving the `public/**` browser/worker env and the
   `test/**` overrides.
3. Upgrade Prettier 2 → 3 and `eslint-plugin-prettier` / `eslint-config-prettier`
   to compatible majors. Prettier 3 changes defaults (e.g. trailing commas);
   run `prettier --write` once as a **separate, formatting-only commit** so the
   reformat diff is isolated from logic changes.
4. Enable `no-var` and `prefer-const` as **warnings** first (the codebase is
   `var`-heavy: ~480 in `lib/app.js` alone), then convert module-by-module
   alongside the split above, promoting to errors once a module is clean.
5. Keep `npm run lint` (`eslint .`) as the gate; do not add `--max-warnings`
   until the warning backlog is burned down.

### Guardrails

- Land the formatting-only commit separately from rule/behavior changes.
- Do not enable `--max-warnings 0` until `no-var`/`prefer-const` are clean.
- Re-run the full suite after each step; the security specs are the contract.

## 3. Test-suite hygiene

- `npm run test-spec` uses the recursive, quoted glob `test/**/*spec.js` so
  specs added in subdirectories (for example `test/routes/`, `test/lib/`) are
  picked up without editing `package.json`.
- `test/repo_hygiene_spec.js` guards the DX contract: readme/package version
  consistency, the recursive glob, CI least-privilege + concurrency, and a
  Docker build context that excludes secrets and dev-only trees.
- `test/lib_units_spec.js` gives the small response-header middleware
  (`content-length`, `host`, `hpkp`, `hsts`, `middleware-debugger`) direct
  unit coverage, so extracting them during the module split is safe.

## Status

- ✅ CSV export hardening (quoting + formula neutralization) — landed in 9.1.0.
- ✅ Graceful shutdown + `startServer` export — landed in 9.1.0.
- ✅ Recursive spec discovery, repo-hygiene and middleware unit specs — landed.
- ✅ Two more low-coupling modules extracted with their own specs:
  `lib/vendor-patches.js` (the runtime Scramjet transport patch, with an
  upstream-shape guard covered by `test/vendor_patches_spec.js`) and
  `lib/load-env.js` (the `.env` reader behind `npm start`, covered by
  `test/load_env_spec.js`).
- ⏳ Module split — scoped above, follow-up PRs. Current sizes:
  `lib/app.js` ~5,100 lines, `lib/admin-manager.js` ~2,700,
  `public/app.js` ~5,700, `public/admin-panel.js` ~1,550. Every subset moved so
  far kept the existing regression specs green, which is the intended cadence.
- ✅ High-severity `tar` advisory in the development dependency tree — pinned
  through npm's `overrides` to the patched 8.x release (8.1.5+); production
  dependencies remain clean (`npm audit --omit=dev`).
- ⏳ Remaining moderate advisories are in development-only dependency chains
  (`minimatch` via `nodemon`/ESLint, and tooling transitives via `tap`). The
  available remediation requires major upgrades to the ESLint/TAP toolchain;
  `.github/dependabot.yml` tracks them. CI keeps `npm audit --omit=dev` as the
  blocking production gate and now runs the full `npm audit` informationally
  on every build, so tooling advisories stay visible while those migrations are
  planned. The informational step is deliberately non-blocking until the
  incompatible major upgrades can be tested as a focused change.
- ⏳ ESLint 9 / Prettier 3 migration — scoped above, follow-up PR. The
  formatting-only `prettier --write` pass must not be mixed into a logic
  change: Prettier 2 already disagrees with parts of `readme.md` and
  `docs/security-audit-notes.md` (long table rows, `*emphasis*`), so running
  it today would create a large unrelated diff.
