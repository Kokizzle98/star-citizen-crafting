-- Way back of 013, at any time and before those of 008, 007 and 006. Not a migration
-- step; a hosted database needs its own approval.
--
-- No data goes: the active catalog, its publications, everything of the players, and
-- also the stored references with their numbers stay. Only functions and trigger go.
-- The two tables go as well when they are empty; the database is then exactly as
-- before 013. With rows they stay, closed for every role of the application, and 013
-- can be applied again on top of them: the numbers go on, and a catalog that has not
-- changed in between has its reference back at once.
--
-- The public answer ends, so the desktop keeps the catalog it has. Set the repository
-- variable SCMDB_CATALOG_REFERENCES back first, otherwise the next run stops.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regprocedure('public.get_catalog_reference_v1()') IS NULL OR to_regclass('private.catalog_references') IS NULL
    OR to_regclass('private.catalog_source_head') IS NULL THEN
    RAISE EXCEPTION 'CATALOG_REFERENCE_ROLLBACK_REFUSED: 013 is not applied';
  END IF;
END;
$$;

-- IF EXISTS: the way back of 006, run first by mistake, has taken the trigger along.
DROP TRIGGER IF EXISTS catalog_reference_follows ON private.scmdb_publications;
DROP FUNCTION private.catalog_reference_follow();
DROP FUNCTION public.withdraw_catalog_reference_v1(bigint, uuid, text);
DROP FUNCTION public.publish_catalog_reference_v1(text, text, text, timestamptz, text[], uuid, boolean, jsonb, text[]);
DROP FUNCTION public.get_catalog_reference_v1();
DROP FUNCTION private.catalog_reference_activate(jsonb, uuid, bigint, boolean);
DROP FUNCTION private.catalog_reference_current();
DROP FUNCTION private.catalog_reference_valid(jsonb);

DO $$
BEGIN
  LOCK TABLE private.catalog_references, private.catalog_source_head IN ACCESS EXCLUSIVE MODE;
  IF NOT EXISTS (SELECT 1 FROM private.catalog_references) AND NOT EXISTS (SELECT 1 FROM private.catalog_source_head) THEN
    DROP TABLE private.catalog_references, private.catalog_source_head;
  END IF;
END;
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
