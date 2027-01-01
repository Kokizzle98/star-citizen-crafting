-- Way back of catalog_reference_v1.sql, at any time and before those of 008, 007 and 006. The active
-- catalog, its publications and everything of the players stay. The public answer
-- ends, so the desktop keeps the catalog it has.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regclass('private.catalog_references') IS NULL THEN
    RAISE EXCEPTION 'CATALOG_REFERENCE_ROLLBACK_REFUSED: it is not applied';
  END IF;
END;
$$;

DROP TRIGGER catalog_reference_follows ON private.scmdb_publications;
DROP FUNCTION private.catalog_reference_follow();
DROP FUNCTION public.withdraw_catalog_reference_v1(bigint, uuid, text);
DROP FUNCTION public.publish_catalog_reference_v1(text, text, text, timestamptz, text[], uuid, boolean, jsonb, text[]);
DROP FUNCTION public.get_catalog_reference_v1();
DROP FUNCTION private.catalog_reference_activate(jsonb, uuid, bigint, boolean);
DROP FUNCTION private.catalog_reference_current();
DROP FUNCTION private.catalog_reference_valid(jsonb);
DROP TABLE private.catalog_references;
DROP TABLE private.catalog_source_head;

NOTIFY pgrst, 'reload schema';

COMMIT;
