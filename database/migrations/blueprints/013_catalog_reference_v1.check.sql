-- Reads only: does the database stand before or after 013? For the time before and
-- after it and for its way back, on DEVELOP and on PRODUCTION. Answer in `state`:
--   BEFORE_013             013 can be applied
--   AFTER_013              013 is applied, complete and as reviewed
--   BACK_WITH_REFERENCES   013 was taken back, stored references are kept; it can be applied again
--   UNCLEAR                stop; the other columns say why
-- It names structure only, never rows, accounts or keys.

BEGIN TRANSACTION READ ONLY;
SET LOCAL search_path = '';

SELECT
  CASE WHEN c.changed IS NOT NULL OR f.wrong IS NOT NULL OR t.readable THEN 'UNCLEAR'
    WHEN f.named = 0 AND t.tables = 0 AND t.triggers = 0 THEN 'BEFORE_013'
    WHEN t.shape IS DISTINCT FROM '3b431e27ceb27f5c7c90b7e77a7cdae8' THEN 'UNCLEAR'
    WHEN f.named = 0 AND t.tables = 2 AND t.triggers = 0 THEN 'BACK_WITH_REFERENCES'
    WHEN f.named = 7 AND t.tables = 2 AND t.triggers = 1 AND t.trigger_as_reviewed THEN 'AFTER_013'
    ELSE 'UNCLEAR' END AS state,
  c.changed AS changed_functions_of_006_to_008, f.named AS functions, f.wrong AS changed_functions_of_013,
  t.tables, t.shape AS structure, t.readable AS tables_open_for_others, t.triggers, t.trigger_as_reviewed
FROM (
  SELECT string_agg(s.signature, ', ') AS changed FROM (VALUES
      ('private.scmdb_publisher_check()', 'ce927af48a6aaec60b3791c581c02a59'),
      ('private.scmdb_publication_lock()', 'f88c41e1f55c228fa60f2244ef321968'),
      ('private.scmdb_active_publication()', '73987cfa4cdd8428ab3423b666b52a00'),
      ('private.scmdb_activate(jsonb)', '1c083083a6d9558b7187d1343598a92a'),
      ('private.blueprint_catalog_revision(public.scmdb_blueprint_datasets)', '378067825527eb22926e54205ab53197'),
      ('public.publish_scmdb_live_v1(text, text, text, timestamptz, text[], uuid, boolean)', '5289e2d9964891438e4a0f763b36659a'),
      ('public.restore_scmdb_live_v1(bigint, uuid, text)', '3656b0df1d4f893ca0f2b0810922c680')
    ) AS s(signature, source)
  LEFT JOIN pg_catalog.pg_proc p ON p.oid = pg_catalog.to_regprocedure(s.signature)
  WHERE p.oid IS NULL OR pg_catalog.md5(pg_catalog.replace(p.prosrc, E'\r', '')) <> s.source
) c
CROSS JOIN (
  -- Every function with one of the names counts, also one with other parameters. Text, kind of
  -- execution, settings, owner and callers have to be the reviewed ones.
  SELECT count(*) AS named, string_agg(p.oid::pg_catalog.regprocedure::text, ', ') FILTER (WHERE s.source IS NULL
    OR pg_catalog.md5(pg_catalog.replace(p.prosrc, E'\r', '')) <> s.source OR p.prosecdef <> s.definer OR p.provolatile::text <> s.volatility
    OR p.proconfig IS DISTINCT FROM CASE WHEN s.timeout THEN ARRAY['search_path=""', 'statement_timeout=180s'] ELSE ARRAY['search_path=""'] END
    OR p.proowner IS DISTINCT FROM (SELECT o.proowner FROM pg_catalog.pg_proc o WHERE o.oid = pg_catalog.to_regprocedure('private.scmdb_publisher_check()'))
    OR (SELECT string_agg(coalesce(r.rolname::text, 'PUBLIC'), ' ' ORDER BY r.rolname)
      FROM pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
      LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee WHERE a.grantee <> p.proowner)
      IS DISTINCT FROM CASE WHEN p.pronamespace = 'public'::pg_catalog.regnamespace THEN 'anon' END) AS wrong
  FROM pg_catalog.pg_proc p
  LEFT JOIN (VALUES
      ('private.catalog_reference_activate(jsonb, uuid, bigint, boolean)', '093a3f65fd26a64fb57cd8fb5769e329', false, 'v', false),
      ('private.catalog_reference_current()', '0c7f13c58005d9d68cab7d4b0d0cd256', false, 's', false),
      ('private.catalog_reference_follow()', '54fec4aa33e1a38a86cf2ad3bf0089b5', true, 'v', false),
      ('private.catalog_reference_valid(jsonb)', '7a3de18e90364299e61c6e60eb148972', false, 'i', false),
      ('public.get_catalog_reference_v1()', 'adfd426ffd8599974a79711ad5251dec', true, 's', false),
      ('public.publish_catalog_reference_v1(text, text, text, timestamptz, text[], uuid, boolean, jsonb, text[])', 'd14120dab127aca224f76d332bcbb611', true, 'v', true),
      ('public.withdraw_catalog_reference_v1(bigint, uuid, text)', '191b8d8b0fbc352cabf997c29c1b186d', true, 'v', true)
    ) AS s(signature, source, definer, volatility, timeout) ON p.oid = pg_catalog.to_regprocedure(s.signature)
  WHERE p.pronamespace IN ('public'::pg_catalog.regnamespace, 'private'::pg_catalog.regnamespace)
    AND p.proname IN ('catalog_reference_valid', 'catalog_reference_current', 'catalog_reference_activate', 'catalog_reference_follow',
      'get_catalog_reference_v1', 'publish_catalog_reference_v1', 'withdraw_catalog_reference_v1')
) f
CROSS JOIN (
  SELECT (SELECT count(*) FROM pg_catalog.pg_class c WHERE c.relnamespace = 'private'::pg_catalog.regnamespace
      AND c.relname IN ('catalog_references', 'catalog_source_head')) AS tables,
    (SELECT pg_catalog.md5(pg_catalog.string_agg(x.line, E'\n' ORDER BY x.line COLLATE "C")) FROM (
      SELECT pg_catalog.format('%s.%s %s %s %s %s', c.relname, a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull,
        pg_catalog.pg_get_expr(e.adbin, e.adrelid), a.attidentity::text || a.attgenerated::text) AS line
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      LEFT JOIN pg_catalog.pg_attrdef e ON e.adrelid = c.oid AND e.adnum = a.attnum
      WHERE c.relnamespace = 'private'::pg_catalog.regnamespace AND c.relkind = 'r' AND c.relname IN ('catalog_references', 'catalog_source_head')
      UNION ALL
      SELECT pg_catalog.format('%s %s', c.relname, pg_catalog.pg_get_constraintdef(k.oid))
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_constraint k ON k.conrelid = c.oid AND k.contype <> 'n'
      WHERE c.relnamespace = 'private'::pg_catalog.regnamespace AND c.relname IN ('catalog_references', 'catalog_source_head')
      UNION ALL
      SELECT pg_catalog.format('%s %s %s', c.relname, c.relrowsecurity, c.relforcerowsecurity) FROM pg_catalog.pg_class c
      WHERE c.relnamespace = 'private'::pg_catalog.regnamespace AND c.relname IN ('catalog_references', 'catalog_source_head')
      UNION ALL
      SELECT pg_catalog.format('%s %s', t.tgrelid::pg_catalog.regclass, t.tgname) FROM pg_catalog.pg_trigger t
      JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
      WHERE c.relnamespace = 'private'::pg_catalog.regnamespace AND c.relname IN ('catalog_references', 'catalog_source_head')
    ) x) AS shape,
    (SELECT coalesce(bool_or(a.grantee <> c.relowner), false) FROM pg_catalog.pg_class c
      CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) a
      WHERE c.relnamespace = 'private'::pg_catalog.regnamespace AND c.relname IN ('catalog_references', 'catalog_source_head')) AS readable,
    (SELECT count(*) FROM pg_catalog.pg_trigger g WHERE g.tgname = 'catalog_reference_follows') AS triggers,
    (SELECT bool_and(g.tgenabled = 'O' AND g.tgrelid = pg_catalog.to_regclass('private.scmdb_publications')
        AND g.tgfoid = pg_catalog.to_regprocedure('private.catalog_reference_follow()') AND pg_catalog.pg_get_triggerdef(g.oid) =
        'CREATE TRIGGER catalog_reference_follows AFTER UPDATE OF restored_at, returned_at ON private.scmdb_publications FOR EACH ROW EXECUTE FUNCTION private.catalog_reference_follow()')
      FROM pg_catalog.pg_trigger g WHERE g.tgname = 'catalog_reference_follows') AS trigger_as_reviewed
) t;

ROLLBACK;
