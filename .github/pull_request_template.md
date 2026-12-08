## What changed

<!-- One or two sentences. Link the issue this closes, if any. -->

## Checklist

- [ ] `npm test` passes locally (ESLint + catalog preflight + `tap`).
- [ ] Behavior changes come with a spec under `test/`; security-relevant
      changes include a regression test (see `test/auth_hardening_spec.js`,
      `test/proxy_hardening_spec.js`).
- [ ] No live secrets, passcodes, admin passwords, session secrets or Supabase
      service keys are committed.
- [ ] Documentation updated where behavior or configuration changed
      (`readme.md`, `docs/*`, `.env.example`, `changelog.md`).
- [ ] If a new server directory or top-level file was added, `Dockerfile` was
      updated — it copies an explicit list, and CI builds and boots the image.

## Risk notes

<!-- Anything reviewers should look at closely: auth, egress policy, the
     service worker, or the byte-patched Scramjet transports. -->
