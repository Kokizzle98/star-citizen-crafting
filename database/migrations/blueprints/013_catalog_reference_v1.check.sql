-- Reads only: does the database stand before or after 013? For the time before and
-- after it and for its way back, on DEVELOP and on PRODUCTION. Answer in `state`:
--   BEFORE_013             013 can be applied
--   AFTER_013              013 is applied, complete and as reviewed
--   BACK_WITH_REFERENCES   013 was taken back, stored references are kept; it can be applied again
--   UNCLEAR                stop; the other columns say why
-- UNCLEAR also when anybody but the owner reaches one of the two tables, or would reach them once
-- they exist: `open_to` names the role and the way. That is for the database owner to settle first.
-- It names structure and database roles only, never rows, accounts or keys.

BEGIN TRANSACTION READ ONLY;
SET LOCAL search_path = '';
SET LOCAL quote_all_identifiers = off;

SELECT
  CASE WHEN c.changed IS NOT NULL OR f.wrong IS NOT NULL OR o.open_to IS NOT NULL THEN 'UNCLEAR'
    WHEN f.named = 0 AND t.tables = 0 AND t.triggers = 0 THEN 'BEFORE_013'
    WHEN t.shape IS DISTINCT FROM '3b431e27ceb27f5c7c90b7e77a7cdae8' THEN 'UNCLEAR'
    WHEN f.named = 0 AND t.tables = 2 AND t.triggers = 0 THEN 'BACK_WITH_REFERENCES'
    WHEN f.named = 7 AND t.tables = 2 AND t.triggers = 1 AND t.trigger_as_reviewed THEN 'AFTER_013'
    ELSE 'UNCLEAR' END AS state,
  c.changed AS changed_functions_of_006_to_008, f.named AS functions, f.wrong AS changed_functions_of_013,
  t.tables, t.shape AS structure, o.open_to IS NOT NULL AS tables_open_for_others, t.triggers, t.trigger_as_reviewed,
  o.open_to
FROM (
  -- The same list and comparison as in the migration: the whole definition with its owner, and who may call it.
  SELECT string_agg(f.signature, ', ') AS changed FROM (VALUES
      ('private.scmdb_publisher_check()', '58a13e171654be9f003d42095d46807a', NULL),
      ('private.scmdb_publication_lock()', 'ebdde8e770ba55965697624d4c68b0f4', NULL),
      ('private.scmdb_active_publication()', '2f8d1a0fa0bdb6db6ee8f287e6b8e233', NULL),
      ('private.scmdb_activate(jsonb)', '25ff47b2cf9ce09804292a290e0915d5', NULL),
      ('private.blueprint_catalog_revision(public.scmdb_blueprint_datasets)', 'd0a99ab8075cb784444ea6dd616c43de', NULL),
      ('public.publish_scmdb_live_v1(text, text, text, timestamptz, text[], uuid, boolean)', '461ca01d8dce3f11e5bad894b9f72a22', 'anon'),
      ('public.restore_scmdb_live_v1(bigint, uuid, text)', '656996de176e6246b7e17c53f1e3a318', 'anon')
    ) AS f(signature, definition, caller)
  LEFT JOIN pg_catalog.pg_proc p ON p.oid = pg_catalog.to_regprocedure(f.signature)
  WHERE p.oid IS NULL OR pg_catalog.md5('owner ' || pg_catalog.pg_get_userbyid(p.proowner) || E'\n' || pg_catalog.replace(pg_catalog.pg_get_functiondef(p.oid), E'\r', '')) <> f.definition
    OR (SELECT string_agg(coalesce(r.rolname::text, 'PUBLIC'), ' ' ORDER BY r.rolname)
      FROM pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
      LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee WHERE a.grantee <> p.proowner) IS DISTINCT FROM f.caller
) c
CROSS JOIN (
  -- Every function with one of the names counts, also one with other parameters. Compared as above.
  SELECT count(*) AS named, string_agg(p.oid::pg_catalog.regprocedure::text, ', ') FILTER (WHERE f.definition IS NULL
    OR pg_catalog.md5('owner ' || pg_catalog.pg_get_userbyid(p.proowner) || E'\n' || pg_catalog.replace(pg_catalog.pg_get_functiondef(p.oid), E'\r', '')) <> f.definition
    OR (SELECT string_agg(coalesce(r.rolname::text, 'PUBLIC'), ' ' ORDER BY r.rolname)
      FROM pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
      LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee WHERE a.grantee <> p.proowner) IS DISTINCT FROM f.caller) AS wrong
  FROM pg_catalog.pg_proc p
  LEFT JOIN (VALUES
      ('private.catalog_reference_activate(jsonb, uuid, bigint, boolean)', 'b478a7055cd7b17ef87485a37b3a3f2f', NULL),
      ('private.catalog_reference_current()', '5c39de25c40ddba83939855088f78248', NULL),
      ('private.catalog_reference_follow()', 'b625a8213f00a0ec0406a91bee2bd3b1', NULL),
      ('private.catalog_reference_valid(jsonb)', 'f3873064e727743302372d7cc69bca3d', NULL),
      ('public.get_catalog_reference_v1()', '29d1cc2b8dac66f00faa0b341fe9d69d', 'anon'),
      ('public.publish_catalog_reference_v1(text, text, text, timestamptz, text[], uuid, boolean, jsonb, text[])', '6072024a02924ed2478dbe0f3c7e7018', 'anon'),
      ('public.withdraw_catalog_reference_v1(bigint, uuid, text)', '83baf4f261bbe696bae8c3f40642466c', 'anon')
    ) AS f(signature, definition, caller) ON p.oid = pg_catalog.to_regprocedure(f.signature)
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
    (SELECT count(*) FROM pg_catalog.pg_trigger g WHERE g.tgname = 'catalog_reference_follows') AS triggers,
    (SELECT bool_and(g.tgenabled = 'O' AND g.tgrelid = pg_catalog.to_regclass('private.scmdb_publications')
        AND g.tgfoid = pg_catalog.to_regprocedure('private.catalog_reference_follow()') AND pg_catalog.pg_get_triggerdef(g.oid) =
        'CREATE TRIGGER catalog_reference_follows AFTER UPDATE OF restored_at, returned_at ON private.scmdb_publications FOR EACH ROW EXECUTE FUNCTION private.catalog_reference_follow()')
      FROM pg_catalog.pg_trigger g WHERE g.tgname = 'catalog_reference_follows') AS trigger_as_reviewed
) t
CROSS JOIN (
  SELECT (
  -- >>> who else reaches the two tables (the same text in the migration and in its check file)
  -- Rights can come from a grant on a table or column, to PUBLIC as well, from the owner, or from a role that
  -- reaches everything, however it was passed on. BYPASSRLS needs one of them too. Left out are superusers and
  -- what every hosted project has: the command line sign-in of the owner and two readers of the platform.
  SELECT pg_catalog.string_agg(DISTINCT q.found, ', ' ORDER BY q.found) FROM (
    SELECT pg_catalog.format('%s on %s', coalesce(g.rolname, 'PUBLIC'), c.relname) AS found
    FROM pg_catalog.pg_class c
    CROSS JOIN LATERAL (
      SELECT a.grantee FROM pg_catalog.aclexplode(c.relacl) a
      UNION ALL SELECT a.grantee FROM pg_catalog.pg_attribute t CROSS JOIN LATERAL pg_catalog.aclexplode(t.attacl) a WHERE t.attrelid = c.oid
    ) a LEFT JOIN pg_catalog.pg_roles g ON g.oid = a.grantee
    WHERE c.relnamespace = 'private'::pg_catalog.regnamespace AND c.relname IN ('catalog_references', 'catalog_source_head')
      AND a.grantee <> c.relowner
    UNION ALL
    SELECT pg_catalog.format('owner %s of %s', pg_catalog.pg_get_userbyid(c.relowner), c.relname) FROM pg_catalog.pg_class c
    WHERE c.relnamespace = 'private'::pg_catalog.regnamespace AND c.relname IN ('catalog_references', 'catalog_source_head')
      AND pg_catalog.pg_get_userbyid(c.relowner) <> 'postgres'
    UNION ALL
    SELECT pg_catalog.format('%s through %s', r.rolname, x.rolname) FROM pg_catalog.pg_roles r
    JOIN pg_catalog.pg_roles x ON x.oid <> r.oid AND pg_catalog.pg_has_role(r.oid, x.oid, 'MEMBER')
    WHERE (x.rolsuper OR x.rolname IN ('postgres', 'pg_read_all_data', 'pg_write_all_data', 'pg_maintain'))
      AND NOT r.rolsuper AND r.rolname <> 'postgres' AND (r.rolname, x.rolname) NOT IN (('cli_login_postgres', 'postgres'),
        ('cli_login_postgres', 'pg_read_all_data'), ('supabase_etl_admin', 'pg_read_all_data'), ('supabase_read_only_user', 'pg_read_all_data'))
    UNION ALL
    -- Not there yet: what a new table would get by itself. The migration takes it from PUBLIC and the three application roles.
    SELECT pg_catalog.format('%s by default', g.rolname) FROM pg_catalog.pg_default_acl d
    CROSS JOIN LATERAL pg_catalog.aclexplode(d.defaclacl) a JOIN pg_catalog.pg_roles g ON g.oid = a.grantee
    WHERE pg_catalog.to_regclass('private.catalog_references') IS NULL AND d.defaclobjtype = 'r'
      AND d.defaclnamespace IN (0, 'private'::pg_catalog.regnamespace) AND pg_catalog.pg_get_userbyid(d.defaclrole) = 'postgres'
      AND g.rolname NOT IN ('postgres', 'anon', 'authenticated', 'service_role')
  ) q
  -- <<< who else reaches the two tables
  ) AS open_to
) o;

ROLLBACK;
