-- Which public sources and check values belong to the active LIVE catalog, so that
-- the desktop can build the same catalog itself (KATALOG-01 R3). It holds no game data.
--
-- Repository migration only. It is not applied to any database by this file's
-- presence; every hosted database needs the approval of
-- docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md.
-- Rules: docs/proposed/CATALOG_REFERENCE_V3.md. Needs 006, 007 and 008, nothing else;
-- 009 to 012 may be there or not. The same file for DEVELOP and PRODUCTION.
--
-- It adds two private tables, seven functions and one trigger on
-- private.scmdb_publications. No row, right or function of an earlier migration
-- changes. Applied alone it only answers that there is no reference.
--
-- Why in the database: what is active is decided here and nowhere else, and
-- catalog_revision cannot be read without a desktop session. Written in the
-- transaction of the publication, catalog and reference change together; there is
-- no second switch. The functions of 006 stay unchanged and are called as they are.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';
-- Definitions are compared as text, and these settings decide how it looks.
SET LOCAL search_path = '';
SET LOCAL quote_all_identifiers = off;

CREATE FUNCTION pg_temp.catalog_reference_open() RETURNS text LANGUAGE sql STABLE AS $$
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
$$;

DO $$
DECLARE
  v text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace)
    AND p.proname IN ('catalog_reference_valid', 'catalog_reference_current', 'catalog_reference_activate', 'catalog_reference_follow',
      'get_catalog_reference_v1', 'publish_catalog_reference_v1', 'withdraw_catalog_reference_v1')) THEN
    RAISE EXCEPTION 'CATALOG_REFERENCE_ALREADY_APPLIED';
  END IF;
  -- Exactly the reviewed functions of 006, 007 and 008 behind it. The checksum is over the whole definition with its
  -- owner: parameters, result, SECURITY mode, settings with search_path, volatility and text; line ends do not matter.
  -- It is that of expected-structure.json of the Production package. Then who may call it besides the owner.
  SELECT string_agg(f.signature, ', ') INTO v FROM (VALUES
      ('private.scmdb_publisher_check()', '58a13e171654be9f003d42095d46807a', NULL),
      ('private.scmdb_publication_lock()', 'ebdde8e770ba55965697624d4c68b0f4', NULL),
      ('private.scmdb_active_publication()', '2f8d1a0fa0bdb6db6ee8f287e6b8e233', NULL),
      ('private.scmdb_activate(jsonb)', '25ff47b2cf9ce09804292a290e0915d5', NULL),
      ('private.blueprint_catalog_revision(public.scmdb_blueprint_datasets)', 'd0a99ab8075cb784444ea6dd616c43de', NULL),
      ('public.publish_scmdb_live_v1(text, text, text, timestamptz, text[], uuid, boolean)', '461ca01d8dce3f11e5bad894b9f72a22', 'anon'),
      ('public.restore_scmdb_live_v1(bigint, uuid, text)', '656996de176e6246b7e17c53f1e3a318', 'anon')
    ) AS f(signature, definition, caller)
  LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(f.signature)
  WHERE p.oid IS NULL OR pg_catalog.md5('owner ' || pg_catalog.pg_get_userbyid(p.proowner) || E'\n' || pg_catalog.replace(pg_catalog.pg_get_functiondef(p.oid), E'\r', '')) <> f.definition
    OR (SELECT string_agg(coalesce(r.rolname::text, 'PUBLIC'), ' ' ORDER BY r.rolname)
      FROM pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
      LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee WHERE a.grantee <> p.proowner) IS DISTINCT FROM f.caller;
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'CATALOG_REFERENCE_PRECONDITION_FAILED: missing or changed: %', v;
  END IF;
  -- Tables a way back has kept must be closed already. Nothing is taken away silently here: who got in, and why, is a question first.
  v := pg_temp.catalog_reference_open();
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'CATALOG_REFERENCE_PRECONDITION_FAILED: rights: %', v;
  END IF;
END;
$$;

-- Both tables may be there already, without any function: the way back keeps what was
-- stored. Their structure is compared below.
--
-- Every change of what clients see is one row; the newest counts, and only while
-- the catalog is still exactly the one it was written for. `activation_seq` only ever
-- grows, also over a way back and, because it follows the clock, over a reset or
-- restored backup. So a client can tell an old cached answer from a real way back.
CREATE TABLE IF NOT EXISTS private.catalog_references (
  activation_seq bigint PRIMARY KEY,
  release_id text NOT NULL CHECK (release_id ~ '^rel1_[0-9a-f]{64}$'),
  reference jsonb NOT NULL,
  operation_id uuid UNIQUE,
  -- The publication of 006 it belongs to; null for a catalog that no publication wrote.
  publication_id bigint,
  -- Written for a catalog that was active already: a correction of the reference alone.
  reference_only boolean NOT NULL,
  dataset_id uuid NOT NULL,
  dataset_updated_at timestamptz NOT NULL,
  catalog_content_id uuid NOT NULL,
  fabricator_content_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  withdrawn_at timestamptz,
  withdraw_reason text CHECK (length(withdraw_reason) <= 500)
);
ALTER TABLE private.catalog_references ENABLE ROW LEVEL SECURITY;

-- The newest accepted revision of the second source, as 006 keeps that of SCMDB_DATA.
CREATE TABLE IF NOT EXISTS private.catalog_source_head (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision text NOT NULL CHECK (revision ~ '^[0-9a-f]{40}$')
);
ALTER TABLE private.catalog_source_head ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.catalog_references, private.catalog_source_head FROM PUBLIC, anon, authenticated, service_role;

DO $$
BEGIN
  IF (SELECT pg_catalog.md5(pg_catalog.string_agg(x.line, E'\n' ORDER BY x.line COLLATE "C")) FROM (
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
    ) x) <> '3b431e27ceb27f5c7c90b7e77a7cdae8' THEN
    RAISE EXCEPTION 'CATALOG_REFERENCE_PRECONDITION_FAILED: other tables private.catalog_references, private.catalog_source_head';
  END IF;
END;
$$;

-- What 006 did while this was taken back. If 006 itself was away, its numbers start
-- again: a stored row then belongs to no publication. Publications taken back in the
-- meantime take their rows along, as the trigger below would have done.
UPDATE private.catalog_references r SET publication_id = NULL
WHERE r.publication_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM private.scmdb_publications p
  WHERE p.id = r.publication_id AND p.published_at <= r.created_at AND p.content_sha256 = r.reference ->> 'content_sha256');
UPDATE private.catalog_references r SET withdrawn_at = p.restored_at, withdraw_reason = p.restore_reason
FROM private.scmdb_publications p
WHERE p.id = r.publication_id AND p.restored_at IS NOT NULL AND r.withdrawn_at IS NULL;

-- The reference of the active catalog. No row when the catalog was changed by
-- anything that brought no reference: no answer is better than a wrong one. Small
-- reads by key only, because everybody may ask.
CREATE FUNCTION private.catalog_reference_current() RETURNS SETOF private.catalog_references
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.* FROM (SELECT * FROM private.catalog_references ORDER BY activation_seq DESC LIMIT 1) r
  JOIN public.scmdb_blueprint_datasets d ON d.id = r.dataset_id AND d.updated_at = r.dataset_updated_at
    AND d.source = 'SCMDB' AND d.channel = 'LIVE' AND d.status = 'ACTIVE' AND d.version = r.reference ->> 'game_version'
  JOIN private.blueprint_catalog_contents c ON c.dataset_id = d.id AND c.content_id = r.catalog_content_id
  LEFT JOIN public.scmdb_fabricator_sources f ON f.dataset_id = d.id
  WHERE r.withdrawn_at IS NULL AND f.content_id IS NOT DISTINCT FROM r.fabricator_content_id
$$;

-- Exactly the fields of the contract and nothing else, so that no data, address or
-- private text can ever reach the public answer.
CREATE FUNCTION private.catalog_reference_valid(p jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_version text := p ->> 'game_version';
  v_paths text[];
  v_input jsonb;
  v_index int := 0;
BEGIN
  IF pg_catalog.jsonb_typeof(p) IS DISTINCT FROM 'object' OR pg_catalog.length(p::text) > 16384
    OR NOT p ?& ARRAY['schema_version', 'channel', 'game_version', 'release_id', 'content_sha256', 'generator_version', 'sources', 'inputs', 'outputs']
    OR p - ARRAY['schema_version', 'channel', 'game_version', 'release_id', 'content_sha256', 'generator_version', 'sources', 'inputs', 'outputs'] <> '{}'::jsonb
    OR p -> 'schema_version' <> '3'::jsonb OR p -> 'channel' <> '"LIVE"'::jsonb
    OR v_version IS NULL OR v_version !~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}-live\.[0-9]{1,18}$'
    OR coalesce(p ->> 'release_id', '') !~ '^rel1_[0-9a-f]{64}$' OR coalesce(p ->> 'content_sha256', '') !~ '^[0-9a-f]{64}$'
    OR coalesce(p ->> 'generator_version', '') !~ '^catalog-local-v[1-9][0-9]{0,3}$'
    OR pg_catalog.jsonb_typeof(p -> 'inputs') <> 'array' OR pg_catalog.jsonb_typeof(p -> 'outputs') <> 'object'
    OR p #> '{sources}' IS DISTINCT FROM pg_catalog.jsonb_build_object(
      'scunpacked', pg_catalog.jsonb_build_object('repo', 'StarCitizenWiki/scunpacked-data', 'revision', p #>> '{sources,scunpacked,revision}'),
      'scmdb', pg_catalog.jsonb_build_object('repo', 'KrovaxCode/SCMDB_DATA', 'revision', p #>> '{sources,scmdb,revision}'))
    OR coalesce(p #>> '{sources,scunpacked,revision}', '') !~ '^[0-9a-f]{40}$' OR coalesce(p #>> '{sources,scmdb,revision}', '') !~ '^[0-9a-f]{40}$' THEN
    RETURN false;
  END IF;
  IF (SELECT pg_catalog.string_agg(o.key, ',' ORDER BY o.key) FROM pg_catalog.jsonb_each(p -> 'outputs') o) IS DISTINCT FROM 'blueprints,catalog,location_names'
    OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_each(p -> 'outputs') o WHERE pg_catalog.jsonb_typeof(o.value) <> 'string' OR o.value #>> '{}' !~ '^[0-9a-f]{64}$') THEN
    RETURN false;
  END IF;
  v_paths := ARRAY['scunpacked:ships.json', 'scunpacked:items.json', 'scunpacked:blueprints.json', 'scunpacked:labels.json',
    'scunpacked:resources/commodities.json', 'scunpacked:resources/resources.json', 'scunpacked:resources/locations.json',
    'scunpacked:resources/commodity_trade_locations.json', 'scmdb:data/latest.json',
    'scmdb:data/crafting_blueprints-' || v_version || '.json', 'scmdb:data/merged-' || v_version || '.json'];
  IF pg_catalog.jsonb_array_length(p -> 'inputs') <> pg_catalog.cardinality(v_paths) THEN
    RETURN false;
  END IF;
  FOR v_input IN SELECT i.value FROM pg_catalog.jsonb_array_elements(p -> 'inputs') WITH ORDINALITY i(value, n) ORDER BY i.n LOOP
    v_index := v_index + 1;
    IF pg_catalog.jsonb_typeof(v_input) <> 'object' OR NOT v_input ?& ARRAY['source', 'path', 'bytes', 'sha256']
      OR v_input - ARRAY['source', 'path', 'bytes', 'sha256'] <> '{}'::jsonb
      OR (v_input ->> 'source') || ':' || (v_input ->> 'path') IS DISTINCT FROM v_paths[v_index]
      OR pg_catalog.jsonb_typeof(v_input -> 'bytes') <> 'number' OR v_input ->> 'bytes' !~ '^[1-9][0-9]{0,8}$'
      OR (v_input ->> 'bytes')::bigint > 134217728
      OR pg_catalog.jsonb_typeof(v_input -> 'sha256') <> 'string' OR v_input ->> 'sha256' !~ '^[0-9a-f]{64}$' THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END;
$$;

-- Binds a reference to the catalog as it is active in this moment.
CREATE FUNCTION private.catalog_reference_activate(
  p_reference jsonb, p_operation_id uuid, p_publication_id bigint, p_reference_only boolean
) RETURNS bigint
LANGUAGE sql SET search_path = '' AS $$
  INSERT INTO private.catalog_references (activation_seq, release_id, reference, operation_id, publication_id, reference_only,
    dataset_id, dataset_updated_at, catalog_content_id, fabricator_content_id)
  SELECT greatest((SELECT coalesce(max(r.activation_seq), 0) + 1 FROM private.catalog_references r),
      pg_catalog.floor(extract(epoch FROM pg_catalog.clock_timestamp()) * 1000)::bigint),
    p_reference ->> 'release_id', p_reference, p_operation_id, p_publication_id, p_reference_only,
    d.id, d.updated_at, c.content_id, f.content_id
  FROM public.scmdb_blueprint_datasets d
  JOIN private.blueprint_catalog_contents c ON c.dataset_id = d.id
  LEFT JOIN public.scmdb_fabricator_sources f ON f.dataset_id = d.id
  WHERE d.source = 'SCMDB' AND d.channel = 'LIVE' AND d.status = 'ACTIVE'
  RETURNING activation_seq
$$;

-- A way back of 006, whoever starts it, takes the reference along in its own
-- transaction: first the publication is marked, then its predecessor is active again.
CREATE FUNCTION private.catalog_reference_follow() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_reference jsonb;
BEGIN
  IF NEW.restored_at IS DISTINCT FROM OLD.restored_at THEN
    UPDATE private.catalog_references SET withdrawn_at = NEW.restored_at, withdraw_reason = NEW.restore_reason
    WHERE publication_id = NEW.id AND withdrawn_at IS NULL;
  END IF;
  IF NEW.returned_at IS DISTINCT FROM OLD.returned_at THEN
    SELECT r.reference INTO v_reference FROM private.catalog_references r
    WHERE r.publication_id = NEW.id AND r.withdrawn_at IS NULL ORDER BY r.activation_seq DESC LIMIT 1;
    IF v_reference IS NOT NULL THEN
      PERFORM private.catalog_reference_activate(v_reference, NULL, NEW.id, false);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER catalog_reference_follows AFTER UPDATE OF restored_at, returned_at ON private.scmdb_publications
  FOR EACH ROW EXECUTE FUNCTION private.catalog_reference_follow();

-- ---------------------------------------------------------------------------
-- Public: what is active. No sign-in, no token, no parameter. Without an entered
-- publisher the database does not know which environment it is, so there is no answer.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.get_catalog_reference_v1() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.reference || pg_catalog.jsonb_build_object(
    'environment', p.target,
    'catalog_revision', private.blueprint_catalog_revision(d),
    'activation_seq', r.activation_seq)
  FROM private.catalog_reference_current() r JOIN public.scmdb_blueprint_datasets d ON d.id = r.dataset_id
  CROSS JOIN private.scmdb_publisher p
$$;

-- ---------------------------------------------------------------------------
-- The automatic run: the token of 006 decides
-- ---------------------------------------------------------------------------

-- publish_scmdb_live_v1 and the reference in one transaction. The first seven
-- parameters and all their checks are those of 006. The caller has built the
-- catalog once from exactly these files and compared it with p_content.
CREATE FUNCTION public.publish_catalog_reference_v1(
  p_content text, p_content_sha256 text, p_source_revision text, p_source_committed_at timestamptz,
  p_source_history text[], p_operation_id uuid, p_retry_restored boolean,
  p_reference jsonb, p_catalog_source_history text[]
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET statement_timeout = '180s' AS $$
DECLARE
  v_answer jsonb;
  v_own private.catalog_references;
  v_current private.catalog_references;
  v_head text;
  v_activation_seq bigint;
BEGIN
  PERFORM private.scmdb_publisher_check();
  IF p_operation_id IS NULL OR private.catalog_reference_valid(p_reference) IS NOT TRUE
    OR p_reference ->> 'content_sha256' IS DISTINCT FROM p_content_sha256
    OR p_reference ->> 'game_version' IS DISTINCT FROM (p_content::jsonb #>> '{catalog,p_version}')
    OR NOT coalesce(p_reference #>> '{sources,scmdb,revision}' = ANY (p_source_history), false)
    -- One line of complete revisions, newest first, each once; NULL is none.
    OR pg_catalog.array_ndims(p_catalog_source_history) IS DISTINCT FROM 1 OR pg_catalog.array_lower(p_catalog_source_history, 1) <> 1
    OR EXISTS (SELECT 1 FROM pg_catalog.unnest(p_catalog_source_history) h WHERE h IS NULL OR h !~ '^[0-9a-f]{40}$')
    OR (SELECT pg_catalog.count(DISTINCT h) <> pg_catalog.count(*) FROM pg_catalog.unnest(p_catalog_source_history) h)
    OR NOT coalesce(p_reference #>> '{sources,scunpacked,revision}' = ANY (p_catalog_source_history), false) THEN
    RAISE EXCEPTION 'CATALOG_REFERENCE_INVALID' USING ERRCODE = '22023';
  END IF;
  PERFORM private.scmdb_publication_lock();

  -- A repeat of a request that had arrived. It never writes a second time.
  SELECT * INTO v_own FROM private.catalog_references r WHERE r.operation_id = p_operation_id;
  IF v_own.activation_seq IS NOT NULL THEN
    IF v_own.reference <> p_reference THEN
      RAISE EXCEPTION 'CATALOG_REFERENCE_INVALID' USING ERRCODE = '22023';
    ELSIF v_own.withdrawn_at IS NOT NULL THEN
      RAISE EXCEPTION 'SCMDB_PUBLISH_RESTORED_BEFORE' USING ERRCODE = '22023';
    ELSIF NOT EXISTS (SELECT 1 FROM private.catalog_reference_current() r WHERE r.activation_seq = v_own.activation_seq) THEN
      RAISE EXCEPTION 'SCMDB_PUBLISH_OVERTAKEN' USING ERRCODE = '22023';
    END IF;
    RETURN pg_catalog.jsonb_build_object('result', CASE WHEN v_own.reference_only THEN 'UNCHANGED' ELSE 'PUBLISHED' END,
      'version', v_own.reference ->> 'game_version', 'publication_id', v_own.publication_id, 'operation_id',
      CASE WHEN NOT v_own.reference_only THEN p_operation_id END, 'reference_result', 'PUBLISHED', 'activation_seq', v_own.activation_seq);
  END IF;

  -- By ancestry, never by time. Once a revision was accepted, the new line has to contain it, also with a newer build.
  -- After a rewritten history of the source the database owner decides, see README.md, section 013.
  SELECT h.revision INTO v_head FROM private.catalog_source_head h;
  IF v_head IS NOT NULL AND (v_head = ANY (p_catalog_source_history)) IS NOT TRUE THEN
    RAISE EXCEPTION 'CATALOG_REFERENCE_STALE' USING ERRCODE = '22023';
  END IF;

  v_answer := public.publish_scmdb_live_v1(p_content, p_content_sha256, p_source_revision, p_source_committed_at,
    p_source_history, p_operation_id, p_retry_restored);
  INSERT INTO private.catalog_source_head (revision) VALUES (p_catalog_source_history[1])
  ON CONFLICT (singleton) DO UPDATE SET revision = EXCLUDED.revision;

  SELECT * INTO v_current FROM private.catalog_reference_current();
  -- The whole document counts, not release_id alone: other sources or another generator are a new activation.
  IF v_current.reference = p_reference THEN
    RETURN v_answer || pg_catalog.jsonb_build_object('reference_result', 'UNCHANGED', 'activation_seq', v_current.activation_seq);
  END IF;
  -- A correction that was taken back does not come back by itself. For a whole publication 006 has checked that.
  IF p_retry_restored IS NOT TRUE AND EXISTS (SELECT 1 FROM private.catalog_references r
    WHERE r.reference = p_reference AND r.reference_only AND r.withdrawn_at IS NOT NULL) THEN
    RAISE EXCEPTION 'SCMDB_PUBLISH_RESTORED_BEFORE' USING ERRCODE = '22023';
  END IF;
  v_activation_seq := private.catalog_reference_activate(p_reference, p_operation_id,
    (v_answer ->> 'publication_id')::bigint, v_answer ->> 'result' = 'UNCHANGED');
  IF NOT EXISTS (SELECT 1 FROM private.catalog_reference_current() r WHERE r.activation_seq = v_activation_seq) THEN
    RAISE EXCEPTION 'CATALOG_REFERENCE_NOT_BOUND';
  END IF;
  RETURN v_answer || pg_catalog.jsonb_build_object('reference_result', 'PUBLISHED', 'activation_seq', v_activation_seq);
END;
$$;

-- Takes back a correction of the reference alone; the catalog of Web stays. A whole
-- publication goes back with restore_scmdb_live_v1 of 006, and its reference follows.
CREATE FUNCTION public.withdraw_catalog_reference_v1(p_activation_seq bigint, p_operation_id uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET statement_timeout = '180s' AS $$
DECLARE
  v_current private.catalog_references;
  v_before private.catalog_references;
  v_activation_seq bigint;
BEGIN
  PERFORM private.scmdb_publisher_check();
  PERFORM private.scmdb_publication_lock();
  SELECT * INTO v_current FROM private.catalog_reference_current();
  IF v_current.activation_seq IS DISTINCT FROM p_activation_seq OR v_current.operation_id IS DISTINCT FROM p_operation_id
    OR v_current.reference_only IS NOT TRUE THEN
    RAISE EXCEPTION 'CATALOG_REFERENCE_WITHDRAW_REFUSED' USING ERRCODE = '22023';
  END IF;
  UPDATE private.catalog_references SET withdrawn_at = pg_catalog.clock_timestamp(), withdraw_reason = pg_catalog.left(p_reason, 500)
  WHERE activation_seq = v_current.activation_seq;
  -- The newest other reference of exactly this catalog.
  SELECT * INTO v_before FROM private.catalog_references r
  WHERE r.withdrawn_at IS NULL AND r.dataset_id = v_current.dataset_id AND r.dataset_updated_at = v_current.dataset_updated_at
    AND r.catalog_content_id = v_current.catalog_content_id AND r.fabricator_content_id IS NOT DISTINCT FROM v_current.fabricator_content_id
  ORDER BY r.activation_seq DESC LIMIT 1;
  IF v_before.activation_seq IS NOT NULL THEN
    v_activation_seq := private.catalog_reference_activate(v_before.reference, NULL, v_before.publication_id, v_before.reference_only);
  END IF;
  RETURN pg_catalog.jsonb_build_object('result', 'WITHDRAWN', 'release_id', v_before.release_id, 'activation_seq', v_activation_seq);
END;
$$;

-- Explicit, independent of default privileges.
REVOKE ALL ON FUNCTION private.catalog_reference_valid(jsonb), private.catalog_reference_current(), private.catalog_reference_activate(jsonb, uuid, bigint, boolean),
  private.catalog_reference_follow(), public.get_catalog_reference_v1(),
  public.publish_catalog_reference_v1(text, text, text, timestamptz, text[], uuid, boolean, jsonb, text[]),
  public.withdraw_catalog_reference_v1(bigint, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
-- anon is the role of the publishable key. Reading is for everybody, for writing the token decides.
GRANT EXECUTE ON FUNCTION public.get_catalog_reference_v1(),
  public.publish_catalog_reference_v1(text, text, text, timestamptz, text[], uuid, boolean, jsonb, text[]),
  public.withdraw_catalog_reference_v1(bigint, uuid, text) TO anon;

-- The new tables are closed for everybody else, whatever the default rights of this database are.
DO $$
BEGIN
  IF pg_temp.catalog_reference_open() IS NOT NULL THEN
    RAISE EXCEPTION 'CATALOG_REFERENCE_PRECONDITION_FAILED: rights afterwards: %', pg_temp.catalog_reference_open();
  END IF;
END;
$$;
DROP FUNCTION pg_temp.catalog_reference_open();

NOTIFY pgrst, 'reload schema';

COMMIT;
