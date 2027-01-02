-- Moves the history of history-keep.sql back: after the package was applied again and
-- before 013, or when the way back is not continued. Alone in ONE transaction. Not a
-- migration. 013 then finds its tables, and its numbers go on. References of catalogs
-- that are gone stay as history and are never answered again.

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';
SET LOCAL client_min_messages = 'warning';
-- A policy that would hide rows must raise an error instead.
SET LOCAL row_security = off;
-- Times inside kept rows are written the same way in every session.
SET LOCAL TimeZone = 'UTC';

DO $$
BEGIN
  IF coalesce(current_setting('vector.package_target', true), '') <> 'PRODUCTION'
    OR coalesce(current_setting('vector.package_write_pause', true), '') <> 'CONFIRMED'
    OR current_setting('vector.package_database', true) IS DISTINCT FROM current_database()
    OR current_setting('vector.package_system', true) IS DISTINCT FROM (SELECT s.system_identifier::text FROM pg_control_system() s) THEN
    RAISE EXCEPTION 'HISTORY_RETURN_REFUSED: BINDING';
  END IF;
  -- The clock of now, not that of BEGIN. Without a limit it is refused as well.
  IF (isfinite(current_setting('vector.package_pause_until', true)::timestamptz)
    AND clock_timestamp() < current_setting('vector.package_pause_until', true)::timestamptz) IS NOT TRUE THEN
    RAISE EXCEPTION 'HISTORY_RETURN_REFUSED: WRITE PAUSE ENDED';
  END IF;
  IF to_regclass('private.scmdb_publications') IS NULL THEN RAISE EXCEPTION 'HISTORY_RETURN_REFUSED: the package is not applied'; END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace) AND p.proname LIKE '%catalog_reference%') THEN
    RAISE EXCEPTION 'HISTORY_RETURN_REFUSED: 013 is applied already, take it back first';
  END IF;
  IF to_regclass('vector_catalog_history.catalog_references') IS NULL THEN RAISE EXCEPTION 'HISTORY_RETURN_REFUSED: nothing is kept'; END IF;
  ALTER TABLE vector_catalog_history.catalog_references SET SCHEMA private;
  ALTER TABLE vector_catalog_history.catalog_source_head SET SCHEMA private;
END;
$$;
