-- Way back of 009, at any time and before that of 007. No data changes. The
-- desktop finds the function missing and keeps to its previous comparison of versions.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regprocedure('public.get_blueprint_index_v1(jsonb, jsonb)') IS NULL THEN
    RAISE EXCEPTION 'BLUEPRINT_INDEX_ROLLBACK_REFUSED: 009 is not applied';
  END IF;
END;
$$;

DROP FUNCTION public.get_blueprint_index_v1(jsonb, jsonb);

NOTIFY pgrst, 'reload schema';

COMMIT;
