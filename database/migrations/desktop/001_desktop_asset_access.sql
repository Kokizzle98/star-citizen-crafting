-- Desktop asset access v1 (contract ASSET_FREIGABE v1 between Vector Desktop
-- and the VECTOR web platform).
--
-- Purpose
--   Only users that the platform administrator (role SYSTEM_ADMIN) approved by
--   hand, and that are not blocked, may link a Vector Desktop device and fetch
--   short-lived download links for the 3D model packages. Blocking a user or
--   withdrawing the approval makes every call of every device of that user
--   fail immediately.
--
-- Security model
--   - Device tokens, link codes, link states and client addresses are stored
--     only as SHA-256 hex digests. The raw values never reach the database:
--     the Edge Functions hash them before calling the *_server functions.
--   - All tables have RLS enabled and no policy, and no application role has a
--     table privilege. Every read and write goes through the SECURITY DEFINER
--     functions below.
--   - Admin functions check public.is_current_user_admin() (SYSTEM_ADMIN) in
--     the database; the admin page is not the security boundary.
--   - *_server functions are executable by service_role only (Edge Functions).
--   - No file content passes through the database or Supabase Storage.
--
-- Not part of this migration
--   - auth.* is only read (user ids and registration time), never written.
--   - No existing table, function, policy or grant is changed.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- Preconditions
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.profiles') is null
     or to_regclass('public.user_app_roles') is null
     or to_regprocedure('public.is_current_user_admin()') is null then
    raise exception 'DESKTOP_MIGRATION_PRECONDITION_FAILED';
  end if;
  if to_regclass('public.desktop_access') is not null then
    raise exception 'DESKTOP_MIGRATION_ALREADY_APPLIED';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

-- Approval and block state per user. A missing row means "not approved".
create table public.desktop_access (
  user_id uuid primary key references auth.users(id) on delete cascade,
  approved boolean not null default false,
  blocked boolean not null default false,
  approved_at timestamptz,
  blocked_at timestamptz,
  changed_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

-- Linked Vector Desktop devices. token_hash = SHA-256 hex of the device token.
create table public.desktop_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  device_name text not null check (char_length(device_name) between 1 and 60),
  app_version text check (app_version is null or char_length(app_version) <= 40),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at timestamptz
);
create index desktop_devices_user_idx on public.desktop_devices (user_id) where revoked_at is null;

-- One-time link codes (120 s), bound to the state of the desktop request.
create table public.desktop_link_codes (
  code_hash text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
  state_hash text not null check (state_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_name text not null check (char_length(device_name) between 1 and 60),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index desktop_link_codes_user_idx on public.desktop_link_codes (user_id, created_at);

-- Access log (kept 90 days). outcome = 'ok' or the contract error code.
create table public.desktop_access_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid references auth.users(id) on delete cascade,
  device_id uuid references public.desktop_devices(id) on delete set null,
  action text not null check (action in (
    'desktop-link-create', 'desktop-link-redeem', 'desktop-status',
    'asset-manifest', 'asset-link', 'desktop-logout',
    'admin-set-access', 'admin-revoke-device'
  )),
  asset_id bigint,
  bytes bigint check (bytes is null or bytes >= 0),
  outcome text not null check (outcome ~ '^[a-z_]{1,40}$')
);
create index desktop_access_log_created_idx on public.desktop_access_log (created_at);
create index desktop_access_log_device_idx on public.desktop_access_log (device_id, action, created_at);
create index desktop_access_log_user_idx on public.desktop_access_log (user_id, action, created_at);

-- Rate events for unauthenticated redeem attempts (kept 1 day).
create table public.desktop_rate_events (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('redeem')),
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);
create index desktop_rate_events_key_idx on public.desktop_rate_events (kind, key_hash, created_at);

alter table public.desktop_access enable row level security;
alter table public.desktop_devices enable row level security;
alter table public.desktop_link_codes enable row level security;
alter table public.desktop_access_log enable row level security;
alter table public.desktop_rate_events enable row level security;

revoke all on table
  public.desktop_access, public.desktop_devices, public.desktop_link_codes,
  public.desktop_access_log, public.desktop_rate_events
  from public, anon, authenticated, service_role;
revoke all on sequence
  public.desktop_access_log_id_seq, public.desktop_rate_events_id_seq
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Internal helpers (not executable by any application role)
-- ---------------------------------------------------------------------------

create function public.desktop_display_name(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select p.nickname from public.profiles p where p.id = p_user_id), 'Pilot');
$$;

create function public.desktop_require_admin()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception using errcode = '42501', message = 'AUTH_REQUIRED';
  end if;
  if not public.is_current_user_admin() then
    raise exception using errcode = '42501', message = 'ADMIN_REQUIRED';
  end if;
  return auth.uid();
end;
$$;

create function public.desktop_err(p_code text, p_retry_after_s integer default null)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case when p_retry_after_s is null
    then jsonb_build_object('ok', false, 'fehler', p_code)
    else jsonb_build_object('ok', false, 'fehler', p_code, 'retry_after_s', greatest(p_retry_after_s, 1))
  end;
$$;

-- ---------------------------------------------------------------------------
-- Signed-in user (web page /desktop-login)
-- ---------------------------------------------------------------------------

create function public.desktop_my_access()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_row public.desktop_access;
begin
  if v_user is null then
    raise exception using errcode = '42501', message = 'AUTH_REQUIRED';
  end if;
  select * into v_row from public.desktop_access where user_id = v_user;
  return jsonb_build_object(
    'freigegeben', coalesce(v_row.approved, false),
    'gesperrt', coalesce(v_row.blocked, false),
    'anzeigename', public.desktop_display_name(v_user)
  );
end;
$$;

-- Stores a one-time link code for the signed-in, approved, not blocked user.
-- The Edge Function desktop-link-create generates the code and passes only
-- its hash and the hash of the desktop state.
create function public.desktop_link_create(p_state_hash text, p_code_hash text, p_device_name text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_row public.desktop_access;
  v_name text := btrim(coalesce(p_device_name, ''));
  v_recent integer;
begin
  if v_user is null then
    raise exception using errcode = '42501', message = 'AUTH_REQUIRED';
  end if;
  if p_state_hash !~ '^[0-9a-f]{64}$' or p_code_hash !~ '^[0-9a-f]{64}$'
     or char_length(v_name) not between 1 and 60 then
    raise exception using errcode = '22023', message = 'INVALID_INPUT';
  end if;

  select * into v_row from public.desktop_access where user_id = v_user;
  if coalesce(v_row.blocked, false) then
    insert into public.desktop_access_log(user_id, action, outcome) values (v_user, 'desktop-link-create', 'gesperrt');
    return public.desktop_err('gesperrt');
  end if;
  if not coalesce(v_row.approved, false) then
    insert into public.desktop_access_log(user_id, action, outcome) values (v_user, 'desktop-link-create', 'nicht_freigegeben');
    return public.desktop_err('nicht_freigegeben');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('desktop_link:' || v_user::text, 0));
  delete from public.desktop_link_codes where user_id = v_user and created_at < now() - interval '1 day';
  select count(*) into v_recent from public.desktop_link_codes
   where user_id = v_user and created_at > now() - interval '1 hour';
  if v_recent >= 10 then
    return public.desktop_err('limit', 3600);
  end if;

  insert into public.desktop_link_codes(code_hash, state_hash, user_id, device_name, expires_at)
  values (p_code_hash, p_state_hash, v_user, v_name, now() + interval '120 seconds');
  insert into public.desktop_access_log(user_id, action, outcome) values (v_user, 'desktop-link-create', 'ok');
  return jsonb_build_object('ok', true, 'gueltig_s', 120);
end;
$$;

-- ---------------------------------------------------------------------------
-- Edge Functions (service_role only)
-- ---------------------------------------------------------------------------

-- Redeems a link code and registers a device. Returns the device id; the Edge
-- Function generated the device token and passes only its hash.
create function public.desktop_link_redeem_server(
  p_code_hash text, p_state_hash text, p_token_hash text,
  p_device_name text, p_app_version text, p_client_hash text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_attempts integer;
  v_oldest timestamptz;
  v_code public.desktop_link_codes;
  v_access public.desktop_access;
  v_device uuid;
  v_name text;
  v_version text := nullif(left(btrim(coalesce(p_app_version, '')), 40), '');
begin
  if p_client_hash !~ '^[0-9a-f]{64}$' or p_code_hash !~ '^[0-9a-f]{64}$'
     or p_state_hash !~ '^[0-9a-f]{64}$' or p_token_hash !~ '^[0-9a-f]{64}$' then
    return public.desktop_err('code_abgelaufen');
  end if;

  -- Housekeeping: rate events 1 day, access log 90 days.
  delete from public.desktop_rate_events where created_at < now() - interval '1 day';
  delete from public.desktop_access_log where created_at < now() - interval '90 days';

  perform pg_advisory_xact_lock(hashtextextended('desktop_redeem:' || p_client_hash, 0));
  select count(*), min(created_at) into v_attempts, v_oldest from public.desktop_rate_events
   where kind = 'redeem' and key_hash = p_client_hash and created_at > now() - interval '1 hour';
  if v_attempts >= 10 then
    return public.desktop_err('limit', ceil(extract(epoch from (v_oldest + interval '1 hour' - now())))::integer);
  end if;
  insert into public.desktop_rate_events(kind, key_hash) values ('redeem', p_client_hash);

  select * into v_code from public.desktop_link_codes where code_hash = p_code_hash for update;
  if not found then
    return public.desktop_err('code_abgelaufen');
  end if;
  if v_code.used_at is not null or v_code.expires_at <= now() or v_code.state_hash <> p_state_hash then
    -- A code is burnt on the first redeem attempt, also on a state mismatch.
    update public.desktop_link_codes set used_at = coalesce(used_at, now()) where code_hash = p_code_hash;
    insert into public.desktop_access_log(user_id, action, outcome)
    values (v_code.user_id, 'desktop-link-redeem', 'code_abgelaufen');
    return public.desktop_err('code_abgelaufen');
  end if;
  update public.desktop_link_codes set used_at = now() where code_hash = p_code_hash;

  select * into v_access from public.desktop_access where user_id = v_code.user_id;
  if coalesce(v_access.blocked, false) then
    insert into public.desktop_access_log(user_id, action, outcome) values (v_code.user_id, 'desktop-link-redeem', 'gesperrt');
    return public.desktop_err('gesperrt');
  end if;
  if not coalesce(v_access.approved, false) then
    insert into public.desktop_access_log(user_id, action, outcome) values (v_code.user_id, 'desktop-link-redeem', 'nicht_freigegeben');
    return public.desktop_err('nicht_freigegeben');
  end if;

  -- At most 3 active devices: the least recently used one is revoked.
  perform pg_advisory_xact_lock(hashtextextended('desktop_user:' || v_code.user_id::text, 0));
  update public.desktop_devices set revoked_at = now()
   where id in (
     select d.id from public.desktop_devices d
      where d.user_id = v_code.user_id and d.revoked_at is null
      order by coalesce(d.last_seen_at, d.created_at) desc
      offset 2
   );

  v_name := v_code.device_name;
  insert into public.desktop_devices(user_id, token_hash, device_name, app_version, last_seen_at)
  values (v_code.user_id, p_token_hash, v_name, v_version, now())
  returning id into v_device;

  insert into public.desktop_access_log(user_id, device_id, action, outcome)
  values (v_code.user_id, v_device, 'desktop-link-redeem', 'ok');

  return jsonb_build_object(
    'ok', true,
    'geraet_id', v_device,
    'anzeigename', public.desktop_display_name(v_code.user_id)
  );
end;
$$;

-- Checks a device token for one call, enforces the asset-link limits and
-- writes the access log. p_bytes is the size reported by GitHub for the asset.
create function public.desktop_device_check_server(
  p_token_hash text, p_action text, p_asset_id bigint default null, p_bytes bigint default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_links_per_device_day constant integer := 300;
  c_bytes_per_user_day constant bigint := 10737418240; -- 10 GiB, about two complete downloads
  v_device public.desktop_devices;
  v_access public.desktop_access;
  v_links integer;
  v_first timestamptz;
  v_bytes bigint;
  v_log_action text := case when p_action = 'asset-link-pre' then 'asset-link' else p_action end;
begin
  -- 'asset-link-pre' is the check before the GitHub metadata call of asset-link: it only
  -- validates the device and is logged only when it fails (as asset-link).
  if p_action not in ('desktop-status', 'asset-manifest', 'asset-link', 'asset-link-pre') then
    raise exception using errcode = '22023', message = 'INVALID_ACTION';
  end if;
  if p_token_hash !~ '^[0-9a-f]{64}$' then
    return public.desktop_err('token_ungueltig');
  end if;

  select * into v_device from public.desktop_devices where token_hash = p_token_hash;
  if not found or v_device.revoked_at is not null then
    return public.desktop_err('token_ungueltig');
  end if;

  select * into v_access from public.desktop_access where user_id = v_device.user_id;
  if coalesce(v_access.blocked, false) then
    insert into public.desktop_access_log(user_id, device_id, action, asset_id, outcome)
    values (v_device.user_id, v_device.id, v_log_action, p_asset_id, 'gesperrt');
    return public.desktop_err('gesperrt');
  end if;
  if not coalesce(v_access.approved, false) then
    insert into public.desktop_access_log(user_id, device_id, action, asset_id, outcome)
    values (v_device.user_id, v_device.id, v_log_action, p_asset_id, 'nicht_freigegeben');
    return public.desktop_err('nicht_freigegeben');
  end if;

  if p_action = 'asset-link' then
    if p_asset_id is null or p_asset_id <= 0 or p_bytes is null or p_bytes < 0 then
      raise exception using errcode = '22023', message = 'INVALID_INPUT';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('desktop_user:' || v_device.user_id::text, 0));

    select count(*), min(created_at) into v_links, v_first from public.desktop_access_log
     where device_id = v_device.id and action = 'asset-link' and outcome = 'ok'
       and created_at > now() - interval '1 day';
    if v_links >= c_links_per_device_day then
      insert into public.desktop_access_log(user_id, device_id, action, asset_id, bytes, outcome)
      values (v_device.user_id, v_device.id, p_action, p_asset_id, p_bytes, 'limit');
      return public.desktop_err('limit', ceil(extract(epoch from (v_first + interval '1 day' - now())))::integer);
    end if;

    select coalesce(sum(bytes), 0), min(created_at) into v_bytes, v_first from public.desktop_access_log
     where user_id = v_device.user_id and action = 'asset-link' and outcome = 'ok'
       and created_at > now() - interval '1 day';
    if v_bytes + p_bytes > c_bytes_per_user_day then
      insert into public.desktop_access_log(user_id, device_id, action, asset_id, bytes, outcome)
      values (v_device.user_id, v_device.id, p_action, p_asset_id, p_bytes, 'limit');
      return public.desktop_err('limit', coalesce(ceil(extract(epoch from (v_first + interval '1 day' - now())))::integer, 86400));
    end if;
  end if;

  if p_action <> 'asset-link-pre' then
    update public.desktop_devices set last_seen_at = now() where id = v_device.id;
    insert into public.desktop_access_log(user_id, device_id, action, asset_id, bytes, outcome)
    values (v_device.user_id, v_device.id, p_action, p_asset_id, p_bytes, 'ok');
  end if;

  return jsonb_build_object(
    'ok', true,
    'freigegeben', true,
    'gesperrt', false,
    'geraet_id', v_device.id,
    'anzeigename', public.desktop_display_name(v_device.user_id)
  );
end;
$$;

-- Revokes the calling device (desktop-logout).
create function public.desktop_logout_server(p_token_hash text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_device public.desktop_devices;
begin
  if p_token_hash !~ '^[0-9a-f]{64}$' then
    return public.desktop_err('token_ungueltig');
  end if;
  update public.desktop_devices set revoked_at = now()
   where token_hash = p_token_hash and revoked_at is null
  returning * into v_device;
  if not found then
    return public.desktop_err('token_ungueltig');
  end if;
  insert into public.desktop_access_log(user_id, device_id, action, outcome)
  values (v_device.user_id, v_device.id, 'desktop-logout', 'ok');
  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- Administration (SYSTEM_ADMIN only, checked in the database)
-- ---------------------------------------------------------------------------

create function public.desktop_admin_list_users()
returns table (
  user_id uuid, anzeigename text, registriert_am timestamptz,
  freigegeben boolean, gesperrt boolean, freigegeben_am timestamptz, gesperrt_am timestamptz,
  aktive_geraete integer, letzter_zugriff timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.desktop_require_admin();
  return query
    select u.id,
           public.desktop_display_name(u.id),
           u.created_at,
           coalesce(a.approved, false),
           coalesce(a.blocked, false),
           a.approved_at,
           a.blocked_at,
           (select count(*)::integer from public.desktop_devices d where d.user_id = u.id and d.revoked_at is null),
           (select max(l.created_at) from public.desktop_access_log l where l.user_id = u.id and l.outcome = 'ok'
              and l.action in ('desktop-status', 'asset-manifest', 'asset-link'))
      from auth.users u
      left join public.desktop_access a on a.user_id = u.id
     order by coalesce(a.approved, false) desc, u.created_at;
end;
$$;

create function public.desktop_admin_set_access(p_user_id uuid, p_approved boolean, p_blocked boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin uuid := public.desktop_require_admin();
  v_row public.desktop_access;
begin
  if p_user_id is null or p_approved is null or p_blocked is null then
    raise exception using errcode = '22023', message = 'INVALID_INPUT';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception using errcode = '22023', message = 'USER_NOT_FOUND';
  end if;

  insert into public.desktop_access as a (user_id, approved, blocked, approved_at, blocked_at, changed_by, updated_at)
  values (p_user_id, p_approved, p_blocked,
          case when p_approved then now() end,
          case when p_blocked then now() end,
          v_admin, now())
  on conflict (user_id) do update set
    approved = excluded.approved,
    blocked = excluded.blocked,
    approved_at = case when excluded.approved and not a.approved then now()
                       when excluded.approved then a.approved_at end,
    blocked_at = case when excluded.blocked and not a.blocked then now()
                      when excluded.blocked then a.blocked_at end,
    changed_by = v_admin,
    updated_at = now()
  returning * into v_row;

  -- Open link codes of a user that lost access are burnt.
  if p_blocked or not p_approved then
    update public.desktop_link_codes set used_at = now() where user_id = p_user_id and used_at is null;
  end if;

  insert into public.desktop_access_log(user_id, action, outcome)
  values (p_user_id, 'admin-set-access',
          case when p_blocked then 'gesperrt' when p_approved then 'freigegeben' else 'nicht_freigegeben' end);

  return jsonb_build_object('freigegeben', v_row.approved, 'gesperrt', v_row.blocked,
                            'freigegeben_am', v_row.approved_at, 'gesperrt_am', v_row.blocked_at);
end;
$$;

create function public.desktop_admin_list_devices()
returns table (
  geraet_id uuid, user_id uuid, anzeigename text, geraet text, app_version text,
  erstellt timestamptz, zuletzt timestamptz, widerrufen timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.desktop_require_admin();
  return query
    select d.id, d.user_id, public.desktop_display_name(d.user_id), d.device_name, d.app_version,
           d.created_at, d.last_seen_at, d.revoked_at
      from public.desktop_devices d
     order by d.revoked_at is not null, coalesce(d.last_seen_at, d.created_at) desc
     limit 200;
end;
$$;

create function public.desktop_admin_revoke_device(p_device_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_device public.desktop_devices;
begin
  perform public.desktop_require_admin();
  update public.desktop_devices set revoked_at = coalesce(revoked_at, now())
   where id = p_device_id
  returning * into v_device;
  if not found then
    raise exception using errcode = '22023', message = 'DEVICE_NOT_FOUND';
  end if;
  insert into public.desktop_access_log(user_id, device_id, action, outcome)
  values (v_device.user_id, v_device.id, 'admin-revoke-device', 'ok');
  return jsonb_build_object('ok', true);
end;
$$;

create function public.desktop_admin_access_log(p_limit integer default 200)
returns table (
  zeit timestamptz, user_id uuid, anzeigename text, geraet text, aktion text,
  asset_id bigint, bytes bigint, ergebnis text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.desktop_require_admin();
  return query
    select l.created_at, l.user_id,
           case when l.user_id is null then null else public.desktop_display_name(l.user_id) end,
           d.device_name, l.action, l.asset_id, l.bytes, l.outcome
      from public.desktop_access_log l
      left join public.desktop_devices d on d.id = l.device_id
     where l.created_at > now() - interval '90 days'
     order by l.created_at desc, l.id desc
     limit least(greatest(coalesce(p_limit, 200), 1), 1000);
end;
$$;

-- ---------------------------------------------------------------------------
-- Function privileges: explicit for every application role
-- ---------------------------------------------------------------------------
revoke all on function
  public.desktop_display_name(uuid),
  public.desktop_require_admin(),
  public.desktop_err(text, integer),
  public.desktop_my_access(),
  public.desktop_link_create(text, text, text),
  public.desktop_link_redeem_server(text, text, text, text, text, text),
  public.desktop_device_check_server(text, text, bigint, bigint),
  public.desktop_logout_server(text),
  public.desktop_admin_list_users(),
  public.desktop_admin_set_access(uuid, boolean, boolean),
  public.desktop_admin_list_devices(),
  public.desktop_admin_revoke_device(uuid),
  public.desktop_admin_access_log(integer)
  from public, anon, authenticated, service_role;

grant execute on function
  public.desktop_my_access(),
  public.desktop_link_create(text, text, text),
  public.desktop_admin_list_users(),
  public.desktop_admin_set_access(uuid, boolean, boolean),
  public.desktop_admin_list_devices(),
  public.desktop_admin_revoke_device(uuid),
  public.desktop_admin_access_log(integer)
  to authenticated;

grant execute on function
  public.desktop_link_redeem_server(text, text, text, text, text, text),
  public.desktop_device_check_server(text, text, bigint, bigint),
  public.desktop_logout_server(text)
  to service_role;

commit;
