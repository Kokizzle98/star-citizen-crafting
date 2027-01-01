-- Reads only: does the database stand before or after the proposal
-- catalog_reference_v1.sql? For the time before and
-- after it and for its way back. Answer in `state`:
--   BEFORE    it can be applied
--   AFTER     it is applied
--   UNCLEAR   stop; the other columns say why

BEGIN TRANSACTION READ ONLY;
SET LOCAL search_path = '';

SELECT
  CASE WHEN n.missing IS NOT NULL THEN 'UNCLEAR'
    WHEN n.objects = 0 THEN 'BEFORE'
    WHEN n.objects = 10 AND n.callers = 'get_catalog_reference_v1:anon publish_catalog_reference_v1:anon withdraw_catalog_reference_v1:anon'
      AND NOT n.tables_readable THEN 'AFTER'
    ELSE 'UNCLEAR' END AS state, n.*
FROM (SELECT
  (SELECT string_agg(s.signature, ', ') FROM (VALUES
      ('private.scmdb_publisher_check()'), ('private.scmdb_publication_lock()'), ('private.scmdb_active_publication()'),
      ('private.blueprint_catalog_revision(public.scmdb_blueprint_datasets)'),
      ('public.publish_scmdb_live_v1(text, text, text, timestamptz, text[], uuid, boolean)'),
      ('public.restore_scmdb_live_v1(bigint, uuid, text)')
    ) AS s(signature) WHERE pg_catalog.to_regprocedure(s.signature) IS NULL) AS missing,
  (SELECT count(*) FROM pg_catalog.pg_proc p WHERE p.pronamespace IN ('public'::pg_catalog.regnamespace, 'private'::pg_catalog.regnamespace)
      AND p.proname IN ('catalog_reference_valid', 'catalog_reference_current', 'catalog_reference_activate', 'catalog_reference_follow', 'get_catalog_reference_v1',
        'publish_catalog_reference_v1', 'withdraw_catalog_reference_v1'))
    + (SELECT count(*) FROM pg_catalog.pg_class c WHERE c.relnamespace = 'private'::pg_catalog.regnamespace
      AND c.relkind = 'r' AND c.relname IN ('catalog_references', 'catalog_source_head'))
    + (SELECT count(*) FROM pg_catalog.pg_trigger t WHERE t.tgname = 'catalog_reference_follows' AND t.tgenabled = 'O') AS objects,
  (SELECT string_agg(p.proname || ':' || coalesce(r.rolname, 'PUBLIC'), ' ' ORDER BY p.proname, r.rolname)
    FROM pg_catalog.pg_proc p CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
    LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
    WHERE a.grantee <> p.proowner AND p.pronamespace IN ('public'::pg_catalog.regnamespace, 'private'::pg_catalog.regnamespace)
      AND p.proname IN ('catalog_reference_valid', 'catalog_reference_current', 'catalog_reference_activate', 'catalog_reference_follow', 'get_catalog_reference_v1',
        'publish_catalog_reference_v1', 'withdraw_catalog_reference_v1')) AS callers,
  (SELECT coalesce(bool_or(a.grantee <> c.relowner), false) FROM pg_catalog.pg_class c
    CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) a
    WHERE c.relnamespace = 'private'::pg_catalog.regnamespace AND c.relname IN ('catalog_references', 'catalog_source_head')) AS tables_readable
) n;

ROLLBACK;
