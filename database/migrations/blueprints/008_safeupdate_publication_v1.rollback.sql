-- Way back from 008_safeupdate_publication_v1.sql, at any time. Not a migration
-- step; running it on a hosted database needs its own approval.
--
-- Puts the six functions of 004, 006 and 007 back. No data changes: catalog,
-- Fabricator documents, publications, ownership, pins, counter and releases
-- stay. Afterwards the publication fails again where safeupdate is loaded.
--
-- 008 goes back before 007, 006 and 004. If one of them went first, its
-- functions are gone or already replaced; they are left alone, and this script
-- only cleans up.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE
  f record;
  v_source text;
BEGIN
  IF to_regclass('private.blueprint_before_008') IS NULL THEN
    RAISE EXCEPTION 'BLUEPRINT_SAFEUPDATE_ROLLBACK_REFUSED: 008 is not applied';
  END IF;
  FOR f IN SELECT s.signature, s.old, s.new, b.statement FROM (VALUES
      ('private.blueprint_count_dataset()', 'd2099b42e28f01ae28f7adb159683623', '9a5d2a63461e05bca333e139b7e596e5'),
      ('private.blueprint_window_open(text, timestamptz, text, timestamptz)', '3181a812d69aa91b209d165cc3d5bddf', '987e653831a8a39797c2fecd5f3e1911'),
      ('private.blueprint_window_close()', '54bafc5fe435c943f1876fb3301e623b', '0dce28da413cfbb15eb8c922a2253b02'),
      ('private.scmdb_publisher_set(text, text)', '9a0683a75d41c1aaf5c468e5099e87a0', '44e9a6412cad882901af31c238f7d9e0'),
      ('private.scmdb_activate(jsonb)', 'fbad5ccaad9e27611b06ba43d2d861e8', '1c083083a6d9558b7187d1343598a92a'),
      ('private.blueprint_catalog_changed()', '912b8c8454e91f078edb2cc420117bd0', '6095c1c8439a9a6e3eeff89bf5e5fdfc')
    ) AS s(signature, old, new) JOIN private.blueprint_before_008 b USING (signature)
  LOOP
    SELECT pg_catalog.md5(pg_catalog.replace(p.prosrc, E'\r', '')) INTO v_source
    FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(f.signature);
    CONTINUE WHEN v_source IS NULL OR v_source = f.old;
    -- Anything else means a later migration builds on it.
    IF v_source <> f.new THEN
      RAISE EXCEPTION 'BLUEPRINT_SAFEUPDATE_ROLLBACK_REFUSED: changed after 008: %', f.signature;
    END IF;
    EXECUTE f.statement;
  END LOOP;
END;
$$;

DROP TABLE private.blueprint_before_008;

COMMIT;
