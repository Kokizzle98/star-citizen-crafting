-- Way back of 010, at any time and before that of 002. No data changes. The
-- content worker then gets 404 and must keep the account way closed.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regprocedure('public.check_content_session_v1()') IS NULL THEN
    RAISE EXCEPTION 'CONTENT_SESSION_ROLLBACK_REFUSED: 010 is not applied';
  END IF;
END;
$$;

DROP FUNCTION public.check_content_session_v1();

NOTIFY pgrst, 'reload schema';

COMMIT;
