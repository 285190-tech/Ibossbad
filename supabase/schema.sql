-- Ibossbad cloud persistence schema
-- =================================
-- Run this once in your own Supabase project's SQL editor (or via the CLI)
-- before setting SUPABASE_URL / SUPABASE_ANON_KEY. It creates the admin
-- state store, the access-log store, the per-user cloud data table, and the
-- RPCs the server calls. See docs/supabase-setup.md for the full guide.
--
-- Security model:
--   * Admin state / logs are guarded by the admin password (p_secret). The
--     RPCs compare a SHA-256 hash; the plaintext password is never stored.
--     Direct table access is denied by RLS — only SECURITY DEFINER RPCs run.
--   * Per-user cloud data is guarded by Supabase Auth (auth.uid()) row-level
--     security, so each account can only read/write its own row.
--   * Use a strong, unique ADMIN_PASSWORD. The RPC guard is that password,
--     and the anon key + RPC names are public by design.
--
-- Bootstrapping (required once, from the SQL Editor — see step 2b in
-- docs/supabase-setup.md): the admin-state RPCs deliberately refuse to run
-- until the store row exists. Otherwise the first caller on the internet
-- could claim an empty store with a secret of their choosing and lock the
-- operator out of cloud persistence.
--
--   insert into public.ibossbad_admin_state (id, secret_hash)
--   values (1, public.ibossbad_hash_secret('YOUR_ADMIN_PASSWORD'))
--   on conflict (id) do nothing;

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- Admin state (single row per instance, keyed by the admin-secret hash)
-- ---------------------------------------------------------------------------
create table if not exists public.ibossbad_admin_state (
  id          integer primary key default 1,
  secret_hash text not null,
  state       jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now(),
  constraint ibossbad_admin_state_singleton check (id = 1),
  -- The RPCs are callable with the public anon key, so bound what one call
  -- can store instead of trusting the caller.
  constraint ibossbad_admin_state_size check (pg_column_size(state) <= 2097152)
);
alter table public.ibossbad_admin_state enable row level security;
-- No policies: direct access denied; only the definer RPCs below touch it.

-- ---------------------------------------------------------------------------
-- Access logs
-- ---------------------------------------------------------------------------
create table if not exists public.ibossbad_access_logs (
  id          bigint generated always as identity primary key,
  secret_hash text not null,
  ip          text,
  user_label  text,
  user_mode   text,
  engine      text,
  target_url  text,
  domain      text,
  created_at  timestamptz not null default now(),
  constraint ibossbad_access_logs_sizes check (
    (ip is null or length(ip) <= 64)
    and (user_label is null or length(user_label) <= 120)
    and (user_mode is null or length(user_mode) <= 32)
    and (engine is null or length(engine) <= 32)
    and (target_url is null or length(target_url) <= 2048)
    and (domain is null or length(domain) <= 255)
  )
);
create index if not exists ibossbad_access_logs_secret_idx
  on public.ibossbad_access_logs (secret_hash, id desc);
alter table public.ibossbad_access_logs enable row level security;

-- ---------------------------------------------------------------------------
-- Per-user cloud data (bookmarks / settings / game saves)
-- ---------------------------------------------------------------------------
create table if not exists public.ibossbad_user_data (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  bookmarks  jsonb not null default '[]'::jsonb,
  settings   jsonb not null default '{}'::jsonb,
  game_saves jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  -- Each account can only write its own row, but a single row is still a
  -- free storage primitive without these caps.
  constraint ibossbad_user_data_sizes check (
    pg_column_size(bookmarks) <= 524288
    and pg_column_size(settings) <= 131072
    and pg_column_size(game_saves) <= 4194304
  )
);

-- Upgrade path for projects created before the size guards existed.
do $$
begin
  if to_regclass('public.ibossbad_admin_state') is not null
     and not exists (
       select 1 from pg_constraint
       where conrelid = to_regclass('public.ibossbad_admin_state')
         and conname = 'ibossbad_admin_state_size'
     ) then
    -- "not valid" enforces the cap on every new write without failing the
    -- migration on rows that already exceed it.
    alter table public.ibossbad_admin_state
      add constraint ibossbad_admin_state_size check (pg_column_size(state) <= 2097152) not valid;
  end if;
  if to_regclass('public.ibossbad_access_logs') is not null
     and not exists (
       select 1 from pg_constraint
       where conrelid = to_regclass('public.ibossbad_access_logs')
         and conname = 'ibossbad_access_logs_sizes'
     ) then
    alter table public.ibossbad_access_logs
      add constraint ibossbad_access_logs_sizes check (
        (ip is null or length(ip) <= 64)
        and (user_label is null or length(user_label) <= 120)
        and (user_mode is null or length(user_mode) <= 32)
        and (engine is null or length(engine) <= 32)
        and (target_url is null or length(target_url) <= 2048)
        and (domain is null or length(domain) <= 255)
      ) not valid;
  end if;
  if to_regclass('public.ibossbad_user_data') is not null
     and not exists (
       select 1 from pg_constraint
       where conrelid = to_regclass('public.ibossbad_user_data')
         and conname = 'ibossbad_user_data_sizes'
     ) then
    alter table public.ibossbad_user_data
      add constraint ibossbad_user_data_sizes check (
        pg_column_size(bookmarks) <= 524288
        and pg_column_size(settings) <= 131072
        and pg_column_size(game_saves) <= 4194304
      ) not valid;
  end if;
end;
$$;
alter table public.ibossbad_user_data enable row level security;

drop policy if exists ibossbad_user_data_select on public.ibossbad_user_data;
create policy ibossbad_user_data_select on public.ibossbad_user_data
  for select using (auth.uid() = user_id);

drop policy if exists ibossbad_user_data_insert on public.ibossbad_user_data;
create policy ibossbad_user_data_insert on public.ibossbad_user_data
  for insert with check (auth.uid() = user_id);

drop policy if exists ibossbad_user_data_update on public.ibossbad_user_data;
create policy ibossbad_user_data_update on public.ibossbad_user_data
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists ibossbad_user_data_delete on public.ibossbad_user_data;
create policy ibossbad_user_data_delete on public.ibossbad_user_data
  for delete using (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- Helper: hash a secret with SHA-256 (stable across the RPCs)
-- ---------------------------------------------------------------------------
create or replace function public.ibossbad_hash_secret(p_secret text)
returns text
language sql
stable
set search_path = public, extensions
as $$
  select encode(extensions.digest(coalesce(p_secret, ''), 'sha256'), 'hex');
$$;

-- ---------------------------------------------------------------------------
-- Admin state save / load / rotate
-- ---------------------------------------------------------------------------
create or replace function public.ibossbad_admin_save(
  p_secret text,
  p_state  jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_hash text := public.ibossbad_hash_secret(p_secret);
  v_existing text;
begin
  if p_secret is null or length(p_secret) < 4 then
    raise exception 'invalid admin secret';
  end if;

  select secret_hash into v_existing from public.ibossbad_admin_state where id = 1;
  if v_existing is null then
    -- Never let the first caller claim an empty store: the anon key and this
    -- RPC name are public, so "first write wins" would let anyone lock the
    -- operator out. The operator seeds the row from the SQL Editor.
    raise exception 'admin store not initialized';
  end if;
  if v_existing <> v_hash then
    raise exception 'invalid admin secret';
  end if;

  update public.ibossbad_admin_state
    set state = coalesce(p_state, '{}'::jsonb), updated_at = now()
    where id = 1 and secret_hash = v_hash;
  if not found then
    raise exception 'invalid admin secret';
  end if;

  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.ibossbad_admin_load(p_secret text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_hash text := public.ibossbad_hash_secret(p_secret);
  v_state jsonb;
  v_logs jsonb;
begin
  select state into v_state
  from public.ibossbad_admin_state
  where id = 1 and secret_hash = v_hash;

  if v_state is null then
    -- Either the store was never seeded or the secret is wrong. Both answer
    -- with the same empty payload so the RPC cannot be used to probe.
    return jsonb_build_object('state', '{}'::jsonb, 'logs', '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(l order by l.id desc), '[]'::jsonb) into v_logs
  from (
    select id, ip, user_label, user_mode, engine, target_url, domain, created_at
    from public.ibossbad_access_logs
    where secret_hash = v_hash
    order by id desc
    limit 1500
  ) l;

  return jsonb_build_object('state', v_state, 'logs', v_logs);
end;
$$;

create or replace function public.ibossbad_rotate_admin_secret(
  p_old_secret text,
  p_new_secret text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_old text := public.ibossbad_hash_secret(p_old_secret);
  v_new text := public.ibossbad_hash_secret(p_new_secret);
begin
  -- Mirrors the server-side policy (lib/admin-manager.js): the admin
  -- password is the only guard on this store, so it must not be guessable.
  if p_new_secret is null or length(p_new_secret) < 12 then
    raise exception 'new admin secret too short';
  end if;

  perform 1
    from public.ibossbad_admin_state
    where id = 1
    for update;

  update public.ibossbad_admin_state
    set secret_hash = v_new, updated_at = now()
    where id = 1 and secret_hash = v_old;
  if not found then
    raise exception 'invalid admin secret';
  end if;

  update public.ibossbad_access_logs
    set secret_hash = v_new
    where secret_hash = v_old;

  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- Access-log append (batch + legacy single-row) and clear
-- ---------------------------------------------------------------------------
create or replace function public.ibossbad_append_access_logs(
  p_secret  text,
  p_entries jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_hash text := public.ibossbad_hash_secret(p_secret);
  v_entries jsonb := coalesce(p_entries, '[]'::jsonb);
begin
  if not exists (
    select 1 from public.ibossbad_admin_state where id = 1 and secret_hash = v_hash
  ) then
    raise exception 'invalid admin secret';
  end if;

  if jsonb_typeof(v_entries) <> 'array' then
    raise exception 'p_entries must be a JSON array';
  end if;

  -- Values are truncated to the column caps rather than rejected, so one
  -- oversized field can never fail a whole batch of otherwise valid rows.
  insert into public.ibossbad_access_logs
    (secret_hash, ip, user_label, user_mode, engine, target_url, domain)
  select
    v_hash,
    left(e->>'ip', 64),
    left(e->>'user_label', 120),
    left(e->>'user_mode', 32),
    left(e->>'engine', 32),
    left(e->>'target_url', 2048),
    left(e->>'domain', 255)
  from jsonb_array_elements(v_entries) as e
  limit 500;

  -- Keep the log bounded per instance.
  delete from public.ibossbad_access_logs
  where secret_hash = v_hash
    and id < (
      select max(id) - 5000 from public.ibossbad_access_logs where secret_hash = v_hash
    );

  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.ibossbad_append_access_log(
  p_secret     text,
  p_ip         text,
  p_user_label text,
  p_user_mode  text,
  p_engine     text,
  p_target_url text,
  p_domain     text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  return public.ibossbad_append_access_logs(
    p_secret,
    jsonb_build_array(
      jsonb_build_object(
        'ip', p_ip,
        'user_label', p_user_label,
        'user_mode', p_user_mode,
        'engine', p_engine,
        'target_url', p_target_url,
        'domain', p_domain
      )
    )
  );
end;
$$;

create or replace function public.ibossbad_clear_access_logs(p_secret text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_hash text := public.ibossbad_hash_secret(p_secret);
begin
  if not exists (
    select 1 from public.ibossbad_admin_state where id = 1 and secret_hash = v_hash
  ) then
    raise exception 'invalid admin secret';
  end if;

  delete from public.ibossbad_access_logs where secret_hash = v_hash;
  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants: the server calls these with the anon key. The secret guard inside
-- each function is the access control; direct table access stays denied.
-- ---------------------------------------------------------------------------
revoke all on function public.ibossbad_admin_save(text, jsonb) from public;
revoke all on function public.ibossbad_admin_load(text) from public;
revoke all on function public.ibossbad_rotate_admin_secret(text, text) from public;
revoke all on function public.ibossbad_append_access_logs(text, jsonb) from public;
revoke all on function public.ibossbad_append_access_log(text, text, text, text, text, text, text) from public;
revoke all on function public.ibossbad_clear_access_logs(text) from public;

grant execute on function public.ibossbad_admin_save(text, jsonb) to anon, authenticated;
grant execute on function public.ibossbad_admin_load(text) to anon, authenticated;
grant execute on function public.ibossbad_rotate_admin_secret(text, text) to anon, authenticated;
grant execute on function public.ibossbad_append_access_logs(text, jsonb) to anon, authenticated;
grant execute on function public.ibossbad_append_access_log(text, text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.ibossbad_clear_access_logs(text) to anon, authenticated;
