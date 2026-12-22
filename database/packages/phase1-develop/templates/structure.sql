-- One row for everything in the schemas public and private that a migration can
-- change. Objects of extensions are left out. Rights are rows of their own.
WITH space AS (
  SELECT n.oid, n.nspname, n.nspowner, n.nspacl FROM pg_catalog.pg_namespace n WHERE n.nspname IN ('public', 'private')
), foreign_object AS (
  SELECT d.classid, d.objid FROM pg_catalog.pg_depend d WHERE d.deptype = 'e'
), relation AS (
  SELECT c.*, format('%I.%I', s.nspname, c.relname) AS title
  FROM pg_catalog.pg_class c JOIN space s ON s.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
    AND NOT EXISTS (SELECT 1 FROM foreign_object f WHERE f.classid = 'pg_catalog.pg_class'::regclass AND f.objid = c.oid)
), routine AS (
  SELECT p.*, format('%I.%I(%s)', s.nspname, p.proname, pg_catalog.oidvectortypes(p.proargtypes)) AS title
  FROM pg_catalog.pg_proc p JOIN space s ON s.oid = p.pronamespace
  WHERE NOT EXISTS (SELECT 1 FROM foreign_object f WHERE f.classid = 'pg_catalog.pg_proc'::regclass AND f.objid = p.oid)
), acl AS (
  SELECT 'schema ' || s.nspname AS title, s.nspowner AS owner, a.*
    FROM space s, pg_catalog.aclexplode(coalesce(s.nspacl, pg_catalog.acldefault('n', s.nspowner))) a
  UNION ALL
  SELECT CASE WHEN r.relkind = 'S' THEN 'sequence ' ELSE 'table ' END || r.title, r.relowner, a.*
    FROM relation r, pg_catalog.aclexplode(coalesce(r.relacl,
      pg_catalog.acldefault(CASE WHEN r.relkind = 'S' THEN 's' ELSE 'r' END::"char", r.relowner))) a
  UNION ALL
  SELECT 'column ' || r.title || '.' || quote_ident(t.attname), r.relowner, a.*
    FROM relation r JOIN pg_catalog.pg_attribute t ON t.attrelid = r.oid AND t.attnum > 0 AND NOT t.attisdropped,
      pg_catalog.aclexplode(t.attacl) a
  UNION ALL
  SELECT 'function ' || p.title, p.proowner, a.*
    FROM routine p, pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
)
SELECT 'schema ' || s.nspname AS name, 'owner ' || pg_catalog.pg_get_userbyid(s.nspowner) AS value FROM space s
UNION ALL
SELECT 'relation ' || r.title, pg_catalog.concat_ws(' ', r.relkind, r.relpersistence,
    'owner', pg_catalog.pg_get_userbyid(r.relowner), 'rls', r.relrowsecurity, 'forced', r.relforcerowsecurity,
    r.reloptions, CASE WHEN r.relkind IN ('v', 'm') THEN pg_catalog.pg_get_viewdef(r.oid) END)
  FROM relation r
UNION ALL
SELECT 'column ' || r.title || '.' || quote_ident(t.attname), pg_catalog.concat_ws(' ',
    pg_catalog.format_type(t.atttypid, t.atttypmod), CASE WHEN t.attnotnull THEN 'NOT NULL' END,
    'default ' || pg_catalog.pg_get_expr(d.adbin, d.adrelid), 'identity ' || nullif(t.attidentity::text, ''),
    'generated ' || nullif(t.attgenerated::text, ''))
  FROM relation r JOIN pg_catalog.pg_attribute t ON t.attrelid = r.oid AND t.attnum > 0 AND NOT t.attisdropped
  LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = t.attrelid AND d.adnum = t.attnum
  WHERE r.relkind <> 'S'
UNION ALL
SELECT 'constraint ' || r.title || ' ' || quote_ident(c.conname), pg_catalog.pg_get_constraintdef(c.oid)
  FROM relation r JOIN pg_catalog.pg_constraint c ON c.conrelid = r.oid WHERE c.contype <> 'n'
UNION ALL
SELECT 'index ' || r.title || ' ' || quote_ident(i.relname), pg_catalog.pg_get_indexdef(i.oid) || ' valid ' || x.indisvalid
  FROM relation r JOIN pg_catalog.pg_index x ON x.indrelid = r.oid JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
UNION ALL
SELECT 'trigger ' || r.title || ' ' || quote_ident(t.tgname), pg_catalog.pg_get_triggerdef(t.oid) || ' enabled ' || t.tgenabled::text
  FROM relation r JOIN pg_catalog.pg_trigger t ON t.tgrelid = r.oid WHERE NOT t.tgisinternal
UNION ALL
SELECT 'policy ' || r.title || ' ' || quote_ident(p.policyname), pg_catalog.concat_ws(' ', p.permissive, p.cmd, p.roles,
    'using ' || p.qual, 'check ' || p.with_check)
  FROM relation r JOIN space s ON s.oid = r.relnamespace
  JOIN pg_catalog.pg_policies p ON p.schemaname = s.nspname AND p.tablename = r.relname
UNION ALL
SELECT 'function ' || p.title, 'owner ' || pg_catalog.pg_get_userbyid(p.proowner) || E'\n'
    || CASE WHEN p.prokind IN ('a', 'w') THEN 'aggregate' ELSE pg_catalog.pg_get_functiondef(p.oid) END
  FROM routine p
UNION ALL
SELECT 'type ' || format('%I.%I', s.nspname, t.typname), pg_catalog.concat_ws(' ', t.typtype,
    (SELECT pg_catalog.string_agg(quote_literal(e.enumlabel), ',' ORDER BY e.enumsortorder)
     FROM pg_catalog.pg_enum e WHERE e.enumtypid = t.oid))
  FROM pg_catalog.pg_type t JOIN space s ON s.oid = t.typnamespace WHERE t.typtype IN ('e', 'd')
    AND NOT EXISTS (SELECT 1 FROM foreign_object f WHERE f.classid = 'pg_catalog.pg_type'::regclass AND f.objid = t.oid)
UNION ALL
SELECT 'grant ' || a.title || ' to ' || CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee) END,
    pg_catalog.string_agg(a.privilege_type || CASE WHEN a.is_grantable THEN '*' ELSE '' END, ' ' ORDER BY a.privilege_type COLLATE "C")
  FROM acl a WHERE a.grantee <> a.owner GROUP BY a.title, a.grantee
UNION ALL
SELECT 'default rights ' || pg_catalog.pg_get_userbyid(d.defaclrole) || ' ' || coalesce(s.nspname, '*') || ' ' || d.defaclobjtype::text,
    (SELECT pg_catalog.string_agg(i::text, ' ' ORDER BY i::text COLLATE "C") FROM pg_catalog.unnest(d.defaclacl) i)
  FROM pg_catalog.pg_default_acl d LEFT JOIN space s ON s.oid = d.defaclnamespace
  WHERE d.defaclnamespace = 0 OR s.oid IS NOT NULL
