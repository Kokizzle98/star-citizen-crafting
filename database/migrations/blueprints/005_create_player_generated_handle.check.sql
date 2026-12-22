-- Reads only: is create_player_v1 the one of 002, the corrected one or another?
-- For the time before and after 005 and for its way back. Answer in `state`:
--   BEFORE_005    005 can be applied
--   AFTER_005     005 is applied
--   UNCLEAR       stop, nothing in this folder fits; the other columns say why
-- `other_generated` lists further generated columns in public. None is expected: a
-- function that writes a value into one of them would fail in the same way.

BEGIN TRANSACTION READ ONLY;
SET LOCAL search_path = '';

SELECT
  CASE WHEN c.type IS DISTINCT FROM 'text' OR c.generated IS DISTINCT FROM 's' OR c.expression IS DISTINCT FROM 'lower(btrim(handle))' THEN 'UNCLEAR'
    WHEN NOT f.definer OR f.config IS DISTINCT FROM ARRAY['search_path=""'] OR f.callers IS DISTINCT FROM ARRAY['authenticated'] THEN 'UNCLEAR'
    WHEN f.source = '63fe487896f5ed17f8027b51b96774b9' THEN 'BEFORE_005'
    WHEN f.source = '4852ef34394ddd2298069cfbb4d7db81' THEN 'AFTER_005'
    ELSE 'UNCLEAR' END AS state,
  c.type, c.generated, c.expression, f.source, f.owner, f.definer, f.config, f.callers,
  (SELECT pg_catalog.array_agg(t.relname || '.' || a.attname ORDER BY t.relname, a.attname)
    FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class t ON t.oid = a.attrelid
    WHERE t.relnamespace = 'public'::regnamespace AND t.relkind IN ('r', 'p') AND a.attgenerated <> '' AND NOT a.attisdropped
      AND (t.relname, a.attname) <> ('game_accounts', 'normalized_handle')) AS other_generated
FROM (SELECT 1) one
LEFT JOIN (
  SELECT pg_catalog.format_type(a.atttypid, a.atttypmod) AS type, a.attgenerated::text AS generated, pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS expression
  FROM pg_catalog.pg_attribute a LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE a.attrelid = 'public.game_accounts'::regclass AND a.attname = 'normalized_handle' AND NOT a.attisdropped
) c ON true
LEFT JOIN (
  SELECT pg_catalog.md5(p.prosrc) AS source, p.proowner::regrole AS owner, p.prosecdef AS definer, p.proconfig AS config,
    ARRAY(SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END
      FROM pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) x
      WHERE x.grantee <> p.proowner ORDER BY 1) AS callers
  FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.create_player_v1(jsonb,jsonb,jsonb)')
) f ON true;

ROLLBACK;
