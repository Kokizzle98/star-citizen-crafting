-- Way back from 004_blueprint_sync_window_v1.sql, only while no release was ever
-- entered. Not a migration step; running it on a hosted database needs its own
-- approval. When it may be used and what to do otherwise: README.md.
--
-- Puts the functions of 002 back and removes counter and release. Without 004
-- nothing would hold the automatic takeover back any more, so prepare and commit
-- stay closed for the application until 004 is applied again. Everything else
-- stays: players, blueprints, the switch of each account, stored answers.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regclass('private.blueprint_before_004') IS NULL THEN
    RAISE EXCEPTION 'BLUEPRINT_WINDOW_ROLLBACK_REFUSED: 004 is not applied';
  END IF;
END;
$$;

-- Every commit, switch, catalog change and release takes one of these first.
LOCK TABLE public.blueprint_accounts, public.scmdb_blueprint_datasets, private.blueprint_release_counter,
  private.blueprint_release_windows, public.blueprint_read_pins IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  v text;
  v_own text[] := ARRAY['blueprint_count_switch', 'blueprint_count_dataset', 'blueprint_release_generation',
    'blueprint_current_window', 'blueprint_window_status', 'blueprint_sync_fields', 'blueprint_window_open',
    'blueprint_window_extend', 'blueprint_window_close'];
BEGIN
  -- The rows are the only record of what was open and when, and a counter that
  -- starts again at 0 could repeat a value a client already knows.
  IF EXISTS (SELECT 1 FROM private.blueprint_release_windows) THEN
    RAISE EXCEPTION 'BLUEPRINT_WINDOW_ROLLBACK_REFUSED: a release was entered';
  END IF;
  SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY 1) INTO v FROM pg_proc p
  WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace)
    AND p.prosrc ~ ('\m(sync_generation|blueprint_release_windows|blueprint_release_counter|' || array_to_string(v_own, '|') || ')\M')
    AND p.proname <> ALL (v_own)
    AND p.proname NOT IN ('get_blueprint_state_v1', 'prepare_blueprint_sync_v1', 'commit_blueprint_import_v1');
  IF v IS NOT NULL THEN RAISE EXCEPTION 'BLUEPRINT_WINDOW_ROLLBACK_REFUSED: used by %', v; END IF;

  DROP TRIGGER scmdb_blueprint_datasets_count_active ON public.scmdb_blueprint_datasets;
  DROP TRIGGER blueprint_accounts_count_switch ON public.blueprint_accounts;
  FOR v IN SELECT b.statement FROM private.blueprint_before_004 b ORDER BY b.position LOOP EXECUTE v; END LOOP;
  REVOKE ALL ON FUNCTION public.prepare_blueprint_sync_v1(jsonb),
    public.commit_blueprint_import_v1(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;
  FOR v IN SELECT p.oid::regprocedure FROM pg_proc p
    WHERE p.pronamespace = 'private'::regnamespace AND p.proname = ANY (v_own) LOOP
    EXECUTE format('DROP FUNCTION %s', v);
  END LOOP;
END;
$$;

DROP TABLE private.blueprint_release_windows, private.blueprint_release_counter, private.blueprint_before_004;
ALTER TABLE public.blueprint_read_pins DROP COLUMN sync_generation, DROP COLUMN window_id;
ALTER TABLE public.blueprint_accounts DROP COLUMN sync_generation;

-- The API reads the changed functions right after the commit.
NOTIFY pgrst, 'reload schema';

COMMIT;
