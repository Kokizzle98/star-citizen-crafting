-- Blueprint sync v1 (phase 1) — ownership and crew visibility per player.
--
-- Repository migration only. It is not applied to any database by this file's
-- presence; every hosted database needs the approval of
-- docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md.
-- Contract, requests and responses: database/migrations/blueprints/BLUEPRINT_SYNC_V1.md.
--
-- Scope
--   - new player-bound blueprint state, starting empty. Rows of
--     public.user_blueprint_ownership are neither migrated, changed nor deleted;
--     from this migration on no client can read or write that table;
--   - crew visibility per player (public.player_group_memberships);
--   - adding and revoking own players (public.game_accounts), never verified;
--   - a session check for every function of this contract: signing out,
--     withdrawing the desktop consent and a ban take effect at the next call;
--   - the RPCs get / prepare / commit for the desktop client and set /
--     membership / crew view for the web client;
--   - the three existing functions mark_blueprint_owned,
--     unmark_blueprint_owned and get_active_crew_blueprint_status keep their
--     signature and grants but always refuse. A web version from before this
--     migration reads the old table directly, so letting it write the new state
--     would confirm changes it can never show. It gets errors on both ways.
--
-- Cutover, repeated and failed runs, and the way back: README.md in this folder.
--
-- Data is changed only through the RPCs below: application roles get no
-- privilege on any new table.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- Preconditions. Identity and crew tables exist in the hosted databases but
-- not as repository migrations, so the columns used here are verified.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_missing text[];
BEGIN
  IF to_regclass('public.player_blueprint_states') IS NOT NULL THEN
    RAISE EXCEPTION 'BLUEPRINT_SYNC_ALREADY_APPLIED';
  END IF;
  IF current_setting('server_version_num')::integer < 150000 THEN
    RAISE EXCEPTION 'BLUEPRINT_SYNC_PRECONDITION_FAILED: PostgreSQL 15 or newer is required';
  END IF;
  SELECT array_agg(r.s || '.' || r.t || '.' || r.c ORDER BY r.s, r.t, r.c) INTO v_missing
  FROM (VALUES
    ('public', 'game_accounts', 'id', 'uuid'),
    ('public', 'game_accounts', 'user_id', 'uuid'),
    ('public', 'game_accounts', 'game_code', 'text'),
    ('public', 'game_accounts', 'handle', 'text'),
    ('public', 'game_accounts', 'verification_status', 'text'),
    ('public', 'game_accounts', 'revoked_at', 'timestamp with time zone'),
    ('public', 'game_accounts', 'created_at', 'timestamp with time zone'),
    ('public', 'game_accounts', 'updated_at', 'timestamp with time zone'),
    ('public', 'game_accounts', 'normalized_handle', 'text'),
    ('public', 'game_accounts', 'verification_method', 'text'),
    ('public', 'game_accounts', 'is_primary', 'boolean'),
    ('public', 'profiles', 'primary_game_account_id', 'uuid'),
    ('auth', 'users', 'banned_until', 'timestamp with time zone'),
    ('auth', 'sessions', 'id', 'uuid'),
    ('auth', 'sessions', 'user_id', 'uuid'),
    ('auth', 'sessions', 'created_at', 'timestamp with time zone'),
    ('auth', 'sessions', 'updated_at', 'timestamp with time zone'),
    ('auth', 'sessions', 'refreshed_at', 'timestamp without time zone'),
    ('auth', 'sessions', 'not_after', 'timestamp with time zone'),
    ('auth', 'sessions', 'oauth_client_id', 'uuid'),
    ('public', 'group_members', 'group_id', 'uuid'),
    ('public', 'group_members', 'user_id', 'uuid'),
    ('public', 'groups', 'archived_at', 'timestamp with time zone'),
    ('public', 'profiles', 'nickname', 'text'),
    ('public', 'user_settings', 'active_group_id', 'uuid'),
    ('public', 'blueprints', 'source_guid', 'text'),
    ('public', 'scmdb_blueprint_datasets', 'status', 'text'),
    ('public', 'user_blueprint_ownership', 'user_id', 'uuid')
  ) AS r(s, t, c, d)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns i
    WHERE i.table_schema = r.s AND i.table_name = r.t AND i.column_name = r.c AND i.data_type = r.d
  );
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'BLUEPRINT_SYNC_PRECONDITION_FAILED: %', v_missing;
  END IF;
  IF to_regprocedure('auth.uid()') IS NULL
    OR to_regprocedure('public.mark_blueprint_owned(uuid)') IS NULL
    OR to_regprocedure('public.unmark_blueprint_owned(uuid)') IS NULL
    OR to_regprocedure('public.get_active_crew_blueprint_status()') IS NULL
    OR to_regnamespace('private') IS NULL THEN
    RAISE EXCEPTION 'BLUEPRINT_SYNC_PRECONDITION_FAILED: functions or schema private';
  END IF;
  -- The functions run as the role that applies this migration.
  IF NOT has_table_privilege(current_user, 'auth.sessions', 'SELECT')
    OR NOT has_table_privilege(current_user, 'auth.sessions', 'DELETE')
    OR NOT has_table_privilege(current_user, 'auth.users', 'SELECT') THEN
    RAISE EXCEPTION 'BLUEPRINT_SYNC_PRECONDITION_FAILED: SELECT on auth.users, SELECT and DELETE on auth.sessions';
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

-- Lets the foreign keys below prove that a player belongs to the stored user.
ALTER TABLE public.game_accounts
  ADD CONSTRAINT game_accounts_id_user_id_key UNIQUE (id, user_id);
-- A name is active at most once inside one account. Existing duplicates stop
-- this migration; they are never merged or renamed here.
CREATE UNIQUE INDEX game_accounts_active_handle_key
  ON public.game_accounts (user_id, game_code, lower(btrim(handle))) WHERE revoked_at IS NULL;

-- One row per VECTOR account, created on first use. Its row lock serializes
-- every write of that account; `revision` changes with every accepted change.
CREATE TABLE public.blueprint_accounts (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  sync_enabled boolean NOT NULL DEFAULT true
);

-- Current state per player. No row means "not known", never "not owned".
-- game_account_id NULL is "not assigned to a player": personal only, never
-- visible to a crew and never a target of the automatic path.
CREATE TABLE public.player_blueprint_states (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  game_account_id uuid,
  blueprint_id uuid NOT NULL REFERENCES public.blueprints(id) ON DELETE RESTRICT,
  state text NOT NULL CHECK (state IN ('OWNED', 'REMOVED_BY_USER')),
  recording_provenance text NOT NULL,
  technical_source text NOT NULL,
  state_changed_at timestamptz NOT NULL,
  CONSTRAINT player_blueprint_states_key
    UNIQUE NULLS NOT DISTINCT (user_id, game_account_id, blueprint_id),
  CONSTRAINT player_blueprint_states_player_fkey FOREIGN KEY (game_account_id, user_id)
    REFERENCES public.game_accounts(id, user_id) ON DELETE CASCADE,
  CONSTRAINT player_blueprint_states_source_check CHECK (
    (recording_provenance = 'MANUAL' AND technical_source = 'WEB_UI') OR
    (recording_provenance = 'WATCHER' AND technical_source = 'GAME_LOG_LIVE')
  )
);
CREATE INDEX player_blueprint_states_player_idx
  ON public.player_blueprint_states (game_account_id, blueprint_id) WHERE state = 'OWNED';
CREATE INDEX player_blueprint_states_blueprint_idx ON public.player_blueprint_states (blueprint_id);

-- Permanent minimal history. Player and blueprint are plain values without a
-- foreign key; the row disappears only with the account.
CREATE TABLE public.blueprint_events (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('ADDED', 'READDED', 'REMOVED', 'MOVED')),
  -- MOVED: the player that received an entry without a player.
  game_account_id uuid,
  blueprint_id uuid NOT NULL,
  from_state text CHECK (from_state IN ('OWNED', 'REMOVED_BY_USER')),
  to_state text NOT NULL CHECK (to_state IN ('OWNED', 'REMOVED_BY_USER')),
  revision_after bigint NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, seq)
);

-- Read pins: only the SHA-256 of a pin is stored.
CREATE TABLE public.blueprint_read_pins (
  pin_hash bytea PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  account_revision bigint NOT NULL,
  dataset_id uuid NOT NULL,
  dataset_version text NOT NULL,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
CREATE INDEX blueprint_read_pins_user_idx ON public.blueprint_read_pins (user_id, issued_at);

-- Stored answers for repeated requests.
CREATE TABLE public.blueprint_operations (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  operation_id uuid NOT NULL,
  payload_hash bytea NOT NULL,
  pin_hash bytea,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, operation_id)
);

-- A row means: this player is an active member of the crew. It needs the
-- membership of the user; when that ends, the row disappears with it.
CREATE TABLE public.player_group_memberships (
  group_id uuid NOT NULL,
  game_account_id uuid NOT NULL,
  user_id uuid NOT NULL,
  joined_at timestamptz NOT NULL,
  PRIMARY KEY (group_id, game_account_id),
  CONSTRAINT player_group_memberships_member_fkey FOREIGN KEY (group_id, user_id)
    REFERENCES public.group_members(group_id, user_id) ON DELETE CASCADE,
  CONSTRAINT player_group_memberships_player_fkey FOREIGN KEY (game_account_id, user_id)
    REFERENCES public.game_accounts(id, user_id) ON DELETE CASCADE
);
CREATE INDEX player_group_memberships_player_idx ON public.player_group_memberships (game_account_id, user_id);
CREATE INDEX player_group_memberships_member_idx ON public.player_group_memberships (group_id, user_id);

-- The registered desktop OAuth client of this environment. No row: no OAuth
-- client is accepted, only ordinary web sessions. Written by an operator.
CREATE TABLE private.blueprint_desktop_client (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  client_id uuid NOT NULL
);
ALTER TABLE private.blueprint_desktop_client ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.blueprint_desktop_client FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.blueprint_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_blueprint_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blueprint_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blueprint_read_pins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blueprint_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_group_memberships ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.blueprint_accounts, public.player_blueprint_states, public.blueprint_events,
  public.blueprint_read_pins, public.blueprint_operations, public.player_group_memberships
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Internal helpers (schema private, no EXECUTE for application roles)
-- ---------------------------------------------------------------------------

-- Every contract error: message = code, hint = action, details = JSON text.
CREATE FUNCTION private.blueprint_fail(p_code text, p_hint text, p_details jsonb DEFAULT '{}')
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = CASE WHEN p_code = 'AUTH_REQUIRED' THEN '42501' ELSE 'P0001' END,
    MESSAGE = p_code, HINT = p_hint, DETAIL = p_details::text;
END;
$$;

-- An access token stays valid until it expires even after sign-out, so the
-- session row itself is checked: it must exist, be at most 90 days old, have
-- been renewed within 30 days and belong to an account that is not banned.
-- p_web_only: functions the desktop client has no use for refuse its session.
CREATE FUNCTION private.blueprint_session_valid(p_user uuid, p_session uuid, p_web_only boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.sessions s JOIN auth.users u ON u.id = s.user_id
    CROSS JOIN (SELECT pg_catalog.clock_timestamp() AS at) n
    WHERE s.id = p_session AND s.user_id = p_user
      AND (s.not_after IS NULL OR s.not_after > n.at)
      AND s.created_at > n.at - interval '90 days'
      AND coalesce(s.refreshed_at AT TIME ZONE 'UTC', s.updated_at, s.created_at) > n.at - interval '30 days'
      AND (u.banned_until IS NULL OR u.banned_until <= n.at)
      AND (s.oauth_client_id IS NULL OR (NOT p_web_only AND s.oauth_client_id =
        (SELECT c.client_id FROM private.blueprint_desktop_client c))))
$$;

-- Single place that derives the caller; the user never comes from a parameter.
CREATE FUNCTION private.blueprint_actor(p_web_only boolean) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_session text := nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id';
BEGIN
  IF v_actor IS NULL OR v_session IS NULL
    OR v_session !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR NOT private.blueprint_session_valid(v_actor, v_session::uuid, p_web_only) THEN
    PERFORM private.blueprint_fail('AUTH_REQUIRED', 'RELOGIN');
  END IF;
  RETURN v_actor;
END;
$$;

-- Caller of the automatic takeover: only a session of the registered desktop
-- client. A web session may read the state, but never prepare or commit, so
-- the origin WATCHER cannot be claimed from there.
CREATE FUNCTION private.blueprint_desktop_actor() RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(false);
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM auth.sessions s JOIN private.blueprint_desktop_client c ON c.client_id = s.oauth_client_id
    WHERE s.id = (pg_catalog.current_setting('request.jwt.claims', true)::jsonb ->> 'session_id')::uuid
      AND s.user_id = v_actor) THEN
    PERFORM private.blueprint_fail('AUTH_REQUIRED', 'RELOGIN');
  END IF;
  RETURN v_actor;
END;
$$;

CREATE FUNCTION private.blueprint_utc(p timestamptz) RETURNS text
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT pg_catalog.to_char(p AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;

-- Parameters arrive as jsonb so that the JSON type can be checked here instead
-- of failing in a cast before the function starts.
CREATE FUNCTION private.blueprint_uuid(p jsonb) RETURNS uuid
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
BEGIN
  IF pg_catalog.jsonb_typeof(p) IS DISTINCT FROM 'string'
    OR (p #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;
  RETURN (p #>> '{}')::uuid;
END;
$$;

CREATE FUNCTION private.blueprint_integer(p jsonb) RETURNS bigint
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v numeric;
BEGIN
  IF pg_catalog.jsonb_typeof(p) IS DISTINCT FROM 'number' THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;
  v := (p #>> '{}')::numeric;
  IF v <> pg_catalog.trunc(v) OR v NOT BETWEEN -9223372036854775808 AND 9223372036854775807 THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;
  RETURN v::bigint;
END;
$$;

CREATE FUNCTION private.blueprint_require_v1(p_version bigint) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
BEGIN
  IF p_version <> 1 THEN PERFORM private.blueprint_fail('CLIENT_UPGRADE_REQUIRED', 'UPGRADE'); END IF;
END;
$$;

-- Time inside a client-generated UUIDv7; another version or variant fails.
CREATE FUNCTION private.blueprint_operation_time(p uuid) RETURNS timestamptz
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_hex text := pg_catalog.replace(p::text, '-', '');
BEGIN
  IF pg_catalog.substr(v_hex, 13, 1) <> '7' OR pg_catalog.substr(v_hex, 17, 1) NOT IN ('8', '9', 'a', 'b') THEN
    PERFORM private.blueprint_fail('OPERATION_ID_INVALID', 'UPGRADE');
  END IF;
  RETURN pg_catalog.to_timestamp(('x' || pg_catalog.substr(v_hex, 1, 12))::bit(48)::bigint / 1000.0);
END;
$$;

CREATE FUNCTION private.blueprint_sha256(p text) RETURNS bytea
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT pg_catalog.sha256(pg_catalog.convert_to(p, 'UTF8'))
$$;

-- Web changes carry no pin; their operation id must be from the last 24 hours.
CREATE FUNCTION private.blueprint_require_fresh(p_operation uuid) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF private.blueprint_operation_time(p_operation)
    NOT BETWEEN v_now - interval '24 hours' AND v_now + interval '15 minutes' THEN
    PERFORM private.blueprint_fail('OPERATION_ID_STALE', 'RELOAD');
  END IF;
END;
$$;

-- Every writer calls this first. The next statement of the caller therefore
-- sees everything a competing request of the same account has committed.
CREATE FUNCTION private.blueprint_lock_account(p_user uuid) RETURNS public.blueprint_accounts
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_account public.blueprint_accounts;
BEGIN
  INSERT INTO public.blueprint_accounts (user_id) VALUES (p_user) ON CONFLICT DO NOTHING;
  SELECT * INTO STRICT v_account FROM public.blueprint_accounts a WHERE a.user_id = p_user FOR UPDATE;
  RETURN v_account;
END;
$$;

-- Stored answer of a known operation, NULL for a new one.
CREATE FUNCTION private.blueprint_replay(p_user uuid, p_operation uuid, p_payload_hash bytea, p_pin_hash bytea)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_operation public.blueprint_operations;
BEGIN
  SELECT * INTO v_operation FROM public.blueprint_operations o
  WHERE o.user_id = p_user AND o.operation_id = p_operation;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_operation.payload_hash <> p_payload_hash OR v_operation.pin_hash IS DISTINCT FROM p_pin_hash THEN
    PERFORM private.blueprint_fail('IDEMPOTENCY_CONFLICT', 'RELOAD');
  END IF;
  RETURN v_operation.result;
END;
$$;

-- An own, active player. The share lock makes a concurrent revocation wait.
CREATE FUNCTION private.blueprint_own_player(p_user uuid, p_player uuid) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_revoked_at timestamptz;
BEGIN
  SELECT ga.revoked_at INTO v_revoked_at FROM public.game_accounts ga
  WHERE ga.id = p_player AND ga.user_id = p_user AND ga.game_code = 'STAR_CITIZEN'
  FOR SHARE;
  IF NOT FOUND THEN PERFORM private.blueprint_fail('LINK_NOT_ALLOWED', 'RELOAD'); END IF;
  IF v_revoked_at IS NOT NULL THEN PERFORM private.blueprint_fail('LINK_REVOKED', 'RELOAD'); END IF;
END;
$$;

CREATE FUNCTION private.blueprint_active_players(p_user uuid) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(array_agg(ga.id), ARRAY[]::uuid[]) FROM public.game_accounts ga
  WHERE ga.user_id = p_user AND ga.game_code = 'STAR_CITIZEN' AND ga.revoked_at IS NULL
$$;

-- Writes one change of state with its history and revision. The caller holds
-- the account lock and has checked the player. Returns the effect, or
-- NO_CHANGE / READD_CONFIRMATION_REQUIRED when nothing was written.
CREATE FUNCTION private.blueprint_write_state(
  p_user uuid, p_player uuid, p_blueprint uuid, p_state text, p_readd boolean,
  p_recording text, p_source text
) RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_from text;
  v_effect text;
  v_revision bigint;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT s.state INTO v_from FROM public.player_blueprint_states s
  WHERE s.user_id = p_user AND s.game_account_id IS NOT DISTINCT FROM p_player AND s.blueprint_id = p_blueprint;

  IF v_from IS NOT DISTINCT FROM p_state OR (v_from IS NULL AND p_state = 'REMOVED_BY_USER') THEN
    RETURN 'NO_CHANGE';
  END IF;
  IF v_from = 'REMOVED_BY_USER' AND NOT p_readd THEN
    RETURN 'READD_CONFIRMATION_REQUIRED';
  END IF;
  v_effect := CASE WHEN p_state = 'REMOVED_BY_USER' THEN 'REMOVED' WHEN v_from IS NULL THEN 'ADDED' ELSE 'READDED' END;

  INSERT INTO public.player_blueprint_states AS s
    (user_id, game_account_id, blueprint_id, state, recording_provenance, technical_source, state_changed_at)
  VALUES (p_user, p_player, p_blueprint, p_state, p_recording, p_source, v_now)
  ON CONFLICT ON CONSTRAINT player_blueprint_states_key DO UPDATE
    SET state = EXCLUDED.state, recording_provenance = EXCLUDED.recording_provenance,
      technical_source = EXCLUDED.technical_source, state_changed_at = EXCLUDED.state_changed_at;

  UPDATE public.blueprint_accounts a SET revision = a.revision + 1
  WHERE a.user_id = p_user RETURNING a.revision INTO STRICT v_revision;

  INSERT INTO public.blueprint_events
    (user_id, seq, event_type, game_account_id, blueprint_id, from_state, to_state, revision_after, created_at)
  SELECT p_user, coalesce(max(e.seq), 0) + 1, v_effect, p_player, p_blueprint, v_from, p_state, v_revision, v_now
  FROM public.blueprint_events e WHERE e.user_id = p_user;
  RETURN v_effect;
END;
$$;

-- Success answer shared by commit and set; stored for repetition.
CREATE FUNCTION private.blueprint_finish(
  p_user uuid, p_operation uuid, p_payload_hash bytea, p_pin_hash bytea,
  p_ref jsonb, p_blueprint uuid, p_effect text
) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_kind text := CASE
    WHEN p_effect IN ('ADDED', 'READDED', 'REMOVED') THEN 'ACCEPTED'
    WHEN p_effect = 'NO_CHANGE' THEN 'NO_CHANGE'
    ELSE 'REJECTED' END;
  v_result jsonb;
BEGIN
  SELECT pg_catalog.jsonb_build_object(
    'status', 'COMMITTED',
    'operation_id', p_operation,
    'new_revision', a.revision,
    'results', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('ref', p_ref, 'blueprint_id', p_blueprint, 'result', v_kind)
      || CASE v_kind
        WHEN 'ACCEPTED' THEN pg_catalog.jsonb_build_object('effect', p_effect)
        WHEN 'REJECTED' THEN pg_catalog.jsonb_build_object('reason', p_effect)
        ELSE '{}'::jsonb END),
    'counts', pg_catalog.jsonb_build_object(
      'accepted', (v_kind = 'ACCEPTED')::integer,
      'no_change', (v_kind = 'NO_CHANGE')::integer,
      'rejected', (v_kind = 'REJECTED')::integer))
  INTO STRICT v_result FROM public.blueprint_accounts a WHERE a.user_id = p_user;

  INSERT INTO public.blueprint_operations (user_id, operation_id, payload_hash, pin_hash, result, created_at)
  VALUES (p_user, p_operation, p_payload_hash, p_pin_hash, v_result, pg_catalog.clock_timestamp());
  RETURN v_result;
END;
$$;

-- Own state of one account, built in one statement and therefore from one
-- snapshot.
CREATE FUNCTION private.blueprint_state_payload(p_user uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT pg_catalog.jsonb_build_object(
    'contract_version', 1,
    'server_time', private.blueprint_utc(pg_catalog.clock_timestamp()),
    'account_revision', coalesce((SELECT a.revision FROM public.blueprint_accounts a WHERE a.user_id = p_user), 0),
    'catalog', (
      SELECT pg_catalog.jsonb_build_object('channel', d.channel, 'dataset', d.version)
      FROM public.scmdb_blueprint_datasets d
      WHERE d.source = 'SCMDB' AND d.channel = 'LIVE' AND d.status = 'ACTIVE'),
    'target_rules', pg_catalog.jsonb_build_object('unassigned_allowed_as_new_target',
      pg_catalog.cardinality(private.blueprint_active_players(p_user)) <> 1),
    'sync_areas', pg_catalog.jsonb_build_object('BLUEPRINTS',
      coalesce((SELECT a.sync_enabled FROM public.blueprint_accounts a WHERE a.user_id = p_user), true)),
    'players', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'game_account_id', ga.id,
          'handle', ga.handle,
          'verification_status', CASE WHEN ga.verification_status = 'VERIFIED' THEN 'VERIFIED' ELSE 'UNVERIFIED' END,
          'link_status', CASE WHEN ga.revoked_at IS NULL THEN 'ACTIVE' ELSE 'REVOKED' END)
        ORDER BY ga.created_at, ga.id)
      FROM public.game_accounts ga
      WHERE ga.user_id = p_user AND ga.game_code = 'STAR_CITIZEN'), '[]'::jsonb),
    'entries', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'blueprint_id', s.blueprint_id,
          'source_guid', b.source_guid,
          'game_account_id', s.game_account_id,
          'state', s.state,
          'crew_visibility', CASE WHEN s.state = 'OWNED' AND EXISTS (
              SELECT 1 FROM public.player_group_memberships m
              JOIN public.groups g ON g.id = m.group_id AND g.archived_at IS NULL
              JOIN public.game_accounts ga ON ga.id = m.game_account_id AND ga.revoked_at IS NULL
              WHERE m.game_account_id = s.game_account_id
            ) THEN 'PLAYER_CREW' ELSE 'NOT_VISIBLE' END,
          'state_changed_at', private.blueprint_utc(s.state_changed_at),
          'recording_provenance', s.recording_provenance,
          'technical_source', s.technical_source,
          'acquisition_provenance', 'UNKNOWN')
        ORDER BY s.game_account_id NULLS FIRST, s.blueprint_id)
      FROM public.player_blueprint_states s
      JOIN public.blueprints b ON b.id = s.blueprint_id
      WHERE s.user_id = p_user), '[]'::jsonb))
$$;

-- ---------------------------------------------------------------------------
-- Desktop: read, prepare, commit
-- ---------------------------------------------------------------------------

-- STABLE: one snapshot, no pin, no lock, no write.
CREATE FUNCTION public.get_blueprint_state_v1(p_contract_version jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(false);
BEGIN
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  RETURN private.blueprint_state_payload(v_actor);
END;
$$;

CREATE FUNCTION public.prepare_blueprint_sync_v1(p_contract_version jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_desktop_actor();
  v_account public.blueprint_accounts;
  v_dataset public.scmdb_blueprint_datasets;
  v_now timestamptz;
  v_issued bigint;
  v_oldest timestamptz;
  v_pin text;
  v_payload jsonb;
BEGIN
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  v_account := private.blueprint_lock_account(v_actor);
  v_now := pg_catalog.clock_timestamp();

  SELECT count(*), min(p.issued_at) INTO v_issued, v_oldest FROM public.blueprint_read_pins p
  WHERE p.user_id = v_actor AND p.issued_at > v_now - interval '1 hour';
  IF v_issued >= 120 THEN
    PERFORM private.blueprint_fail('RATE_LIMITED', 'RETRY_LATER', pg_catalog.jsonb_build_object('retry_after_s',
      pg_catalog.ceil(extract(epoch FROM v_oldest + interval '1 hour' - v_now))::integer));
  END IF;

  -- The share lock keeps the catalog in the answer equal to the pinned one.
  SELECT * INTO v_dataset FROM public.scmdb_blueprint_datasets d
  WHERE d.source = 'SCMDB' AND d.channel = 'LIVE' AND d.status = 'ACTIVE' FOR SHARE;
  IF NOT FOUND THEN PERFORM private.blueprint_fail('CATALOG_MISMATCH', 'RELOAD'); END IF;

  v_pin := 'bp1_' || pg_catalog.left(pg_catalog.encode(pg_catalog.sha256(
    pg_catalog.uuid_send(pg_catalog.gen_random_uuid()) || pg_catalog.uuid_send(pg_catalog.gen_random_uuid())), 'hex'), 32);
  INSERT INTO public.blueprint_read_pins
    (pin_hash, user_id, account_revision, dataset_id, dataset_version, issued_at, expires_at)
  VALUES (private.blueprint_sha256(v_pin), v_actor, v_account.revision, v_dataset.id, v_dataset.version,
    v_now, v_now + interval '30 days');

  v_payload := private.blueprint_state_payload(v_actor);
  RETURN v_payload || pg_catalog.jsonb_build_object(
    'read_pin', v_pin,
    'pin_issued_at', private.blueprint_utc(v_now),
    'pin_expires_at', private.blueprint_utc(v_now + interval '30 days'));
END;
$$;

-- Phase 1 accepts exactly the automatic path: one new LIVE acquisition for one
-- own active player. Several entries, "UNASSIGNED", imports and re-adding a
-- removed blueprint are refused here, not only in the client.
CREATE FUNCTION public.commit_blueprint_import_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_read_pin jsonb DEFAULT NULL,
  p_target_game_account_id jsonb DEFAULT NULL, p_entries jsonb DEFAULT NULL, p_readd_refs jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_desktop_actor();
  v_version bigint := private.blueprint_integer(p_contract_version);
  v_operation uuid := private.blueprint_uuid(p_operation_id);
  v_payload_hash bytea;
  v_pin_hash bytea;
  v_account public.blueprint_accounts;
  v_replay jsonb;
  v_target uuid;
  v_entry jsonb;
  v_operation_time timestamptz;
  v_now timestamptz;
  v_pin public.blueprint_read_pins;
  v_dataset public.scmdb_blueprint_datasets;
  v_blueprint uuid;
  v_effect text;
BEGIN
  v_payload_hash := private.blueprint_sha256(pg_catalog.jsonb_build_object(
    'rpc', 'commit_blueprint_import_v1', 'operation_id', p_operation_id,
    'target', p_target_game_account_id, 'entries', p_entries, 'readd_refs', p_readd_refs)::text);
  v_pin_hash := private.blueprint_sha256(coalesce(p_read_pin #>> '{}', ''));

  -- Repetition is decided under the account lock and before every other
  -- business check, so no version, pin or revision error hides a stored answer.
  v_account := private.blueprint_lock_account(v_actor);
  v_replay := private.blueprint_replay(v_actor, v_operation, v_payload_hash, v_pin_hash);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;

  PERFORM private.blueprint_require_v1(v_version);

  IF pg_catalog.jsonb_typeof(p_read_pin) IS DISTINCT FROM 'string'
    OR (p_read_pin #>> '{}') !~ '^bp1_[0-9a-f]{32}$'
    OR pg_catalog.jsonb_typeof(p_entries) IS DISTINCT FROM 'array'
    OR coalesce(pg_catalog.jsonb_typeof(p_readd_refs), 'null') NOT IN ('null', 'array') THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;
  IF p_target_game_account_id IS DISTINCT FROM '"UNASSIGNED"'::jsonb THEN
    v_target := private.blueprint_uuid(p_target_game_account_id);
  END IF;
  IF pg_catalog.jsonb_array_length(p_entries) > 1 THEN
    PERFORM private.blueprint_fail('TOO_MANY_ITEMS', 'NONE', '{"max_items": 1}');
  END IF;
  v_entry := p_entries -> 0;
  -- Unknown keys are refused: no log line, name or local id can slip in.
  IF pg_catalog.jsonb_typeof(v_entry) IS DISTINCT FROM 'object'
    OR (v_entry - ARRAY['source_guid', 'recording_provenance', 'technical_source',
      'acquisition_provenance', 'observed_at_client']) <> '{}'::jsonb
    OR pg_catalog.jsonb_typeof(v_entry -> 'source_guid') IS DISTINCT FROM 'string'
    OR v_entry -> 'recording_provenance' IS DISTINCT FROM '"WATCHER"'::jsonb
    OR v_entry -> 'technical_source' IS DISTINCT FROM '"GAME_LOG_LIVE"'::jsonb
    OR pg_catalog.jsonb_typeof(v_entry -> 'acquisition_provenance') IS DISTINCT FROM 'string'
    OR (coalesce(pg_catalog.jsonb_typeof(v_entry -> 'observed_at_client'), 'null') <> 'null'
      AND (pg_catalog.jsonb_typeof(v_entry -> 'observed_at_client') <> 'string'
        OR (v_entry ->> 'observed_at_client') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$'))
    OR (pg_catalog.jsonb_typeof(p_readd_refs) = 'array' AND pg_catalog.jsonb_array_length(p_readd_refs) > 0) THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;
  v_operation_time := private.blueprint_operation_time(v_operation);

  v_now := pg_catalog.clock_timestamp();
  SELECT * INTO v_pin FROM public.blueprint_read_pins p WHERE p.pin_hash = v_pin_hash AND p.user_id = v_actor;
  IF NOT FOUND OR v_pin.consumed_at IS NOT NULL THEN
    PERFORM private.blueprint_fail('PIN_INVALID', 'RELOAD');
  END IF;
  IF v_pin.expires_at <= v_now THEN PERFORM private.blueprint_fail('PIN_EXPIRED', 'RELOAD'); END IF;
  IF v_operation_time NOT BETWEEN v_pin.issued_at - interval '15 minutes' AND v_now + interval '15 minutes' THEN
    PERFORM private.blueprint_fail('OPERATION_ID_STALE', 'RELOAD');
  END IF;
  IF v_pin.account_revision <> v_account.revision THEN
    PERFORM private.blueprint_fail('REVISION_CONFLICT', 'RELOAD');
  END IF;

  -- The share lock serializes this commit against a catalog change.
  SELECT * INTO v_dataset FROM public.scmdb_blueprint_datasets d WHERE d.id = v_pin.dataset_id FOR SHARE;
  IF NOT FOUND OR v_dataset.status <> 'ACTIVE' OR v_dataset.version <> v_pin.dataset_version THEN
    PERFORM private.blueprint_fail('CATALOG_MISMATCH', 'RELOAD');
  END IF;
  IF v_dataset.channel <> 'LIVE' THEN PERFORM private.blueprint_fail('CHANNEL_NOT_SUPPORTED', 'NONE'); END IF;

  IF NOT v_account.sync_enabled THEN PERFORM private.blueprint_fail('SYNC_AREA_DISABLED', 'ENABLE_SYNC'); END IF;
  IF v_target IS NULL THEN PERFORM private.blueprint_fail('TARGET_NOT_ALLOWED', 'RELOAD'); END IF;
  PERFORM private.blueprint_own_player(v_actor, v_target);

  SELECT c.blueprint_id INTO v_blueprint
  FROM public.blueprints b
  JOIN public.scmdb_blueprint_catalog c ON c.blueprint_id = b.id AND c.dataset_id = v_dataset.id
  WHERE b.source = v_dataset.source AND b.source_guid = v_entry ->> 'source_guid';

  -- The origin follows from the desktop session, not from what the entry says.
  v_effect := CASE
    WHEN v_entry ->> 'acquisition_provenance' <> 'UNKNOWN' THEN 'PROVENANCE_NOT_ALLOWED'
    WHEN v_blueprint IS NULL THEN 'UNKNOWN_BLUEPRINT'
    ELSE private.blueprint_write_state(v_actor, v_target, v_blueprint, 'OWNED', false, 'WATCHER', 'GAME_LOG_LIVE')
  END;

  UPDATE public.blueprint_read_pins p SET consumed_at = v_now WHERE p.pin_hash = v_pin_hash;
  RETURN private.blueprint_finish(v_actor, v_operation, v_payload_hash, v_pin_hash,
    pg_catalog.jsonb_build_object('source_guid', v_entry -> 'source_guid'), v_blueprint, v_effect);
END;
$$;

-- Sign-out of the desktop client. Supabase Auth refuses its own logout address
-- for OAuth tokens, so the session is ended here: exactly the calling one,
-- together with its refresh token. Web sessions use the ordinary sign-out.
CREATE FUNCTION public.end_desktop_session_v1(p_contract_version jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(false);
BEGIN
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  DELETE FROM auth.sessions s
  WHERE s.id = (pg_catalog.current_setting('request.jwt.claims', true)::jsonb ->> 'session_id')::uuid
    AND s.user_id = v_actor AND s.oauth_client_id IS NOT NULL;
  IF NOT FOUND THEN PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE'); END IF;
  RETURN '{"status": "ENDED"}'::jsonb;
END;
$$;

-- ---------------------------------------------------------------------------
-- Web: manual change, crew membership of a player, crew view
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.set_blueprint_state_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_expected_revision jsonb DEFAULT NULL,
  p_target_game_account_id jsonb DEFAULT NULL, p_blueprint_id jsonb DEFAULT NULL,
  p_state jsonb DEFAULT NULL, p_readd jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_version bigint := private.blueprint_integer(p_contract_version);
  v_operation uuid := private.blueprint_uuid(p_operation_id);
  v_payload_hash bytea;
  v_account public.blueprint_accounts;
  v_replay jsonb;
  v_expected bigint;
  v_target uuid;
  v_blueprint uuid;
  v_state text := p_state #>> '{}';
  v_effect text;
BEGIN
  v_payload_hash := private.blueprint_sha256(pg_catalog.jsonb_build_object(
    'rpc', 'set_blueprint_state_v1', 'operation_id', p_operation_id, 'expected_revision', p_expected_revision,
    'target', p_target_game_account_id, 'blueprint_id', p_blueprint_id, 'state', p_state, 'readd', p_readd)::text);
  v_account := private.blueprint_lock_account(v_actor);
  v_replay := private.blueprint_replay(v_actor, v_operation, v_payload_hash, NULL);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;

  PERFORM private.blueprint_require_v1(v_version);
  v_expected := private.blueprint_integer(p_expected_revision);
  v_blueprint := private.blueprint_uuid(p_blueprint_id);
  IF p_target_game_account_id IS DISTINCT FROM '"UNASSIGNED"'::jsonb THEN
    v_target := private.blueprint_uuid(p_target_game_account_id);
  END IF;
  IF pg_catalog.jsonb_typeof(p_state) IS DISTINCT FROM 'string' OR v_state NOT IN ('OWNED', 'REMOVED_BY_USER')
    OR coalesce(pg_catalog.jsonb_typeof(p_readd), 'null') NOT IN ('null', 'boolean') THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;

  PERFORM private.blueprint_require_fresh(v_operation);
  IF v_expected <> v_account.revision THEN PERFORM private.blueprint_fail('REVISION_CONFLICT', 'RELOAD'); END IF;

  IF v_target IS NOT NULL THEN
    PERFORM private.blueprint_own_player(v_actor, v_target);
  ELSIF v_state = 'OWNED' AND pg_catalog.cardinality(private.blueprint_active_players(v_actor)) = 1 THEN
    PERFORM private.blueprint_fail('TARGET_NOT_ALLOWED', 'RELOAD');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.blueprints b WHERE b.id = v_blueprint) THEN
    v_blueprint := NULL;
    v_effect := 'UNKNOWN_BLUEPRINT';
  ELSE
    v_effect := private.blueprint_write_state(v_actor, v_target, v_blueprint, v_state,
      coalesce(p_readd = 'true'::jsonb, false), 'MANUAL', 'WEB_UI');
  END IF;
  RETURN private.blueprint_finish(v_actor, v_operation, v_payload_hash, NULL,
    pg_catalog.jsonb_build_object('blueprint_id', p_blueprint_id), v_blueprint, v_effect);
END;
$$;

-- Gives entries without a player to one own active player. Nothing does this by
-- itself: neither the first player nor a crew takes such entries over. A row is
-- moved with its state, so it exists exactly once before and after. When the
-- player already has an entry for a blueprint, both rows stay as they are.
CREATE FUNCTION public.move_blueprint_state_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_expected_revision jsonb DEFAULT NULL,
  p_from_game_account_id jsonb DEFAULT NULL, p_to_game_account_id jsonb DEFAULT NULL, p_blueprint_ids jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_version bigint := private.blueprint_integer(p_contract_version);
  v_operation uuid := private.blueprint_uuid(p_operation_id);
  v_payload_hash bytea;
  v_account public.blueprint_accounts;
  v_result jsonb;
  v_expected bigint;
  v_target uuid;
  v_ids uuid[];
  v_moved uuid[];
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  v_payload_hash := private.blueprint_sha256(pg_catalog.jsonb_build_object(
    'rpc', 'move_blueprint_state_v1', 'operation_id', p_operation_id, 'expected_revision', p_expected_revision,
    'from', p_from_game_account_id, 'to', p_to_game_account_id, 'blueprint_ids', p_blueprint_ids)::text);
  v_account := private.blueprint_lock_account(v_actor);
  v_result := private.blueprint_replay(v_actor, v_operation, v_payload_hash, NULL);
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;

  PERFORM private.blueprint_require_v1(v_version);
  v_expected := private.blueprint_integer(p_expected_revision);
  -- Phase 1 moves in one direction only.
  IF p_from_game_account_id IS DISTINCT FROM '"UNASSIGNED"'::jsonb THEN
    PERFORM private.blueprint_uuid(p_from_game_account_id);
    PERFORM private.blueprint_fail('TARGET_NOT_ALLOWED', 'RELOAD');
  END IF;
  v_target := private.blueprint_uuid(p_to_game_account_id);
  IF pg_catalog.jsonb_typeof(p_blueprint_ids) IS DISTINCT FROM 'array' THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;
  IF pg_catalog.jsonb_array_length(p_blueprint_ids) > 2000 THEN
    PERFORM private.blueprint_fail('TOO_MANY_ITEMS', 'NONE', '{"max_items": 2000}');
  END IF;
  SELECT array_agg(DISTINCT private.blueprint_uuid(e)) INTO v_ids FROM pg_catalog.jsonb_array_elements(p_blueprint_ids) e;
  IF pg_catalog.cardinality(v_ids) IS DISTINCT FROM pg_catalog.jsonb_array_length(p_blueprint_ids) THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;

  PERFORM private.blueprint_require_fresh(v_operation);
  IF v_expected <> v_account.revision THEN PERFORM private.blueprint_fail('REVISION_CONFLICT', 'RELOAD'); END IF;
  PERFORM private.blueprint_own_player(v_actor, v_target);

  WITH moved AS (
    UPDATE public.player_blueprint_states s SET game_account_id = v_target
    WHERE s.user_id = v_actor AND s.game_account_id IS NULL AND s.blueprint_id = ANY (v_ids)
      AND NOT EXISTS (SELECT 1 FROM public.player_blueprint_states t
        WHERE t.user_id = v_actor AND t.game_account_id = v_target AND t.blueprint_id = s.blueprint_id)
    RETURNING s.blueprint_id, s.state
  ), logged AS (
    INSERT INTO public.blueprint_events
      (user_id, seq, event_type, game_account_id, blueprint_id, from_state, to_state, revision_after, created_at)
    SELECT v_actor, (SELECT coalesce(max(e.seq), 0) FROM public.blueprint_events e WHERE e.user_id = v_actor)
        + row_number() OVER (ORDER BY m.blueprint_id),
      'MOVED', v_target, m.blueprint_id, m.state, m.state, v_account.revision + 1, v_now
    FROM moved m
    RETURNING blueprint_id
  )
  SELECT coalesce(array_agg(l.blueprint_id), ARRAY[]::uuid[]) INTO v_moved FROM logged l;
  IF pg_catalog.cardinality(v_moved) > 0 THEN
    UPDATE public.blueprint_accounts a SET revision = a.revision + 1
    WHERE a.user_id = v_actor RETURNING a.revision INTO STRICT v_account.revision;
  END IF;

  SELECT pg_catalog.jsonb_build_object(
    'status', 'COMMITTED', 'operation_id', v_operation, 'new_revision', v_account.revision,
    'results', pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object('ref', pg_catalog.jsonb_build_object('blueprint_id', i.id), 'blueprint_id', i.id)
      || CASE
        WHEN i.id = ANY (v_moved) THEN '{"result": "ACCEPTED", "effect": "MOVED"}'::jsonb
        WHEN EXISTS (SELECT 1 FROM public.player_blueprint_states s
          WHERE s.user_id = v_actor AND s.game_account_id IS NULL AND s.blueprint_id = i.id)
          THEN '{"result": "REJECTED", "reason": "TARGET_STATE_EXISTS"}'::jsonb
        ELSE '{"result": "REJECTED", "reason": "NOT_FOUND"}'::jsonb END
      ORDER BY i.id),
    'counts', pg_catalog.jsonb_build_object('accepted', pg_catalog.cardinality(v_moved), 'no_change', 0,
      'rejected', pg_catalog.cardinality(v_ids) - pg_catalog.cardinality(v_moved)))
  INTO STRICT v_result FROM unnest(v_ids) AS i(id);
  INSERT INTO public.blueprint_operations (user_id, operation_id, payload_hash, result, created_at)
  VALUES (v_actor, v_operation, v_payload_hash, v_result, v_now);
  RETURN v_result;
END;
$$;

-- Only the owner of a player lets it join or leave a crew. The user must
-- already be a member of the crew; roles and invitations are unchanged.
CREATE FUNCTION public.set_player_crew_membership_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_expected_revision jsonb DEFAULT NULL,
  p_group_id jsonb DEFAULT NULL, p_game_account_id jsonb DEFAULT NULL, p_action jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_version bigint := private.blueprint_integer(p_contract_version);
  v_operation uuid := private.blueprint_uuid(p_operation_id);
  v_payload_hash bytea;
  v_account public.blueprint_accounts;
  v_result jsonb;
  v_expected bigint;
  v_group uuid;
  v_player uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_rows integer;
BEGIN
  v_payload_hash := private.blueprint_sha256(pg_catalog.jsonb_build_object(
    'rpc', 'set_player_crew_membership_v1', 'operation_id', p_operation_id, 'expected_revision', p_expected_revision,
    'group_id', p_group_id, 'player', p_game_account_id, 'action', p_action)::text);
  v_account := private.blueprint_lock_account(v_actor);
  v_result := private.blueprint_replay(v_actor, v_operation, v_payload_hash, NULL);
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;

  PERFORM private.blueprint_require_v1(v_version);
  v_expected := private.blueprint_integer(p_expected_revision);
  v_group := private.blueprint_uuid(p_group_id);
  v_player := private.blueprint_uuid(p_game_account_id);
  IF p_action IS NULL OR p_action NOT IN ('"JOIN"'::jsonb, '"LEAVE"'::jsonb) THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;
  PERFORM private.blueprint_require_fresh(v_operation);
  IF v_expected <> v_account.revision THEN PERFORM private.blueprint_fail('REVISION_CONFLICT', 'RELOAD'); END IF;

  IF p_action = '"JOIN"'::jsonb THEN
    PERFORM private.blueprint_own_player(v_actor, v_player);
    PERFORM 1 FROM public.group_members gm JOIN public.groups g ON g.id = gm.group_id
    WHERE gm.group_id = v_group AND gm.user_id = v_actor AND g.archived_at IS NULL
    FOR SHARE;
    IF NOT FOUND THEN PERFORM private.blueprint_fail('NOT_A_CREW_MEMBER', 'NONE'); END IF;
    INSERT INTO public.player_group_memberships (group_id, game_account_id, user_id, joined_at)
    VALUES (v_group, v_player, v_actor, v_now) ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
  ELSE
    DELETE FROM public.player_group_memberships m
    WHERE m.group_id = v_group AND m.game_account_id = v_player AND m.user_id = v_actor;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN PERFORM private.blueprint_fail('PLAYER_NOT_IN_CREW', 'RELOAD'); END IF;
  END IF;

  UPDATE public.blueprint_accounts a SET revision = a.revision + v_rows WHERE a.user_id = v_actor;
  v_result := pg_catalog.jsonb_build_object('status', 'COMMITTED', 'operation_id', v_operation,
    'new_revision', v_account.revision + v_rows,
    'result', CASE WHEN v_rows = 0 THEN 'NO_CHANGE' ELSE 'ACCEPTED' END);
  INSERT INTO public.blueprint_operations (user_id, operation_id, payload_hash, result, created_at)
  VALUES (v_actor, v_operation, v_payload_hash, v_result, v_now);
  RETURN v_result;
END;
$$;

-- Adds an own player. The name is what the user typed: never verified, never
-- primary, and no hint whether another account uses the same name.
CREATE FUNCTION public.create_player_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_handle jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_version bigint := private.blueprint_integer(p_contract_version);
  v_operation uuid := private.blueprint_uuid(p_operation_id);
  v_payload_hash bytea;
  v_account public.blueprint_accounts;
  v_result jsonb;
  v_handle text := pg_catalog.btrim(p_handle #>> '{}');
  v_player uuid;
BEGIN
  v_payload_hash := private.blueprint_sha256(pg_catalog.jsonb_build_object(
    'rpc', 'create_player_v1', 'operation_id', p_operation_id, 'handle', p_handle)::text);
  v_account := private.blueprint_lock_account(v_actor);
  v_result := private.blueprint_replay(v_actor, v_operation, v_payload_hash, NULL);
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;

  PERFORM private.blueprint_require_v1(v_version);
  IF pg_catalog.jsonb_typeof(p_handle) IS DISTINCT FROM 'string'
    OR pg_catalog.length(v_handle) NOT BETWEEN 1 AND 60 OR v_handle ~ '[[:cntrl:]]' THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;
  PERFORM private.blueprint_require_fresh(v_operation);

  IF EXISTS (SELECT 1 FROM public.game_accounts ga
    WHERE ga.user_id = v_actor AND ga.game_code = 'STAR_CITIZEN' AND ga.revoked_at IS NULL
      AND pg_catalog.lower(pg_catalog.btrim(ga.handle)) = pg_catalog.lower(v_handle)) THEN
    PERFORM private.blueprint_fail('PLAYER_ALREADY_LINKED', 'RELOAD');
  END IF;
  IF pg_catalog.cardinality(private.blueprint_active_players(v_actor)) >= 5 THEN
    PERFORM private.blueprint_fail('PLAYER_LIMIT_REACHED', 'NONE');
  END IF;

  INSERT INTO public.game_accounts
    (user_id, game_code, handle, normalized_handle, verification_status, verification_method, is_primary)
  VALUES (v_actor, 'STAR_CITIZEN', v_handle, pg_catalog.lower(v_handle), 'UNVERIFIED', 'NONE', false)
  RETURNING id INTO STRICT v_player;
  UPDATE public.blueprint_accounts a SET revision = a.revision + 1 WHERE a.user_id = v_actor;

  v_result := pg_catalog.jsonb_build_object('contract_version', 1, 'game_account_id', v_player,
    'account_revision', v_account.revision + 1);
  INSERT INTO public.blueprint_operations (user_id, operation_id, payload_hash, result, created_at)
  VALUES (v_actor, v_operation, v_payload_hash, v_result, pg_catalog.clock_timestamp());
  RETURN v_result;
END;
$$;

-- Final revocation of an own player. Its blueprint state stays readable for
-- the owner, its crew memberships end, and it is never a target again.
CREATE FUNCTION public.revoke_player_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL,
  p_game_account_id jsonb DEFAULT NULL, p_expected_revision jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_version bigint := private.blueprint_integer(p_contract_version);
  v_operation uuid := private.blueprint_uuid(p_operation_id);
  v_payload_hash bytea;
  v_account public.blueprint_accounts;
  v_result jsonb;
  v_player uuid;
  v_expected bigint;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  v_payload_hash := private.blueprint_sha256(pg_catalog.jsonb_build_object(
    'rpc', 'revoke_player_v1', 'operation_id', p_operation_id, 'player', p_game_account_id,
    'expected_revision', p_expected_revision)::text);
  v_account := private.blueprint_lock_account(v_actor);
  v_result := private.blueprint_replay(v_actor, v_operation, v_payload_hash, NULL);
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;

  PERFORM private.blueprint_require_v1(v_version);
  v_player := private.blueprint_uuid(p_game_account_id);
  v_expected := private.blueprint_integer(p_expected_revision);
  PERFORM private.blueprint_require_fresh(v_operation);
  PERFORM private.blueprint_own_player(v_actor, v_player);
  IF v_expected <> v_account.revision THEN PERFORM private.blueprint_fail('REVISION_CONFLICT', 'RELOAD'); END IF;

  UPDATE public.profiles p SET primary_game_account_id = NULL
  WHERE p.id = v_actor AND p.primary_game_account_id = v_player;
  UPDATE public.game_accounts ga
  SET verification_status = 'REVOKED', revoked_at = v_now, is_primary = false, updated_at = v_now
  WHERE ga.id = v_player;
  DELETE FROM public.player_group_memberships m WHERE m.game_account_id = v_player;
  UPDATE public.blueprint_accounts a SET revision = a.revision + 1 WHERE a.user_id = v_actor;

  v_result := pg_catalog.jsonb_build_object('contract_version', 1, 'game_account_id', v_player,
    'account_revision', v_account.revision + 1);
  INSERT INTO public.blueprint_operations (user_id, operation_id, payload_hash, result, created_at)
  VALUES (v_actor, v_operation, v_payload_hash, v_result, v_now);
  RETURN v_result;
END;
$$;

-- Crew view of one own player in one crew. The answer is one JSON value from
-- one snapshot, never a page. `blueprints` lists known owners only.
-- `complete` says whether the holdings behind it are known to be complete. No
-- source proves that yet: players record what they want, and an active catalog
-- says nothing about it. It is therefore always false, and a client must show
-- an unlisted blueprint as unknown, never as missing.
CREATE FUNCTION public.get_crew_blueprint_view_v1(
  p_contract_version jsonb DEFAULT NULL, p_group_id jsonb DEFAULT NULL, p_game_account_id jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(false);
  v_group uuid;
  v_player uuid;
  v_dataset public.scmdb_blueprint_datasets;
  v_blueprints jsonb;
BEGIN
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  v_group := private.blueprint_uuid(p_group_id);
  v_player := private.blueprint_uuid(p_game_account_id);

  -- One answer for "unknown crew", "archived", "not a member" and "not your
  -- player", so nothing about other crews or players is disclosed.
  IF NOT EXISTS (
    SELECT 1 FROM public.player_group_memberships m
    JOIN public.groups g ON g.id = m.group_id AND g.archived_at IS NULL
    JOIN public.game_accounts ga ON ga.id = m.game_account_id AND ga.revoked_at IS NULL
    WHERE m.group_id = v_group AND m.game_account_id = v_player AND m.user_id = v_actor
  ) THEN
    PERFORM private.blueprint_fail('CREW_ACCESS_DENIED', 'NONE');
  END IF;

  SELECT * INTO v_dataset FROM public.scmdb_blueprint_datasets d
  WHERE d.source = 'SCMDB' AND d.channel = 'LIVE' AND d.status = 'ACTIVE';

  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'blueprint_id', q.blueprint_id, 'source_guid', q.source_guid,
      'self_owned', q.self_owned, 'holders', q.holders) ORDER BY q.blueprint_id), '[]'::jsonb)
  INTO v_blueprints
  FROM (
    SELECT s.blueprint_id, b.source_guid,
      bool_or(s.game_account_id = v_player) AS self_owned,
      coalesce(pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object('nickname', pr.nickname, 'handle', ga.handle,
          'confirmed', ga.verification_status = 'VERIFIED')
        ORDER BY pg_catalog.lower(pr.nickname) COLLATE "C", ga.handle COLLATE "C")
        FILTER (WHERE s.game_account_id <> v_player), '[]'::jsonb) AS holders
    FROM public.player_group_memberships m
    JOIN public.game_accounts ga ON ga.id = m.game_account_id AND ga.revoked_at IS NULL
    JOIN public.player_blueprint_states s ON s.game_account_id = m.game_account_id AND s.state = 'OWNED'
    JOIN public.blueprints b ON b.id = s.blueprint_id
    JOIN public.scmdb_blueprint_catalog c ON c.blueprint_id = s.blueprint_id AND c.dataset_id = v_dataset.id
    LEFT JOIN public.profiles pr ON pr.id = m.user_id
    WHERE m.group_id = v_group
    GROUP BY s.blueprint_id, b.source_guid
  ) q;

  RETURN pg_catalog.jsonb_build_object(
    'contract_version', 1,
    'server_time', private.blueprint_utc(pg_catalog.clock_timestamp()),
    'group_id', v_group,
    'game_account_id', v_player,
    'complete', false,
    'catalog', CASE WHEN v_dataset.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
      'channel', v_dataset.channel, 'dataset', v_dataset.version, 'blueprint_total', v_dataset.blueprint_total) END,
    'blueprints', v_blueprints);
END;
$$;

-- ---------------------------------------------------------------------------
-- Cutover: the previous web version is locked out of reading and writing at
-- the same moment, so no write can succeed that a later read does not show.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_blueprint_owned(p_blueprint_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.blueprint_fail('CLIENT_UPGRADE_REQUIRED', 'UPGRADE');
END;
$$;

CREATE OR REPLACE FUNCTION public.unmark_blueprint_owned(p_blueprint_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.blueprint_fail('CLIENT_UPGRADE_REQUIRED', 'UPGRADE');
END;
$$;

CREATE OR REPLACE FUNCTION public.get_active_crew_blueprint_status()
RETURNS TABLE (blueprint_id uuid, status text, crew_owner_nicknames text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.blueprint_fail('CLIENT_UPGRADE_REQUIRED', 'UPGRADE');
END;
$$;

REVOKE SELECT ON public.user_blueprint_ownership FROM authenticated;

-- A call that entered the previous function body before this commit still runs
-- that body afterwards. The trigger refuses it. Deleting an account still
-- removes its rows: that delete comes from the foreign key, one level deeper.
CREATE FUNCTION private.blueprint_legacy_closed() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_catalog.pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
  PERFORM private.blueprint_fail('CLIENT_UPGRADE_REQUIRED', 'UPGRADE');
  RETURN NULL;
END;
$$;
CREATE TRIGGER user_blueprint_ownership_closed
  BEFORE INSERT OR UPDATE OR DELETE ON public.user_blueprint_ownership
  FOR EACH ROW EXECUTE FUNCTION private.blueprint_legacy_closed();

-- ---------------------------------------------------------------------------
-- Function privileges: explicit, independent of default privileges
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_function regprocedure;
BEGIN
  FOR v_function IN
    SELECT p.oid::regprocedure FROM pg_catalog.pg_proc p
    WHERE (p.pronamespace = 'private'::regnamespace AND p.proname LIKE 'blueprint\_%')
      OR (p.pronamespace = 'public'::regnamespace AND p.proname IN (
        'get_blueprint_state_v1', 'prepare_blueprint_sync_v1', 'commit_blueprint_import_v1',
        'set_blueprint_state_v1', 'move_blueprint_state_v1', 'set_player_crew_membership_v1', 'get_crew_blueprint_view_v1',
        'create_player_v1', 'revoke_player_v1', 'end_desktop_session_v1'))
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', v_function);
  END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION
  public.get_blueprint_state_v1(jsonb),
  public.prepare_blueprint_sync_v1(jsonb),
  public.commit_blueprint_import_v1(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb),
  public.set_blueprint_state_v1(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb),
  public.move_blueprint_state_v1(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb),
  public.set_player_crew_membership_v1(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb),
  public.get_crew_blueprint_view_v1(jsonb, jsonb, jsonb),
  public.create_player_v1(jsonb, jsonb, jsonb),
  public.revoke_player_v1(jsonb, jsonb, jsonb, jsonb),
  public.end_desktop_session_v1(jsonb)
TO authenticated;

-- The API reads the changed functions and grants right after the commit.
NOTIFY pgrst, 'reload schema';

COMMIT;
