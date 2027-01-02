-- Step 2 of the complete way back, only after a real catalog publication: stands before
-- way-back.sql in the transaction README.md describes, published-after.sql after the
-- backup. Not a migration.
--
-- A publication changes the catalog itself, so the status file cannot say NEW any more
-- and way-back.sql alone refuses. This file proves that nothing but the publication was
-- written: the tables of users are empty, and every previous table except the four of
-- the catalog is set aside and compared with the backup by published-after.sql. The
-- rows of the publications go only if history-keep.sql has kept each of them.

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '120s';
SET LOCAL client_min_messages = 'warning';
-- A policy that would hide rows must raise an error instead.
SET LOCAL row_security = off;
-- Times inside kept rows are written the same way in every session.
SET LOCAL TimeZone = 'UTC';

DO $$
DECLARE
  v_table text;
  v_found boolean;
  v_number integer := 0;
BEGIN
  IF coalesce(current_setting('vector.package_target', true), '') <> 'PRODUCTION'
    OR coalesce(current_setting('vector.package_write_pause', true), '') <> 'CONFIRMED'
    OR coalesce(current_setting('vector.package_way_back', true), '') <> 'BACKUP_FOLLOWS'
    OR current_setting('vector.package_database', true) IS DISTINCT FROM current_database()
    OR current_setting('vector.package_system', true) IS DISTINCT FROM (SELECT s.system_identifier::text FROM pg_control_system() s) THEN
    RAISE EXCEPTION 'WAY_BACK_REFUSED: BINDING';
  END IF;
  -- The clock of now, not that of BEGIN. Without a limit it is refused as well.
  IF (isfinite(current_setting('vector.package_pause_until', true)::timestamptz)
    AND clock_timestamp() < current_setting('vector.package_pause_until', true)::timestamptz) IS NOT TRUE THEN
    RAISE EXCEPTION 'WAY_BACK_REFUSED: WRITE PAUSE ENDED';
  END IF;
  IF to_regclass('private.scmdb_publications') IS NULL THEN RAISE EXCEPTION 'WAY_BACK_REFUSED: the package is not applied'; END IF;
  IF to_regclass('vector_catalog_history.kept_rows') IS NULL OR to_regclass('private.catalog_references') IS NOT NULL THEN
    RAISE EXCEPTION 'WAY_BACK_REFUSED: run history-keep.sql first';
  END IF;
  -- >>> written by users (the same text in history-keep.sql and published-before.sql)
  FOR v_table IN SELECT format('%I.%I', n.nspname, c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'private') AND c.relkind IN ('r', 'p') ORDER BY c.oid LOOP
    EXECUTE format('LOCK TABLE %s IN ACCESS EXCLUSIVE MODE', v_table);
  END LOOP;
  -- New tables that only users, or the release of a takeover for them, write. All are empty after the package.
  FOREACH v_table IN ARRAY ARRAY['private.blueprint_desktop_client', 'private.blueprint_release_windows', 'private.player_verification_pause',
    'private.player_verification_reviewers', 'public.blueprint_accounts', 'public.blueprint_events', 'public.blueprint_operations',
    'public.blueprint_read_pins', 'public.player_blueprint_states', 'public.player_group_memberships',
    'public.player_verification_dispute_parties', 'public.player_verification_disputes', 'public.player_verification_events',
    'public.player_verification_requests'] LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s)', v_table) INTO v_found;
    IF v_found THEN RAISE EXCEPTION 'WAY_BACK_REFUSED: new rows in %', v_table; END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.inventory i WHERE i.game_account_id IS NOT NULL OR NOT i.is_private OR i.revision <> 1) THEN
    RAISE EXCEPTION 'WAY_BACK_REFUSED: lots of players exist';
  END IF;
  -- <<< written by users

  IF NOT EXISTS (SELECT 1 FROM private.scmdb_publications) THEN
    RAISE EXCEPTION 'WAY_BACK_REFUSED: no publication, use way-back.sql alone';
  END IF;
  IF EXISTS (SELECT 1 FROM private.scmdb_publications p WHERE NOT EXISTS (SELECT 1 FROM vector_catalog_history.kept_rows k
    WHERE k.source = 'private.scmdb_publications' AND k.entry = to_jsonb(p))) THEN
    RAISE EXCEPTION 'WAY_BACK_REFUSED: a publication is not kept, run history-keep.sql again';
  END IF;

  CREATE TEMP TABLE vector_set_aside (name text PRIMARY KEY, copy text NOT NULL) ON COMMIT DROP;
  FOR v_table IN SELECT format('%I.%I', n.nspname, c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'private') AND c.relkind IN ('r', 'p')
      AND format('%I.%I', n.nspname, c.relname) <> ALL (ARRAY['public.scmdb_blueprint_datasets', 'public.scmdb_blueprint_catalog', 'public.scmdb_blueprint_reward_sources', 'public.blueprints']) ORDER BY c.oid LOOP
    v_number := v_number + 1;
    EXECUTE format('CREATE TEMP TABLE vector_set_aside_%s ON COMMIT DROP AS TABLE ONLY %s', v_number, v_table);
    INSERT INTO pg_temp.vector_set_aside VALUES (v_table, 'pg_temp.vector_set_aside_' || v_number);
  END LOOP;

  DELETE FROM private.scmdb_publications WHERE id IS NOT NULL;
END;
$$;
