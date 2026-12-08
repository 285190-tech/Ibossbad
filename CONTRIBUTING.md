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

* Node 21 is not supported by the test runner (`tap` accepts Node 20 LTS and
  22+), so use Node 22 from `.nvmrc` for local work; CI covers 20 and 22.

* Run `npm test` before opening a pull request. It runs ESLint (with Prettier),
  the game-catalog preflight (`npm run check:catalog`), and the full `tap` spec
  suite. CI (`.github/workflows/node.js.yml`) runs the same commands on Node 20
  and 22.
* `npm run test-coverage` runs the same specs with Istanbul instrumentation and
  prints a coverage summary (`--allow-incomplete-coverage`, because the suite is
  not at tap's default 100% gate). Use it to spot untested modules before adding
  a large feature; it is deliberately not part of `npm test`/CI because it is
  slower and reports through every loaded file.
* Please add tests for any significant feature or bugfix. Security-relevant
  behavior (auth, IP policy, egress filtering) should always come with a
  regression test — see `test/auth_hardening_spec.js` and
  `test/proxy_hardening_spec.js` for examples.
* For coding style, run `npm run autofix` (ESLint + Prettier with `--fix`).
* Never commit live secrets (passcodes, admin passwords, session secrets,
  Supabase service keys). Production configuration belongs in environment
  variables — see the table in `readme.md`.

* `@mercuryworkshop/libcurl-transport` and `@mercuryworkshop/epoxy-transport`
  are pinned to exact versions because `lib/vendor-patches.js` appends code to
  their bundles at runtime. To upgrade either one, bump the pin, update the
  patch if the bundle shape changed, and run
  `npx tap test/vendor_patches_spec.js` — it fails with an actionable message
  when the symbols the patch relies on disappear.

* Adding a new server directory or top-level file? Check `Dockerfile` (the image
  copies an explicit list, not the working tree) — CI builds and boots the image
  to catch a missed `COPY`.


Security reports
================

Do not open a public issue for a vulnerability. Follow
[`SECURITY.md`](SECURITY.md) (GitHub private security advisories) and include the
deployment shape and a minimal reproduction.