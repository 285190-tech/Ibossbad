# Supabase cloud setup

Ibossbad's cloud features (accounts, cross-device bookmarks/settings/game
saves, and persistent admin state + access logs) are **off by default**. No
Supabase project is baked into the source. To enable them, create your own
project and load the bundled schema.

## 1. Create a project

1. Create a project at [supabase.com](https://supabase.com) (or self-host
   Supabase).
2. Note the **Project URL** and the **anon / publishable key** from
   *Project Settings → API*. The anon key is designed for public clients; it
   is not a secret. Never use the `service_role` key here.

## 2. Load the schema

Open the project's **SQL Editor** and run the contents of
[`supabase/schema.sql`](../supabase/schema.sql). It creates:

| Object | Purpose |
| ------ | ------- |
| `ibossbad_admin_state` | Single-row admin config/bans/keys/roles store |
| `ibossbad_access_logs` | Bounded per-instance access log |
| `ibossbad_user_data` | Per-account bookmarks / settings / game saves |
| `ibossbad_admin_save` / `ibossbad_admin_load` RPCs | Persist & hydrate admin state |
| `ibossbad_rotate_admin_secret` RPC | Re-key the cloud store on password rotation |
| `ibossbad_append_access_logs` RPC | Batched access-log writes |
| `ibossbad_append_access_log` RPC | Legacy single-row write (fallback) |
| `ibossbad_clear_access_logs` RPC | Clear the instance's logs |

The admin RPCs are `SECURITY DEFINER` and guarded by a SHA-256 hash of the
admin password (`p_secret`); the plaintext password is never stored. Direct
table reads are denied by row-level security. `ibossbad_user_data` is
protected by `auth.uid()` policies so each account only touches its own row.
Every table also has size caps so the public anon key cannot be used to turn
a row into unlimited storage.

### 2b. Seed the admin store (required)

The admin RPCs **refuse to run until the single store row exists**. The anon
key and the RPC names are public, so "first write wins" would otherwise let
anyone on the internet claim an empty store with a secret of their choosing
and lock you out of cloud persistence. Run this once in the SQL Editor with
the same password you will set as `ADMIN_PASSWORD` (at least 12 characters):

```sql
insert into public.ibossbad_admin_state (id, secret_hash)
values (1, public.ibossbad_hash_secret('YOUR_ADMIN_PASSWORD'))
on conflict (id) do nothing;
```

Existing projects that have already saved state once can skip this step. To
change the password later, rotate it from the admin panel (or call
`ibossbad_rotate_admin_secret`); the database enforces the same 12-character
minimum as the server.

## 3. Configure the server

Set these environment variables (see [`.env.example`](../.env.example)):

```bash
SUPABASE_URL=https://YOUR-PROJECT.supabase.co
SUPABASE_ANON_KEY=YOUR-ANON-KEY
ADMIN_PASSWORD=a-long-unique-admin-password   # >= 12 characters
ADMIN_EMAILS=you@example.com   # optional: permanent ADMIN role accounts
```

Then restart. On boot the server hydrates saved bans/keys/roles/config from
`ibossbad_admin_load`, and admin changes persist via `ibossbad_admin_save`.

## 4. Enable email auth

In *Authentication → Providers*, enable **Email**. Decide whether to require
email confirmation. The signup flow handles the "confirm your email first"
case. Password login via `/api/auth/login` always requires the site passcode
(or a valid 12h key) unless the caller already has an active admin session;
verified JWT session exchange via `/api/auth/token-session` allows accounts
that already have a VIP/MOD/ADMIN role to resume without re-entering the
passcode.

## Security notes

- **Use a strong, unique `ADMIN_PASSWORD` of at least 12 characters.** The
  cloud RPC guard *is* that password, and the project URL, anon key, and RPC
  names are public. While `ADMIN_PASSWORD` is still the built-in default
  (`ibossadmin`), the server refuses to sync admin state at all, and in
  production (`NODE_ENV=production`) the server refuses to start with a
  password shorter than 12 characters.
- Cloud sync is **disabled until a non-default admin password is set**, so a
  fresh checkout never publishes state to a guessable secret.
- The server sends `p_secret` over HTTPS to the RPCs. Batched log writes
  reduce how often the secret crosses the wire compared to one RPC per visit.
- Supabase applies its own project-level rate limits to the RPCs; the app's
  per-IP brute-force lockout does not extend to direct RPC calls. Treat the
  admin password as a high-value secret and rotate it if exposed.
- The server normally performs every admin RPC itself. The browser only talks
  to Supabase directly (and only then keeps the admin password in page memory)
  when `/api/status` reports `supabase.serverReachable === false`, i.e. the
  server cannot reach the project.
- Row-level security on `ibossbad_user_data` is what keeps accounts isolated.
  Do not disable it or add permissive policies.
- Requests proxied through `/api/user-data` are subject to the Express JSON
  body limit (`512kb` in `lib/app.js`). The `ibossbad_user_data` table caps
  `game_saves` at `4 MB` (`pg_column_size(game_saves) <= 4194304`) to support
  larger saves written directly to Supabase when the client fallback is used;
  saves sent through `/api/user-data` must stay under `512kb`.
