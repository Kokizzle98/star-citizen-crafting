-- Way back from 007_live_hotfix_sources_v1.sql, at any time. Not a migration
-- step; running it on a hosted database needs its own approval.
--
-- Afterwards only LIVE finds are taken over, as with 004. Nothing that was stored
-- changes: a HOTFIX entry stays owned and keeps its origin, it is never renamed
-- to LIVE. While such an entry exists, the table rule keeps allowing both values;
-- the functions no longer write the second one. 007 can be applied again.
-- 007 goes back before 004.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regclass('private.blueprint_before_007') IS NULL THEN
    RAISE EXCEPTION 'BLUEPRINT_HOTFIX_ROLLBACK_REFUSED: 007 is not applied';
  END IF;
  -- Anything else means a later migration builds on them.
  IF EXISTS (SELECT 1 FROM (VALUES
      ('private.blueprint_sync_fields(bigint, private.blueprint_release_windows, timestamptz)', '366bd8e351765475fbdf9daa50140202'),
      ('public.prepare_blueprint_sync_v1(jsonb)', 'e777ac39bf5c410a3a94a3b1c9eb4441'),
      ('public.commit_blueprint_import_v1(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb)', 'bf58d95bd2b47f4d22ff329d7bf9f114')
    ) AS f(signature, source)
    LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(f.signature)
    WHERE p.oid IS NULL OR pg_catalog.md5(pg_catalog.replace(p.prosrc, E'\r', '')) <> f.source) THEN
    RAISE EXCEPTION 'BLUEPRINT_HOTFIX_ROLLBACK_REFUSED: a function was changed after 007';
  END IF;
END;
$$;

-- Every commit and prepare takes the first of these first, so none is halfway.
-- One that still waits here finds its helper functions gone and ends without a change.
LOCK TABLE public.blueprint_accounts, public.blueprint_read_pins, public.player_blueprint_states IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  v text;
BEGIN
  FOR v IN SELECT b.statement FROM private.blueprint_before_007 b ORDER BY b.position LOOP EXECUTE v; END LOOP;
  IF NOT EXISTS (SELECT 1 FROM public.player_blueprint_states s WHERE s.technical_source = 'GAME_LOG_HOTFIX') THEN
    ALTER TABLE public.player_blueprint_states
      DROP CONSTRAINT player_blueprint_states_source_check,
      ADD CONSTRAINT player_blueprint_states_source_check CHECK (
        (recording_provenance = 'MANUAL' AND technical_source = 'WEB_UI') OR
        (recording_provenance = 'WATCHER' AND technical_source = 'GAME_LOG_LIVE')
      );
  END IF;
END;
$$;

DROP FUNCTION private.blueprint_watcher_sources();
DROP FUNCTION private.blueprint_catalog_revision(public.scmdb_blueprint_datasets);
ALTER TABLE public.blueprint_read_pins DROP COLUMN catalog_revision;
DROP TABLE private.blueprint_before_007;

-- The API reads the changed functions right after the commit.
NOTIFY pgrst, 'reload schema';

COMMIT;
