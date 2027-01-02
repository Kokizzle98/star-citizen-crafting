-- Step 1 of the complete way back after the first catalog reference or publication:
-- puts their history out of reach of way-back.sql. Not a migration. See README.md,
-- "After the first catalog reference or publication".
--
-- Runs after 013_catalog_reference_v1.rollback.sql, alone in ONE transaction. It deletes
-- nothing: the two tables 013 left behind move, with every row and number, into the
-- schema vector_catalog_history, which no role of the application can read. The rows of
-- the publications and the newest source are copied there. Without anything else the
-- database is then the one the package left, and the status file can judge it again.
-- history-return.sql moves the tables back.

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';
SET LOCAL client_min_messages = 'warning';
-- A policy that would hide rows must raise an error instead.
SET LOCAL row_security = off;
-- Times inside kept rows are written the same way in every session.
SET LOCAL TimeZone = 'UTC';

DO $$
DECLARE
  v_table text;
  v_found boolean;
BEGIN
  IF coalesce(current_setting('vector.package_target', true), '') <> 'PRODUCTION'
    OR coalesce(current_setting('vector.package_write_pause', true), '') <> 'CONFIRMED'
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
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace) AND p.proname LIKE '%catalog_reference%') THEN
    RAISE EXCEPTION 'WAY_BACK_REFUSED: take 013 back first';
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

  CREATE SCHEMA IF NOT EXISTS vector_catalog_history;
  REVOKE ALL ON SCHEMA vector_catalog_history FROM PUBLIC, anon, authenticated, service_role;
  CREATE TABLE IF NOT EXISTS vector_catalog_history.kept_rows (
    kept_at timestamptz NOT NULL DEFAULT clock_timestamp(), source text NOT NULL, entry jsonb NOT NULL);
  ALTER TABLE vector_catalog_history.kept_rows ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON vector_catalog_history.kept_rows FROM PUBLIC, anon, authenticated, service_role;
  INSERT INTO vector_catalog_history.kept_rows (source, entry)
    SELECT q.source, q.entry FROM (
      SELECT 'private.scmdb_publications' AS source, to_jsonb(p) AS entry FROM private.scmdb_publications p
      UNION ALL SELECT 'private.scmdb_source_head', to_jsonb(h) FROM private.scmdb_source_head h
    ) q WHERE NOT EXISTS (SELECT 1 FROM vector_catalog_history.kept_rows k WHERE k.source = q.source AND k.entry = q.entry);

  -- Not there when 013 was never applied or never held a reference. Never over an older history.
  IF to_regclass('private.catalog_references') IS NOT NULL THEN
    ALTER TABLE private.catalog_references SET SCHEMA vector_catalog_history;
    ALTER TABLE private.catalog_source_head SET SCHEMA vector_catalog_history;
  END IF;
END;
$$;
