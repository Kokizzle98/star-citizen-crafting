-- Reads only: does the database stand before or after 008? For the time before and
-- after it and for its way back. Answer in `state`:
--   BEFORE_008   008 can be applied
--   AFTER_008    008 is applied
--   UNCLEAR      stop; the other columns say why
-- `functions` names every function that is missing or neither the old nor the new
-- one, or whose rights differ. 007_live_hotfix_sources_v1.check.sql stays valid
-- and answers AFTER_007 before and after 008.

BEGIN TRANSACTION READ ONLY;
SET LOCAL search_path = '';

SELECT
  CASE WHEN f.functions IS NOT NULL THEN 'UNCLEAR'
    WHEN f.before AND NOT t.saved THEN 'BEFORE_008'
    WHEN f.after AND t.saved THEN 'AFTER_008'
    ELSE 'UNCLEAR' END AS state,
  f.before AS all_old, f.after AS all_new, t.saved AS table_of_008, f.functions
FROM (
  SELECT bool_and(x.md5 IS NOT DISTINCT FROM x.old) AS before, bool_and(x.md5 IS NOT DISTINCT FROM x.new) AS after,
    string_agg(x.signature, ', ' ORDER BY x.signature) FILTER (WHERE x.md5 IS NULL OR x.md5 NOT IN (x.old, x.new)
      OR x.definer <> x.trigger OR x.config IS DISTINCT FROM ARRAY['search_path=""'] OR x.callers > 0) AS functions
  FROM (
    SELECT s.signature, s.old, s.new, pg_catalog.md5(pg_catalog.replace(p.prosrc, E'\r', '')) AS md5, p.prosecdef AS definer,
      p.prorettype = 'pg_catalog.trigger'::pg_catalog.regtype AS trigger, p.proconfig AS config,
      (SELECT count(*) FROM pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
        WHERE a.grantee <> p.proowner) AS callers
    FROM (VALUES
      ('private.blueprint_count_dataset()', 'd2099b42e28f01ae28f7adb159683623', '9a5d2a63461e05bca333e139b7e596e5'),
      ('private.blueprint_window_open(text, timestamptz, text, timestamptz)', '3181a812d69aa91b209d165cc3d5bddf', '987e653831a8a39797c2fecd5f3e1911'),
      ('private.blueprint_window_close()', '54bafc5fe435c943f1876fb3301e623b', '0dce28da413cfbb15eb8c922a2253b02'),
      ('private.scmdb_publisher_set(text, text)', '9a0683a75d41c1aaf5c468e5099e87a0', '44e9a6412cad882901af31c238f7d9e0'),
      ('private.scmdb_activate(jsonb)', 'fbad5ccaad9e27611b06ba43d2d861e8', '1c083083a6d9558b7187d1343598a92a'),
      ('private.blueprint_catalog_changed()', '912b8c8454e91f078edb2cc420117bd0', '6095c1c8439a9a6e3eeff89bf5e5fdfc')
    ) AS s(signature, old, new)
    LEFT JOIN pg_catalog.pg_proc p ON p.oid = pg_catalog.to_regprocedure(s.signature)
  ) x
) f
CROSS JOIN (SELECT pg_catalog.to_regclass('private.blueprint_before_008') IS NOT NULL AS saved) t;

ROLLBACK;
