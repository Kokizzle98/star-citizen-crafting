-- Is this a running session of the desktop client? For the content worker (CONTENT-02).
--
-- Repository migration only. It is not applied to any database by this file's
-- presence; every hosted database needs the approval of
-- docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md.
-- Rules and all answers: CONTENT_SESSION_V1.md. Needs 002.
--
-- It adds one read function. The check itself is private.blueprint_desktop_actor()
-- of 002, unchanged. No data, right or other function changes.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE
  v text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'check_content_session_v1') THEN
    RAISE EXCEPTION 'CONTENT_SESSION_ALREADY_APPLIED';
  END IF;
  SELECT string_agg(f.signature, ', ') INTO v FROM (VALUES
      ('private.blueprint_desktop_actor()'),
      ('private.blueprint_actor(boolean)'),
      ('private.blueprint_session_valid(uuid, uuid, boolean)'),
      ('private.blueprint_fail(text, text, jsonb)')
    ) AS f(signature)
  WHERE to_regprocedure(f.signature) IS NULL;
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'CONTENT_SESSION_PRECONDITION_FAILED: missing %', v;
  END IF;
END;
$$;

-- It answers true or fails; there is no false that a caller could overlook. No
-- parameters: a request that names a user, player or session finds no function.
CREATE FUNCTION public.check_content_session_v1() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.blueprint_desktop_actor();
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.check_content_session_v1() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_content_session_v1() TO authenticated;

-- The API finds the new function right after the commit.
NOTIFY pgrst, 'reload schema';

COMMIT;
