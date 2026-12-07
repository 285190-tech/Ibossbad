Contributing to Ibossbad
========================

Ibossbad is a self-hosted fork of [node-unblocker](https://github.com/nfriedly/node-unblocker)
(AGPL-3.0). Contributions to **this** repository are made through pull requests
against https://github.com/285190-tech/Ibossbad. You are free to work on your own
fork without following these requirements (the terms of the AGPL still apply).

This project is licensed under the **AGPL-3.0** (see `LICENSE.txt`). By
contributing code you agree that your contribution is licensed under the same
terms as the rest of the project.


Tests and Style
===============

* Use Node 22 (`.nvmrc`), then run `npm ci`. CI also checks Node 20.
* Run `npm audit` when changing dependencies. CI gates production dependencies
  with `npm audit --omit=dev --audit-level=moderate`; development dependency
  advisories are not covered by that gate and still need review.

* Run `npm test` before opening a pull request. It runs ESLint (with Prettier),
  the game-catalog preflight (`npm run check:catalog`), and the full `tap` spec
  suite. CI (`.github/workflows/node.js.yml`) runs the same commands on Node 20
  and 22.
* Please add tests for any significant feature or bugfix. Security-relevant
  behavior (auth, IP policy, egress filtering) should always come with a
  regression test — see `test/auth_hardening_spec.js` and
  `test/proxy_hardening_spec.js` for examples.
* For coding style, run `npm run autofix` (ESLint + Prettier with `--fix`).
* Never commit live secrets (passcodes, admin passwords, session secrets,
  Supabase service keys). Production configuration belongs in environment
  variables — see the table in `readme.md`.