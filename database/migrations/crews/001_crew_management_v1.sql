-- Crew management v1 — from the invitation of an account to leaving the crew.
--
-- Repository migration only. It is not applied to any database by this file's
-- presence; every hosted database needs the approval of
-- docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md.
-- Rules, functions and errors: database/migrations/crews/README.md.
-- Needs blueprints/002_player_blueprint_sync_v1.sql.
--
-- Scope
--   - new functions for the web client on the existing tables groups,
--     group_members, group_invites, crew_audit_log, user_settings, profiles
--     and player_group_memberships. No new table, no changed policy or grant
--     on a table;
--   - the functions closed by security/002 (create_group, leave_group, ...)
--     stay closed and are neither called nor changed;
--   - a player joins or leaves a crew its account already belongs to with
--     set_player_crew_membership_v1, as before.
--
-- Order of locks, everywhere: blueprint account rows (by user id), then the
-- crew row, then everything else. The crew row serializes every change of
-- members, roles and invitations of one crew.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- Preconditions. The crew tables exist in the hosted databases but not as
-- repository migrations, so the columns used here are verified.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_problem text[];
BEGIN
  IF to_regclass('public.player_group_memberships') IS NULL
    OR to_regprocedure('private.blueprint_actor(boolean)') IS NULL
    OR to_regprocedure('private.blueprint_lock_account(uuid)') IS NULL THEN
    RAISE EXCEPTION 'CREW_MANAGEMENT_PRECONDITION_FAILED: blueprints/002 is missing';
  END IF;

  SELECT array_agg(r.t || '.' || r.c ORDER BY r.t, r.c) INTO v_problem
  FROM (VALUES
    ('groups', 'id', 'uuid'), ('groups', 'name', 'text'), ('groups', 'description', 'text'),
    ('groups', 'created_by_user_id', 'uuid'), ('groups', 'updated_at', 'timestamp with time zone'),
    ('groups', 'archived_at', 'timestamp with time zone'),
    ('group_members', 'group_id', 'uuid'), ('group_members', 'user_id', 'uuid'), ('group_members', 'role', 'text'),
    ('group_members', 'joined_at', 'timestamp with time zone'), ('group_members', 'invited_by_user_id', 'uuid'),
    ('group_invites', 'id', 'uuid'), ('group_invites', 'group_id', 'uuid'),
    ('group_invites', 'invited_user_id', 'uuid'), ('group_invites', 'invited_by_user_id', 'uuid'),
    ('group_invites', 'status', 'text'), ('group_invites', 'created_at', 'timestamp with time zone'),
    ('group_invites', 'responded_at', 'timestamp with time zone'),
    ('crew_audit_log', 'group_id', 'uuid'), ('crew_audit_log', 'actor_user_id', 'uuid'),
    ('crew_audit_log', 'action', 'text'), ('crew_audit_log', 'target_user_id', 'uuid'),
    ('crew_audit_log', 'details', 'jsonb'),
    ('user_settings', 'user_id', 'uuid'), ('user_settings', 'active_group_id', 'uuid'),
    ('user_settings', 'updated_at', 'timestamp with time zone'),
    ('profiles', 'id', 'uuid'), ('profiles', 'nickname', 'text')
  ) AS r(t, c, d)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns i
    WHERE i.table_schema = 'public' AND i.table_name = r.t AND i.column_name = r.c AND i.data_type = r.d
  );
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'CREW_MANAGEMENT_PRECONDITION_FAILED: %', v_problem;
  END IF;

  -- Columns the inserts below leave out must fill themselves.
  SELECT array_agg(i.table_name || '.' || i.column_name ORDER BY i.table_name, i.column_name) INTO v_problem
  FROM information_schema.columns i
  JOIN (VALUES
    ('groups', ARRAY['name', 'description', 'created_by_user_id']),
    ('group_members', ARRAY['group_id', 'user_id', 'role', 'invited_by_user_id']),
    ('group_invites', ARRAY['group_id', 'invited_user_id', 'invited_by_user_id', 'status']),
    ('crew_audit_log', ARRAY['group_id', 'actor_user_id', 'action', 'target_user_id', 'details']),
    ('user_settings', ARRAY['user_id', 'active_group_id']),
    ('profiles', ARRAY['id', 'nickname'])
  ) AS w(t, columns) ON w.t = i.table_name
  WHERE i.table_schema = 'public' AND i.is_nullable = 'NO' AND i.column_default IS NULL
    AND i.is_identity = 'NO' AND NOT i.column_name = ANY (w.columns);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'CREW_MANAGEMENT_PRECONDITION_FAILED: no default for %', v_problem;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- Internal helpers (schema private, no EXECUTE for application roles)
-- ---------------------------------------------------------------------------

-- Start of every change: locks the accounts involved, then answers a repeated
-- request with its stored result. NULL: a new request, version and age are fine.
CREATE FUNCTION private.crew_begin(
  p_actor uuid, p_other uuid, p_version jsonb, p_operation jsonb, p_request jsonb
) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_operation uuid := private.blueprint_uuid(p_operation);
  v_user uuid;
  v_result jsonb;
BEGIN
  FOR v_user IN SELECT DISTINCT u FROM unnest(ARRAY[p_actor, p_other]) u WHERE u IS NOT NULL ORDER BY u LOOP
    PERFORM private.blueprint_lock_account(v_user);
  END LOOP;
  v_result := private.blueprint_replay(p_actor, v_operation, private.blueprint_sha256(p_request::text), NULL);
  IF v_result IS NULL THEN
    PERFORM private.blueprint_require_v1(private.blueprint_integer(p_version));
    PERFORM private.blueprint_require_fresh(v_operation);
  END IF;
  RETURN v_result;
END;
$$;

-- End of every change: stores the answer for a repeated request.
CREATE FUNCTION private.crew_finish(p_actor uuid, p_operation jsonb, p_request jsonb, p_result text, p_group uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_answer jsonb := pg_catalog.jsonb_build_object('status', 'COMMITTED', 'result', p_result, 'group_id', p_group);
BEGIN
  INSERT INTO public.blueprint_operations (user_id, operation_id, payload_hash, result, created_at)
  VALUES (p_actor, private.blueprint_uuid(p_operation), private.blueprint_sha256(p_request::text), v_answer,
    pg_catalog.clock_timestamp());
  RETURN v_answer;
END;
$$;

CREATE FUNCTION private.crew_audit(p_group uuid, p_actor uuid, p_action text, p_target uuid, p_details jsonb DEFAULT '{}')
RETURNS void LANGUAGE sql SET search_path = '' AS $$
  INSERT INTO public.crew_audit_log (group_id, actor_user_id, action, target_user_id, details)
  VALUES (p_group, p_actor, p_action, p_target, p_details)
$$;

-- Role of the caller in a crew that is not archived. With p_lock the crew row
-- is held first, so the role is the one that counts until the end of the
-- transaction. Unknown and foreign crews get the same answer.
CREATE FUNCTION private.crew_role(p_group uuid, p_user uuid, p_lock boolean) RETURNS text
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_role text;
  v_archived timestamptz;
BEGIN
  IF p_lock THEN
    PERFORM 1 FROM public.groups g WHERE g.id = p_group FOR UPDATE;
  END IF;
  SELECT gm.role, g.archived_at INTO v_role, v_archived
  FROM public.group_members gm JOIN public.groups g ON g.id = gm.group_id
  WHERE gm.group_id = p_group AND gm.user_id = p_user;
  IF NOT FOUND THEN PERFORM private.blueprint_fail('NOT_A_CREW_MEMBER', 'RELOAD'); END IF;
  IF v_archived IS NOT NULL THEN PERFORM private.blueprint_fail('CREW_ARCHIVED', 'RELOAD'); END IF;
  RETURN v_role;
END;
$$;

CREATE FUNCTION private.crew_require_admin(p_group uuid, p_user uuid) RETURNS text
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_role text := private.crew_role(p_group, p_user, true);
BEGIN
  IF v_role NOT IN ('OWNER', 'ADMIN') THEN PERFORM private.blueprint_fail('ADMIN_REQUIRED', 'RELOAD'); END IF;
  RETURN v_role;
END;
$$;

-- People are named by their nickname, which is unique; ids of other accounts
-- are neither accepted nor returned.
CREATE FUNCTION private.crew_user(p_nickname jsonb) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
  IF pg_catalog.jsonb_typeof(p_nickname) IS DISTINCT FROM 'string' THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;
  RETURN (SELECT p.id FROM public.profiles p
    WHERE pg_catalog.lower(p.nickname) = pg_catalog.lower(pg_catalog.btrim(p_nickname #>> '{}')));
END;
$$;

-- Role of another member; the caller holds the crew row.
CREATE FUNCTION private.crew_target_role(p_group uuid, p_target uuid) RETURNS text
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_role text;
BEGIN
  SELECT gm.role INTO v_role FROM public.group_members gm WHERE gm.group_id = p_group AND gm.user_id = p_target;
  IF NOT FOUND THEN PERFORM private.blueprint_fail('TARGET_NOT_MEMBER', 'RELOAD'); END IF;
  RETURN v_role;
END;
$$;

-- Keeps a usable active crew. Otherwise the preferred crew becomes active, or
-- the one joined first, or none.
CREATE FUNCTION private.crew_ensure_active(p_user uuid, p_preferred uuid) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_group uuid;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.user_settings us
    JOIN public.group_members gm ON gm.group_id = us.active_group_id AND gm.user_id = us.user_id
    JOIN public.groups g ON g.id = gm.group_id AND g.archived_at IS NULL
    WHERE us.user_id = p_user
  ) THEN RETURN; END IF;
  SELECT gm.group_id INTO v_group
  FROM public.group_members gm JOIN public.groups g ON g.id = gm.group_id AND g.archived_at IS NULL
  WHERE gm.user_id = p_user
  ORDER BY (gm.group_id = p_preferred) IS TRUE DESC, gm.joined_at, gm.group_id LIMIT 1;
  INSERT INTO public.user_settings AS us (user_id, active_group_id) VALUES (p_user, v_group)
  ON CONFLICT (user_id) DO UPDATE SET active_group_id = EXCLUDED.active_group_id, updated_at = pg_catalog.now();
END;
$$;

-- Ends the membership of an account. Its players in this crew go with it
-- through the foreign key of player_group_memberships; ownership of
-- blueprints and every other crew stay as they are.
CREATE FUNCTION private.crew_end_membership(p_group uuid, p_user uuid) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  DELETE FROM public.group_members gm WHERE gm.group_id = p_group AND gm.user_id = p_user;
  UPDATE public.blueprint_accounts a SET revision = a.revision + 1 WHERE a.user_id = p_user;
  PERFORM private.crew_ensure_active(p_user, NULL);
END;
$$;

CREATE FUNCTION private.crew_name(p jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v text := pg_catalog.btrim(p #>> '{}');
BEGIN
  IF pg_catalog.jsonb_typeof(p) IS DISTINCT FROM 'string' OR pg_catalog.length(v) NOT BETWEEN 3 AND 60
    OR v ~ '[[:cntrl:]]' THEN
    PERFORM private.blueprint_fail('INVALID_CREW_NAME', 'NONE');
  END IF;
  RETURN v;
END;
$$;

-- Empty means "no description". Line breaks are allowed.
CREATE FUNCTION private.crew_description(p jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v text := nullif(pg_catalog.btrim(pg_catalog.replace(p #>> '{}', E'\r\n', E'\n'), E' \n\t'), '');
BEGIN
  IF coalesce(pg_catalog.jsonb_typeof(p), 'null') NOT IN ('null', 'string')
    OR pg_catalog.translate(v, E'\n\t', '') ~ '[[:cntrl:]]' THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;
  IF pg_catalog.length(v) > 500 THEN PERFORM private.blueprint_fail('DESCRIPTION_TOO_LONG', 'NONE'); END IF;
  RETURN v;
END;
$$;

-- ---------------------------------------------------------------------------
-- Reading
-- ---------------------------------------------------------------------------

-- Everything the caller needs before a crew is open: own crews, own open
-- invitations and own players. Nothing about a crew beyond its name,
-- description and the person who invited.
CREATE FUNCTION public.get_my_crews_v1(p_contract_version jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
BEGIN
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  RETURN pg_catalog.jsonb_build_object(
    'contract_version', 1,
    'nickname', (SELECT p.nickname FROM public.profiles p WHERE p.id = v_actor),
    'crews', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'group_id', g.id, 'name', g.name, 'role', gm.role,
          'active', EXISTS (SELECT 1 FROM public.user_settings us
            WHERE us.user_id = v_actor AND us.active_group_id = g.id),
          'players', coalesce((
            SELECT pg_catalog.jsonb_agg(ga.handle ORDER BY ga.created_at, ga.id)
            FROM public.player_group_memberships m
            JOIN public.game_accounts ga ON ga.id = m.game_account_id AND ga.revoked_at IS NULL
            WHERE m.group_id = g.id AND m.user_id = v_actor), '[]'::jsonb))
        ORDER BY gm.joined_at, g.id)
      FROM public.group_members gm JOIN public.groups g ON g.id = gm.group_id AND g.archived_at IS NULL
      WHERE gm.user_id = v_actor), '[]'::jsonb),
    'invitations', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'invite_id', i.id, 'crew_name', g.name, 'crew_description', g.description,
          'invited_by', p.nickname, 'created_at', private.blueprint_utc(i.created_at))
        ORDER BY i.created_at, i.id)
      FROM public.group_invites i JOIN public.groups g ON g.id = i.group_id AND g.archived_at IS NULL
      LEFT JOIN public.profiles p ON p.id = i.invited_by_user_id
      WHERE i.invited_user_id = v_actor AND i.status = 'PENDING'), '[]'::jsonb),
    'players', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'game_account_id', ga.id, 'handle', ga.handle, 'confirmed', ga.verification_status = 'VERIFIED')
        ORDER BY ga.created_at, ga.id)
      FROM public.game_accounts ga
      WHERE ga.user_id = v_actor AND ga.game_code = 'STAR_CITIZEN' AND ga.revoked_at IS NULL), '[]'::jsonb));
END;
$$;

-- One crew for a member account. A player in the crew is not needed here:
-- this is administration and shows no blueprints. Open invitations are only
-- listed for those who may withdraw them.
CREATE FUNCTION public.get_crew_v1(p_contract_version jsonb DEFAULT NULL, p_group_id jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_group uuid;
  v_role text;
BEGIN
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  v_group := private.blueprint_uuid(p_group_id);
  v_role := private.crew_role(v_group, v_actor, false);
  RETURN (
    SELECT pg_catalog.jsonb_build_object(
      'contract_version', 1,
      'group_id', g.id, 'name', g.name, 'description', g.description, 'role', v_role,
      'active', EXISTS (SELECT 1 FROM public.user_settings us WHERE us.user_id = v_actor AND us.active_group_id = g.id),
      'account_revision', coalesce((SELECT a.revision FROM public.blueprint_accounts a WHERE a.user_id = v_actor), 0),
      'own_players', coalesce((
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'game_account_id', ga.id, 'handle', ga.handle, 'confirmed', ga.verification_status = 'VERIFIED',
            'joined', EXISTS (SELECT 1 FROM public.player_group_memberships m
              WHERE m.group_id = g.id AND m.game_account_id = ga.id))
          ORDER BY ga.created_at, ga.id)
        FROM public.game_accounts ga
        WHERE ga.user_id = v_actor AND ga.game_code = 'STAR_CITIZEN' AND ga.revoked_at IS NULL), '[]'::jsonb),
      'members', (
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'nickname', p.nickname, 'role', gm.role, 'self', gm.user_id = v_actor,
            'players', coalesce((
              SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                  'handle', ga.handle, 'confirmed', ga.verification_status = 'VERIFIED')
                ORDER BY pg_catalog.lower(ga.handle) COLLATE "C", ga.id)
              FROM public.player_group_memberships m
              JOIN public.game_accounts ga ON ga.id = m.game_account_id AND ga.revoked_at IS NULL
              WHERE m.group_id = g.id AND m.user_id = gm.user_id), '[]'::jsonb))
          ORDER BY pg_catalog.array_position(ARRAY['OWNER', 'ADMIN', 'MEMBER'], gm.role),
            pg_catalog.lower(p.nickname) COLLATE "C", gm.user_id)
        FROM public.group_members gm LEFT JOIN public.profiles p ON p.id = gm.user_id
        WHERE gm.group_id = g.id),
      'invitations', CASE WHEN v_role IN ('OWNER', 'ADMIN') THEN coalesce((
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'invite_id', i.id, 'nickname', p.nickname, 'invited_by', b.nickname,
            'created_at', private.blueprint_utc(i.created_at))
          ORDER BY i.created_at, i.id)
        FROM public.group_invites i
        LEFT JOIN public.profiles p ON p.id = i.invited_user_id
        LEFT JOIN public.profiles b ON b.id = i.invited_by_user_id
        WHERE i.group_id = g.id AND i.status = 'PENDING'), '[]'::jsonb) END)
    FROM public.groups g WHERE g.id = v_group);
END;
$$;

-- ---------------------------------------------------------------------------
-- Changes. Every function: caller from the web session, request stored for
-- repetition, rights checked again while the crew row is held.
-- ---------------------------------------------------------------------------

-- A new account has no nickname, and without one nobody can invite it. Sets it
-- once; changing an existing nickname is not part of this contract.
CREATE FUNCTION public.set_my_nickname_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_nickname jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_request jsonb := pg_catalog.jsonb_build_object('rpc', 'set_my_nickname_v1', 'nickname', p_nickname);
  v_replay jsonb := private.crew_begin(v_actor, NULL, p_contract_version, p_operation_id, v_request);
  v_nickname text := pg_catalog.btrim(p_nickname #>> '{}');
BEGIN
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  IF pg_catalog.jsonb_typeof(p_nickname) IS DISTINCT FROM 'string' OR v_nickname !~ '^[A-Za-z0-9_-]{3,24}$' THEN
    PERFORM private.blueprint_fail('INVALID_NICKNAME', 'NONE');
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor) THEN
    PERFORM private.blueprint_fail('NICKNAME_ALREADY_SET', 'RELOAD');
  END IF;
  BEGIN
    INSERT INTO public.profiles (id, nickname) VALUES (v_actor, v_nickname);
  EXCEPTION WHEN unique_violation THEN
    PERFORM private.blueprint_fail('NICKNAME_TAKEN', 'NONE');
  END;
  RETURN private.crew_finish(v_actor, p_operation_id, v_request, 'NICKNAME_SET', NULL);
END;
$$;

CREATE FUNCTION public.create_crew_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL,
  p_name jsonb DEFAULT NULL, p_description jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_request jsonb := pg_catalog.jsonb_build_object('rpc', 'create_crew_v1', 'name', p_name, 'description', p_description);
  v_replay jsonb := private.crew_begin(v_actor, NULL, p_contract_version, p_operation_id, v_request);
  v_group uuid;
BEGIN
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor) THEN
    PERFORM private.blueprint_fail('NICKNAME_REQUIRED', 'NONE');
  END IF;
  INSERT INTO public.groups (name, description, created_by_user_id)
  VALUES (private.crew_name(p_name), private.crew_description(p_description), v_actor)
  RETURNING id INTO STRICT v_group;
  INSERT INTO public.group_members (group_id, user_id, role) VALUES (v_group, v_actor, 'OWNER');
  -- The new crew becomes the active one, as create_group always did.
  INSERT INTO public.user_settings AS us (user_id, active_group_id) VALUES (v_actor, v_group)
  ON CONFLICT (user_id) DO UPDATE SET active_group_id = EXCLUDED.active_group_id, updated_at = pg_catalog.now();
  PERFORM private.crew_audit(v_group, v_actor, 'CREW_CREATED', NULL);
  RETURN private.crew_finish(v_actor, p_operation_id, v_request, 'CREATED', v_group);
END;
$$;

CREATE FUNCTION public.update_crew_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_group_id jsonb DEFAULT NULL,
  p_name jsonb DEFAULT NULL, p_description jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_request jsonb := pg_catalog.jsonb_build_object('rpc', 'update_crew_v1', 'group_id', p_group_id,
    'name', p_name, 'description', p_description);
  v_replay jsonb := private.crew_begin(v_actor, NULL, p_contract_version, p_operation_id, v_request);
  v_group uuid := private.blueprint_uuid(p_group_id);
BEGIN
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM private.crew_require_admin(v_group, v_actor);
  UPDATE public.groups g SET name = private.crew_name(p_name), description = private.crew_description(p_description),
    updated_at = pg_catalog.now()
  WHERE g.id = v_group;
  PERFORM private.crew_audit(v_group, v_actor, 'CREW_UPDATED', NULL);
  RETURN private.crew_finish(v_actor, p_operation_id, v_request, 'UPDATED', v_group);
END;
$$;

-- Only an exact nickname works; there is no search.
CREATE FUNCTION public.invite_crew_member_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL,
  p_group_id jsonb DEFAULT NULL, p_nickname jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_request jsonb := pg_catalog.jsonb_build_object('rpc', 'invite_crew_member_v1', 'group_id', p_group_id,
    'nickname', p_nickname);
  v_replay jsonb := private.crew_begin(v_actor, NULL, p_contract_version, p_operation_id, v_request);
  v_group uuid := private.blueprint_uuid(p_group_id);
  v_target uuid;
BEGIN
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM private.crew_require_admin(v_group, v_actor);
  v_target := private.crew_user(p_nickname);
  IF v_target IS NULL THEN PERFORM private.blueprint_fail('PROFILE_NOT_FOUND', 'NONE'); END IF;
  IF v_target = v_actor THEN PERFORM private.blueprint_fail('CANNOT_INVITE_SELF', 'NONE'); END IF;
  IF EXISTS (SELECT 1 FROM public.group_members gm WHERE gm.group_id = v_group AND gm.user_id = v_target) THEN
    PERFORM private.blueprint_fail('ALREADY_A_CREW_MEMBER', 'RELOAD');
  END IF;
  IF EXISTS (SELECT 1 FROM public.group_invites i
    WHERE i.group_id = v_group AND i.invited_user_id = v_target AND i.status = 'PENDING') THEN
    PERFORM private.blueprint_fail('INVITE_ALREADY_PENDING', 'RELOAD');
  END IF;
  INSERT INTO public.group_invites (group_id, invited_user_id, invited_by_user_id, status)
  VALUES (v_group, v_target, v_actor, 'PENDING');
  PERFORM private.crew_audit(v_group, v_actor, 'MEMBER_INVITED', v_target);
  RETURN private.crew_finish(v_actor, p_operation_id, v_request, 'INVITED', v_group);
END;
$$;

CREATE FUNCTION public.revoke_crew_invite_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_invite_id jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_request jsonb := pg_catalog.jsonb_build_object('rpc', 'revoke_crew_invite_v1', 'invite_id', p_invite_id);
  v_replay jsonb := private.crew_begin(v_actor, NULL, p_contract_version, p_operation_id, v_request);
  v_invite uuid := private.blueprint_uuid(p_invite_id);
  v_group uuid;
  v_target uuid;
BEGIN
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  -- An invitation of a foreign crew looks like an unknown one.
  SELECT i.group_id INTO v_group FROM public.group_invites i
  JOIN public.group_members gm ON gm.group_id = i.group_id AND gm.user_id = v_actor
  WHERE i.id = v_invite;
  IF NOT FOUND THEN PERFORM private.blueprint_fail('INVITE_NOT_PENDING', 'RELOAD'); END IF;
  PERFORM private.crew_require_admin(v_group, v_actor);
  UPDATE public.group_invites i SET status = 'REVOKED', responded_at = pg_catalog.clock_timestamp()
  WHERE i.id = v_invite AND i.status = 'PENDING' RETURNING i.invited_user_id INTO v_target;
  IF NOT FOUND THEN PERFORM private.blueprint_fail('INVITE_NOT_PENDING', 'RELOAD'); END IF;
  PERFORM private.crew_audit(v_group, v_actor, 'INVITE_REVOKED', v_target);
  RETURN private.crew_finish(v_actor, p_operation_id, v_request, 'REVOKED', v_group);
END;
$$;

-- Accepting makes the account a MEMBER and lets exactly the chosen own players
-- join, all in this transaction. At least one player has to be chosen.
CREATE FUNCTION public.respond_crew_invite_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_invite_id jsonb DEFAULT NULL,
  p_accept jsonb DEFAULT NULL, p_game_account_ids jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_request jsonb := pg_catalog.jsonb_build_object('rpc', 'respond_crew_invite_v1', 'invite_id', p_invite_id,
    'accept', p_accept, 'players', p_game_account_ids);
  v_replay jsonb := private.crew_begin(v_actor, NULL, p_contract_version, p_operation_id, v_request);
  v_invite uuid := private.blueprint_uuid(p_invite_id);
  v_group uuid;
  v_archived timestamptz;
  v_inviter uuid;
  v_player jsonb;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  IF pg_catalog.jsonb_typeof(p_accept) IS DISTINCT FROM 'boolean'
    OR coalesce(pg_catalog.jsonb_typeof(p_game_account_ids), 'null') NOT IN ('null', 'array') THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;
  SELECT i.group_id INTO v_group FROM public.group_invites i WHERE i.id = v_invite AND i.invited_user_id = v_actor;
  IF NOT FOUND THEN PERFORM private.blueprint_fail('INVITE_NOT_PENDING', 'RELOAD'); END IF;
  SELECT g.archived_at INTO STRICT v_archived FROM public.groups g WHERE g.id = v_group FOR UPDATE;
  UPDATE public.group_invites i
  SET status = CASE WHEN p_accept = 'true'::jsonb THEN 'ACCEPTED' ELSE 'DECLINED' END, responded_at = v_now
  WHERE i.id = v_invite AND i.status = 'PENDING' RETURNING i.invited_by_user_id INTO v_inviter;
  IF NOT FOUND THEN PERFORM private.blueprint_fail('INVITE_NOT_PENDING', 'RELOAD'); END IF;

  IF p_accept = 'false'::jsonb THEN
    PERFORM private.crew_audit(v_group, v_actor, 'INVITE_DECLINED', v_actor);
    RETURN private.crew_finish(v_actor, p_operation_id, v_request, 'DECLINED', NULL);
  END IF;

  IF v_archived IS NOT NULL THEN PERFORM private.blueprint_fail('CREW_ARCHIVED', 'RELOAD'); END IF;
  IF coalesce(pg_catalog.jsonb_typeof(p_game_account_ids), 'null') = 'null'
    OR pg_catalog.jsonb_array_length(p_game_account_ids) = 0 THEN
    PERFORM private.blueprint_fail('PLAYER_REQUIRED', 'NONE');
  END IF;
  INSERT INTO public.group_members (group_id, user_id, role, invited_by_user_id)
  VALUES (v_group, v_actor, 'MEMBER', v_inviter) ON CONFLICT DO NOTHING;
  FOR v_player IN SELECT DISTINCT e FROM pg_catalog.jsonb_array_elements(p_game_account_ids) e LOOP
    PERFORM private.blueprint_own_player(v_actor, private.blueprint_uuid(v_player));
    INSERT INTO public.player_group_memberships (group_id, game_account_id, user_id, joined_at)
    VALUES (v_group, private.blueprint_uuid(v_player), v_actor, v_now) ON CONFLICT DO NOTHING;
  END LOOP;
  UPDATE public.blueprint_accounts a SET revision = a.revision + 1 WHERE a.user_id = v_actor;
  PERFORM private.crew_ensure_active(v_actor, v_group);
  PERFORM private.crew_audit(v_group, v_actor, 'INVITE_ACCEPTED', v_actor);
  RETURN private.crew_finish(v_actor, p_operation_id, v_request, 'ACCEPTED', v_group);
END;
$$;

-- MEMBER and ADMIN only. OWNER is given by transfer_crew_ownership_v1 alone.
CREATE FUNCTION public.change_crew_role_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_group_id jsonb DEFAULT NULL,
  p_nickname jsonb DEFAULT NULL, p_role jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_target uuid := private.crew_user(p_nickname);
  v_request jsonb := pg_catalog.jsonb_build_object('rpc', 'change_crew_role_v1', 'group_id', p_group_id,
    'nickname', p_nickname, 'role', p_role);
  v_replay jsonb := private.crew_begin(v_actor, v_target, p_contract_version, p_operation_id, v_request);
  v_group uuid := private.blueprint_uuid(p_group_id);
  v_role text;
  v_from text;
BEGIN
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  IF p_role IS NULL OR p_role NOT IN ('"ADMIN"'::jsonb, '"MEMBER"'::jsonb) THEN
    PERFORM private.blueprint_fail('INVALID_ROLE', 'NONE');
  END IF;
  v_role := private.crew_require_admin(v_group, v_actor);
  IF v_target = v_actor THEN PERFORM private.blueprint_fail('SELF_ROLE_CHANGE_FORBIDDEN', 'NONE'); END IF;
  v_from := private.crew_target_role(v_group, v_target);
  -- The caller is another OWNER then and stays one, so an owner always remains.
  IF v_from = 'OWNER' AND v_role <> 'OWNER' THEN PERFORM private.blueprint_fail('TARGET_IS_OWNER', 'RELOAD'); END IF;
  IF v_from = p_role #>> '{}' THEN
    RETURN private.crew_finish(v_actor, p_operation_id, v_request, 'NO_CHANGE', v_group);
  END IF;
  UPDATE public.group_members gm SET role = p_role #>> '{}' WHERE gm.group_id = v_group AND gm.user_id = v_target;
  PERFORM private.crew_audit(v_group, v_actor, 'ROLE_CHANGED', v_target,
    pg_catalog.jsonb_build_object('from', v_from, 'to', p_role));
  RETURN private.crew_finish(v_actor, p_operation_id, v_request, 'ROLE_CHANGED', v_group);
END;
$$;

-- The previous owner stays in the crew as ADMIN.
CREATE FUNCTION public.transfer_crew_ownership_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL,
  p_group_id jsonb DEFAULT NULL, p_nickname jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_target uuid := private.crew_user(p_nickname);
  v_request jsonb := pg_catalog.jsonb_build_object('rpc', 'transfer_crew_ownership_v1', 'group_id', p_group_id,
    'nickname', p_nickname);
  v_replay jsonb := private.crew_begin(v_actor, v_target, p_contract_version, p_operation_id, v_request);
  v_group uuid := private.blueprint_uuid(p_group_id);
BEGIN
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  IF private.crew_role(v_group, v_actor, true) <> 'OWNER' THEN
    PERFORM private.blueprint_fail('OWNER_REQUIRED', 'RELOAD');
  END IF;
  IF private.crew_target_role(v_group, v_target) = 'OWNER' THEN
    PERFORM private.blueprint_fail('TARGET_ALREADY_OWNER', 'RELOAD');
  END IF;
  UPDATE public.group_members gm SET role = CASE WHEN gm.user_id = v_target THEN 'OWNER' ELSE 'ADMIN' END
  WHERE gm.group_id = v_group AND gm.user_id IN (v_actor, v_target);
  PERFORM private.crew_audit(v_group, v_actor, 'OWNERSHIP_TRANSFERRED', v_target);
  RETURN private.crew_finish(v_actor, p_operation_id, v_request, 'TRANSFERRED', v_group);
END;
$$;

CREATE FUNCTION public.remove_crew_member_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL,
  p_group_id jsonb DEFAULT NULL, p_nickname jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_target uuid := private.crew_user(p_nickname);
  v_request jsonb := pg_catalog.jsonb_build_object('rpc', 'remove_crew_member_v1', 'group_id', p_group_id,
    'nickname', p_nickname);
  v_replay jsonb := private.crew_begin(v_actor, v_target, p_contract_version, p_operation_id, v_request);
  v_group uuid := private.blueprint_uuid(p_group_id);
  v_role text;
  v_target_role text;
BEGIN
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  v_role := private.crew_require_admin(v_group, v_actor);
  IF v_target = v_actor THEN PERFORM private.blueprint_fail('USE_LEAVE_CREW', 'NONE'); END IF;
  v_target_role := private.crew_target_role(v_group, v_target);
  IF v_target_role = 'OWNER' THEN PERFORM private.blueprint_fail('TARGET_IS_OWNER', 'RELOAD'); END IF;
  IF v_target_role = 'ADMIN' AND v_role <> 'OWNER' THEN
    PERFORM private.blueprint_fail('OWNER_REQUIRED', 'RELOAD');
  END IF;
  PERFORM private.crew_end_membership(v_group, v_target);
  PERFORM private.crew_audit(v_group, v_actor, 'MEMBER_REMOVED', v_target);
  RETURN private.crew_finish(v_actor, p_operation_id, v_request, 'REMOVED', v_group);
END;
$$;

CREATE FUNCTION public.leave_crew_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_group_id jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_request jsonb := pg_catalog.jsonb_build_object('rpc', 'leave_crew_v1', 'group_id', p_group_id);
  v_replay jsonb := private.crew_begin(v_actor, NULL, p_contract_version, p_operation_id, v_request);
  v_group uuid := private.blueprint_uuid(p_group_id);
  v_role text;
BEGIN
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  -- An own statement: the next one must see what the lock waited for.
  v_role := private.crew_role(v_group, v_actor, true);
  IF v_role = 'OWNER' AND NOT EXISTS (
    SELECT 1 FROM public.group_members gm
    WHERE gm.group_id = v_group AND gm.role = 'OWNER' AND gm.user_id <> v_actor
  ) THEN
    PERFORM private.blueprint_fail('LAST_OWNER_PROTECTED', 'NONE');
  END IF;
  PERFORM private.crew_end_membership(v_group, v_actor);
  PERFORM private.crew_audit(v_group, v_actor, 'MEMBER_LEFT', v_actor);
  RETURN private.crew_finish(v_actor, p_operation_id, v_request, 'LEFT', v_group);
END;
$$;

-- ---------------------------------------------------------------------------
-- Function privileges: explicit, independent of default privileges
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_function record;
BEGIN
  FOR v_function IN
    SELECT p.oid::regprocedure AS signature, p.pronamespace = 'public'::regnamespace AS is_public
    FROM pg_catalog.pg_proc p
    WHERE (p.pronamespace = 'private'::regnamespace AND p.proname LIKE 'crew\_%')
      OR (p.pronamespace = 'public'::regnamespace AND p.proname IN (
        'get_my_crews_v1', 'get_crew_v1', 'set_my_nickname_v1', 'create_crew_v1', 'update_crew_v1',
        'invite_crew_member_v1', 'revoke_crew_invite_v1', 'respond_crew_invite_v1', 'change_crew_role_v1',
        'transfer_crew_ownership_v1', 'remove_crew_member_v1', 'leave_crew_v1'))
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', v_function.signature);
    IF v_function.is_public THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', v_function.signature);
    END IF;
  END LOOP;
END;
$$;

-- The API reads the changed functions right after the commit.
NOTIFY pgrst, 'reload schema';

COMMIT;
