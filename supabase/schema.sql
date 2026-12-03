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

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- Admin state (single row per instance, keyed by the admin-secret hash)
-- ---------------------------------------------------------------------------
create table if not exists public.ibossbad_admin_state (
  id          integer primary key default 1,
  secret_hash text not null,
  state       jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now(),
  constraint ibossbad_admin_state_singleton check (id = 1)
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
  created_at  timestamptz not null default now()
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
  updated_at timestamptz not null default now()
);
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
  if v_existing is not null and v_existing <> v_hash then
    raise exception 'invalid admin secret';
  end if;

  insert into public.ibossbad_admin_state (id, secret_hash, state, updated_at)
  values (1, v_hash, coalesce(p_state, '{}'::jsonb), now())
  on conflict (id) do update
    set state = excluded.state, updated_at = now();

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
  if p_new_secret is null or length(p_new_secret) < 4 then
    raise exception 'new admin secret too short';
  end if;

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
  v_count integer;
begin
  if not exists (
    select 1 from public.ibossbad_admin_state where id = 1 and secret_hash = v_hash
  ) then
    raise exception 'invalid admin secret';
  end if;

  insert into public.ibossbad_access_logs
    (secret_hash, ip, user_label, user_mode, engine, target_url, domain)
  select
    v_hash,
    e->>'ip',
    e->>'user_label',
    e->>'user_mode',
    e->>'engine',
    e->>'target_url',
    e->>'domain'
  from jsonb_array_elements(coalesce(p_entries, '[]'::jsonb)) as e;

  -- Keep the log bounded per instance.
  delete from public.ibossbad_access_logs
  where secret_hash = v_hash
    and id < (
      select max(id) - 5000 from public.ibossbad_access_logs where secret_hash = v_hash
    );

  get diagnostics v_count = row_count;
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
