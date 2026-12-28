-- Reads only: does the database stand before or after 009? For the time before and
-- after it and for its way back. Answer in `state`:
--   BEFORE_009   009 can be applied
--   AFTER_009    009 is applied
--   UNCLEAR      stop; the other columns say why
-- The checks of 007 and 008 stay valid and answer the same before and after 009.

BEGIN TRANSACTION READ ONLY;
SET LOCAL search_path = '';

SELECT
  CASE WHEN n.missing IS NOT NULL OR n.named > 1 THEN 'UNCLEAR'
    WHEN n.named = 0 THEN 'BEFORE_009'
    WHEN f.same_source AND f.definer AND f.volatility = 's' AND f.config = ARRAY['search_path=""']
      AND f.callers = ARRAY['authenticated'] THEN 'AFTER_009'
    ELSE 'UNCLEAR' END AS state,
  n.missing AS missing_for_009, n.named AS functions_with_this_name, f.same_source, f.definer, f.volatility, f.config, f.callers
FROM (
  SELECT (SELECT string_agg(s.signature, ', ') FROM (VALUES
      ('private.blueprint_desktop_actor()'),
      ('private.blueprint_integer(jsonb)'),
      ('private.blueprint_require_v1(bigint)'),
      ('private.blueprint_fail(text, text, jsonb)'),
      ('private.blueprint_catalog_revision(public.scmdb_blueprint_datasets)')
    ) AS s(signature) WHERE pg_catalog.to_regprocedure(s.signature) IS NULL) AS missing,
    (SELECT count(*) FROM pg_catalog.pg_proc p
      WHERE p.pronamespace = 'public'::pg_catalog.regnamespace AND p.proname = 'get_blueprint_index_v1') AS named
) n
LEFT JOIN LATERAL (
  SELECT pg_catalog.md5(pg_catalog.replace(p.prosrc, E'\r', '')) = '149b24163f358c2ed0c093957aa5ec86' AS same_source,
    p.prosecdef AS definer, p.provolatile AS volatility, p.proconfig AS config,
    (SELECT pg_catalog.array_agg(coalesce(r.rolname::text, 'PUBLIC') ORDER BY 1)
      FROM pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
      LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
      WHERE a.grantee <> p.proowner) AS callers
  FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure('public.get_blueprint_index_v1(jsonb, jsonb)')
) f ON true;

ROLLBACK;
