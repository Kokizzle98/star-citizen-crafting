-- Way back of 006_live_catalog_publication_v1.sql. Not a migration; a hosted
-- database needs its own approval. Possible at any time: the active catalog,
-- identities, ownership and releases stay as they are. The automatic
-- publication ends, and the Fabricator reads the mirror of the repository again,
-- so it is unavailable while mirror and catalog differ.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regclass('private.scmdb_before_006') IS NULL THEN
    RAISE EXCEPTION 'SCMDB_PUBLICATION_ROLLBACK_REFUSED: 006 is not applied';
  END IF;
  EXECUTE (SELECT statement FROM private.scmdb_before_006);
END;
$$;

DROP FUNCTION public.get_scmdb_live_publication_v1(boolean);
DROP FUNCTION public.publish_scmdb_live_v1(text, text, text, timestamptz, text[], uuid, boolean);
DROP FUNCTION public.restore_scmdb_live_v1(bigint, uuid, text);
DROP FUNCTION private.scmdb_active_publication();
DROP FUNCTION private.scmdb_stored_sha256(uuid);
DROP FUNCTION private.scmdb_source_accept(text[]);
DROP FUNCTION private.scmdb_activate(jsonb);
DROP FUNCTION private.scmdb_content(uuid);
DROP FUNCTION private.scmdb_publication_lock();
DROP FUNCTION private.scmdb_publisher_check();
DROP FUNCTION private.scmdb_publisher_set(text, text);
DROP TABLE private.scmdb_publications;
DROP TABLE private.scmdb_publisher;
DROP TABLE private.scmdb_source_head;
DROP TABLE public.scmdb_fabricator_sources;
DROP TABLE private.scmdb_before_006;

NOTIFY pgrst, 'reload schema';

COMMIT;
