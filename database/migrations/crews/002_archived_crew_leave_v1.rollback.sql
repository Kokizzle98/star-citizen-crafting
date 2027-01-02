-- Way back from 002_archived_crew_leave_v1.sql. Possible at any time. Not a
-- migration step; running it on a hosted database needs its own approval.
--
-- Puts leave_crew_v1 of 001 back, so an archived crew can no longer be left, and
-- removes the list of archived crews. No row is changed: a membership that was
-- ended stays ended. The web then says that archived crews could not be loaded.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regprocedure('public.get_my_archived_crews_v1(jsonb)') IS NULL THEN
    RAISE EXCEPTION 'ARCHIVED_CREW_LEAVE_ROLLBACK_REFUSED: 002 is not applied';
  END IF;
END;
$$;

DROP FUNCTION public.get_my_archived_crews_v1(jsonb);

-- Unchanged copy from 001; the test compares both.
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

-- The API reads the changed functions right after the commit.
NOTIFY pgrst, 'reload schema';

COMMIT;
