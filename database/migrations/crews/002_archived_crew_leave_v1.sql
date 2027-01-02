-- Leaving an archived crew.
--
-- Repository migration only. It is not applied to any database by this file's
-- presence; every hosted database needs the approval of
-- docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md. Rules: README.md. Needs 001.
--
-- A member may end the own membership in an archived crew. Every other limit of
-- an archived crew stays, and nobody is removed automatically.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regprocedure('public.leave_crew_v1(jsonb, jsonb, jsonb)') IS NULL
    OR to_regprocedure('private.crew_ensure_active(uuid, uuid)') IS NULL THEN
    RAISE EXCEPTION 'ARCHIVED_CREW_LEAVE_PRECONDITION_FAILED: crews/001 is missing';
  END IF;
END;
$$;

-- Own memberships in archived crews: only what is needed to leave. Separate from
-- get_my_crews_v1, so that no page takes an archived crew for a usable one.
CREATE FUNCTION public.get_my_archived_crews_v1(p_contract_version jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
BEGIN
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  RETURN pg_catalog.jsonb_build_object('contract_version', 1, 'crews', coalesce((
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'group_id', g.id, 'name', g.name, 'role', gm.role,
        'last_owner', gm.role = 'OWNER' AND NOT EXISTS (SELECT 1 FROM public.group_members o
          WHERE o.group_id = g.id AND o.role = 'OWNER' AND o.user_id <> v_actor),
        'players', coalesce((
          SELECT pg_catalog.jsonb_agg(ga.handle ORDER BY ga.created_at, ga.id)
          FROM public.player_group_memberships m
          JOIN public.game_accounts ga ON ga.id = m.game_account_id AND ga.revoked_at IS NULL
          WHERE m.group_id = g.id AND m.user_id = v_actor), '[]'::jsonb))
      ORDER BY gm.joined_at, g.id)
    FROM public.group_members gm JOIN public.groups g ON g.id = gm.group_id AND g.archived_at IS NOT NULL
    WHERE gm.user_id = v_actor), '[]'::jsonb));
END;
$$;

-- Replaces the function of 001. New: an archived crew is no obstacle, and the
-- active crew is only touched when it is the one that is left.
CREATE OR REPLACE FUNCTION public.leave_crew_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_group_id jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_request jsonb := pg_catalog.jsonb_build_object('rpc', 'leave_crew_v1', 'group_id', p_group_id);
  v_replay jsonb := private.crew_begin(v_actor, NULL, p_contract_version, p_operation_id, v_request);
  v_group uuid := private.blueprint_uuid(p_group_id);
  v_role text;
  v_was_active boolean;
BEGIN
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  -- An own statement: the next one must see what the lock waited for.
  PERFORM 1 FROM public.groups g WHERE g.id = v_group FOR UPDATE;
  SELECT gm.role INTO v_role FROM public.group_members gm WHERE gm.group_id = v_group AND gm.user_id = v_actor;
  IF NOT FOUND THEN PERFORM private.blueprint_fail('NOT_A_CREW_MEMBER', 'RELOAD'); END IF;
  IF v_role = 'OWNER' AND NOT EXISTS (
    SELECT 1 FROM public.group_members gm
    WHERE gm.group_id = v_group AND gm.role = 'OWNER' AND gm.user_id <> v_actor
  ) THEN
    PERFORM private.blueprint_fail('LAST_OWNER_PROTECTED', 'NONE');
  END IF;

  v_was_active := EXISTS (
    SELECT 1 FROM public.user_settings us WHERE us.user_id = v_actor AND us.active_group_id = v_group);
  -- The own players leave this crew through the foreign key of
  -- player_group_memberships; blueprints and other crews stay.
  DELETE FROM public.group_members gm WHERE gm.group_id = v_group AND gm.user_id = v_actor;
  UPDATE public.blueprint_accounts a SET revision = a.revision + 1 WHERE a.user_id = v_actor;
  IF v_was_active THEN PERFORM private.crew_ensure_active(v_actor, NULL); END IF;
  PERFORM private.crew_audit(v_group, v_actor, 'MEMBER_LEFT', v_actor);
  RETURN private.crew_finish(v_actor, p_operation_id, v_request, 'LEFT', v_group);
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_archived_crews_v1(jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_archived_crews_v1(jsonb) TO authenticated;

-- The API reads the changed functions right after the commit.
NOTIFY pgrst, 'reload schema';

COMMIT;
