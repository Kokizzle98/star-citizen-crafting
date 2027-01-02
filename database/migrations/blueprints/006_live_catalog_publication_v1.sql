-- Automatic publication of the regular SCMDB LIVE data.
--
-- Repository migration only. It is not applied to any database by this file's
-- presence; every hosted database needs the approval of
-- docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md. The data that later goes
-- through these functions is covered by
-- docs/frozen/SCMDB_LIVE_PUBLICATION_V1.md.
-- Contract: README.md, section 006. Needs 001 only, so it can be applied before
-- or after 002 to 005.
--
-- After this migration nothing is published yet: the functions refuse every
-- call until a publisher token is entered (private.scmdb_publisher_set).

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE
  v_sync regprocedure := to_regprocedure('public.sync_scmdb_blueprint_catalog(text, text, text, text, text, integer, integer, integer, integer, integer, jsonb, jsonb)');
BEGIN
  IF v_sync IS NULL THEN
    RAISE EXCEPTION 'SCMDB_PUBLICATION_PRECONDITION_FAILED: blueprints/001 is missing';
  END IF;
  IF to_regclass('public.scmdb_fabricator_sources') IS NOT NULL THEN
    RAISE EXCEPTION 'SCMDB_PUBLICATION_ALREADY_APPLIED';
  END IF;
  -- The import is replaced below, so it must be exactly the one of 001.
  IF (SELECT pg_catalog.md5(pg_catalog.replace(p.prosrc, E'\r', '')) FROM pg_catalog.pg_proc p WHERE p.oid = v_sync)
    <> '58dfb5229f84d659cf711fa346180b74' THEN
    RAISE EXCEPTION 'SCMDB_PUBLICATION_PRECONDITION_FAILED: the import differs from blueprints/001';
  END IF;
END;
$$;

CREATE SCHEMA IF NOT EXISTS private;

-- What the way back puts back: the import exactly as it is now.
CREATE TABLE private.scmdb_before_006 (statement text NOT NULL);
ALTER TABLE private.scmdb_before_006 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.scmdb_before_006 FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO private.scmdb_before_006 (statement) SELECT pg_get_functiondef(
  'public.sync_scmdb_blueprint_catalog(text, text, text, text, text, integer, integer, integer, integer, integer, jsonb, jsonb)'::regprocedure);

-- ---------------------------------------------------------------------------
-- The import of 001 with one changed line, marked "006": a correction of the
-- ACTIVE dataset keeps its status. Before, it left ACTIVE for a moment inside
-- the transaction, which 004 counted as a change of the dataset and which ended
-- an open acquisition release although the game version stayed the same.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_scmdb_blueprint_catalog(
  p_source text, p_channel text, p_version text,
  p_catalog_source_file text, p_reward_source_file text,
  p_blueprint_total integer, p_blueprint_valid integer, p_blueprint_review_required integer,
  p_reward_total integer, p_duplicate_source_rows integer,
  p_blueprints jsonb, p_rewards jsonb
) RETURNS uuid
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_id uuid;
  v_existing public.scmdb_blueprint_datasets%ROWTYPE;
  v_row jsonb;
  v_recipe jsonb;
  v_expected_issues text[];
  v_valid integer := 0;
  v_review integer := 0;
  v_count bigint;
  v_stored jsonb;
  v_input jsonb;
BEGIN
  IF p_source IS DISTINCT FROM 'SCMDB'
    OR p_version IS NULL OR length(pg_catalog.btrim(p_version)) = 0
    OR p_catalog_source_file IS NULL OR length(pg_catalog.btrim(p_catalog_source_file)) = 0
    OR p_reward_source_file IS NULL OR length(pg_catalog.btrim(p_reward_source_file)) = 0
    OR p_blueprint_total IS NULL OR p_blueprint_valid IS NULL OR p_blueprint_review_required IS NULL
    OR p_reward_total IS NULL OR p_duplicate_source_rows IS NULL
    OR least(p_blueprint_total, p_blueprint_valid, p_blueprint_review_required, p_reward_total, p_duplicate_source_rows) < 0
    OR p_blueprint_total::bigint <> p_blueprint_valid::bigint + p_blueprint_review_required::bigint
    OR p_duplicate_source_rows > p_reward_total
    OR p_blueprints IS NULL OR jsonb_typeof(p_blueprints) <> 'array'
    OR p_rewards IS NULL OR jsonb_typeof(p_rewards) <> 'array' THEN
    RAISE EXCEPTION 'SCMDB_BLUEPRINT_SYNC_INVALID_METADATA' USING ERRCODE = '22023';
  END IF;
  IF p_channel IS DISTINCT FROM 'LIVE' THEN
    RAISE EXCEPTION 'SCMDB_BLUEPRINT_SYNC_CHANNEL_UNSUPPORTED' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_blueprints) <> p_blueprint_total
    OR jsonb_array_length(p_rewards) <> p_reward_total THEN
    RAISE EXCEPTION 'SCMDB_BLUEPRINT_SYNC_COUNT_MISMATCH' USING ERRCODE = '22023';
  END IF;

  -- Blueprint rows: exact shape, normalized recipe, recomputed issues.
  FOR v_row IN SELECT value FROM jsonb_array_elements(p_blueprints) LOOP
    IF jsonb_typeof(v_row) <> 'object'
      OR (SELECT count(*) FROM jsonb_object_keys(v_row)) <> 14
      OR NOT (v_row ?& ARRAY['source_guid', 'source_tag', 'product_entity_class', 'product_name', 'gear',
        'type', 'subtype', 'manufacturer', 'recipe', 'scmdb_is_default', 'cig_data_error',
        'scmdb_suggested_name', 'review_state', 'issues'])
      OR EXISTS (SELECT 1 FROM unnest(ARRAY['source_guid', 'source_tag', 'product_entity_class', 'gear', 'review_state']) AS k
                 WHERE jsonb_typeof(v_row->k) IS DISTINCT FROM 'string' OR length(pg_catalog.btrim(v_row->>k)) = 0)
      OR EXISTS (SELECT 1 FROM unnest(ARRAY['product_name', 'type', 'subtype', 'manufacturer', 'scmdb_suggested_name']) AS k
                 WHERE jsonb_typeof(v_row->k) NOT IN ('string', 'null')
                   OR (jsonb_typeof(v_row->k) = 'string' AND length(pg_catalog.btrim(v_row->>k)) = 0))
      OR jsonb_typeof(v_row->'scmdb_is_default') IS DISTINCT FROM 'boolean'
      OR jsonb_typeof(v_row->'cig_data_error') IS DISTINCT FROM 'boolean'
      OR jsonb_typeof(v_row->'issues') IS DISTINCT FROM 'array'
      OR (v_row->>'source_guid') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'SCMDB_BLUEPRINT_SYNC_INVALID_BLUEPRINT' USING ERRCODE = '22023';
    END IF;
    v_recipe := v_row->'recipe';
    IF jsonb_typeof(v_recipe) IS DISTINCT FROM 'object'
      OR (SELECT count(*) FROM jsonb_object_keys(v_recipe)) <> 2
      OR (CASE WHEN jsonb_typeof(v_recipe->'craftTimeSeconds') = 'number'
           THEN (v_recipe->'craftTimeSeconds')::numeric < 0 ELSE true END)
      OR jsonb_typeof(v_recipe->'slots') IS DISTINCT FROM 'array'
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_recipe->'slots') AS s
        WHERE jsonb_typeof(s) <> 'object'
          OR (SELECT count(*) FROM jsonb_object_keys(s)) <> 2
          OR jsonb_typeof(s->'name') IS DISTINCT FROM 'string' OR length(pg_catalog.btrim(s->>'name')) = 0
          OR jsonb_typeof(s->'options') IS DISTINCT FROM 'array' OR jsonb_array_length(s->'options') = 0
          OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(s->'options') AS o
            WHERE jsonb_typeof(o) <> 'object'
              OR (SELECT count(*) FROM jsonb_object_keys(o)) <> 4
              OR jsonb_typeof(o->'kind') IS DISTINCT FROM 'string' OR (o->>'kind') NOT IN ('RESOURCE', 'ITEM')
              OR jsonb_typeof(o->'name') IS DISTINCT FROM 'string' OR length(pg_catalog.btrim(o->>'name')) = 0
              OR (CASE WHEN jsonb_typeof(o->'quantity') = 'number' THEN (o->'quantity')::numeric <= 0 ELSE true END)
              OR (CASE WHEN jsonb_typeof(o->'minQuality') = 'number' THEN (o->'minQuality')::numeric < 0 ELSE true END)
          )
      ) THEN
      RAISE EXCEPTION 'SCMDB_BLUEPRINT_SYNC_INVALID_BLUEPRINT' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_row->'issues') AS i WHERE jsonb_typeof(i) <> 'string') THEN
      RAISE EXCEPTION 'SCMDB_BLUEPRINT_SYNC_INVALID_BLUEPRINT' USING ERRCODE = '22023';
    END IF;
    -- Issues are observations recomputed from the row itself, in the fixed
    -- order of lib/blueprints/blueprint-normalizer.ts; any difference fails.
    v_expected_issues := ARRAY[]::text[];
    IF jsonb_typeof(v_row->'product_name') = 'null' THEN
      v_expected_issues := v_expected_issues || 'PRODUCT_NAME_MISSING'::text;
    END IF;
    IF (v_row->>'cig_data_error')::boolean THEN
      v_expected_issues := v_expected_issues || 'CIG_DATA_ERROR'::text;
    END IF;
    IF jsonb_typeof(v_row->'scmdb_suggested_name') = 'string' THEN
      v_expected_issues := v_expected_issues || 'SOURCE_SUGGESTED_NAME'::text;
    END IF;
    IF jsonb_array_length(v_recipe->'slots') = 0 THEN
      v_expected_issues := v_expected_issues || 'RECIPE_MISSING'::text;
    END IF;
    IF ARRAY(SELECT jsonb_array_elements_text(v_row->'issues')) IS DISTINCT FROM v_expected_issues
      OR (v_row->>'review_state') IS DISTINCT FROM
         (CASE WHEN cardinality(v_expected_issues) = 0 THEN 'VALID' ELSE 'REVIEW_REQUIRED' END) THEN
      RAISE EXCEPTION 'SCMDB_BLUEPRINT_SYNC_CLASSIFICATION_MISMATCH' USING ERRCODE = '22023';
    END IF;
    IF cardinality(v_expected_issues) = 0 THEN
      v_valid := v_valid + 1;
    ELSE
      v_review := v_review + 1;
    END IF;
  END LOOP;
  IF v_valid <> p_blueprint_valid OR v_review <> p_blueprint_review_required THEN
    RAISE EXCEPTION 'SCMDB_BLUEPRINT_SYNC_COUNT_MISMATCH' USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(DISTINCT value->>'source_guid') FROM jsonb_array_elements(p_blueprints)) <> p_blueprint_total THEN
    RAISE EXCEPTION 'SCMDB_BLUEPRINT_SYNC_DUPLICATE_SOURCE_GUID' USING ERRCODE = '22023';
  END IF;

  -- Reward rows: exact shape and integer source-occurrence indices.
  FOR v_row IN SELECT value FROM jsonb_array_elements(p_rewards) LOOP
    IF jsonb_typeof(v_row) <> 'object'
      OR (SELECT count(*) FROM jsonb_object_keys(v_row)) <> 14
      OR NOT (v_row ?& ARRAY['source_contract_id', 'source_reward_index', 'source_pool_guid',
        'source_pool_entry_index', 'blueprint_source_guid', 'pool_name', 'pool_source',
        'contract_debug_name', 'contract_category', 'contract_mission_type', 'trigger', 'chance',
        'weight', 'has_source_known_issue'])
      OR EXISTS (SELECT 1 FROM unnest(ARRAY['source_contract_id', 'source_pool_guid', 'blueprint_source_guid',
                   'pool_name', 'pool_source', 'contract_debug_name', 'trigger']) AS k
                 WHERE jsonb_typeof(v_row->k) IS DISTINCT FROM 'string' OR length(pg_catalog.btrim(v_row->>k)) = 0)
      OR EXISTS (SELECT 1 FROM unnest(ARRAY['contract_category', 'contract_mission_type']) AS k
                 WHERE jsonb_typeof(v_row->k) NOT IN ('string', 'null')
                   OR (jsonb_typeof(v_row->k) = 'string' AND length(pg_catalog.btrim(v_row->>k)) = 0))
      OR EXISTS (SELECT 1 FROM unnest(ARRAY['source_reward_index', 'source_pool_entry_index']) AS k
                 WHERE CASE WHEN jsonb_typeof(v_row->k) = 'number'
                   THEN (v_row->k)::numeric < 0 OR (v_row->k)::numeric > 2147483647
                     OR (v_row->k)::numeric <> trunc((v_row->k)::numeric)
                   ELSE true END)
      OR jsonb_typeof(v_row->'chance') IS DISTINCT FROM 'number'
      OR jsonb_typeof(v_row->'weight') IS DISTINCT FROM 'number'
      OR jsonb_typeof(v_row->'has_source_known_issue') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'SCMDB_BLUEPRINT_SYNC_INVALID_REWARD' USING ERRCODE = '22023';
    END IF;
  END LOOP;

  -- Source occurrence identity: unique per dataset.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rewards) AS r
    GROUP BY r->>'source_contract_id', (r->>'source_reward_index')::integer,
      r->>'source_pool_guid', (r->>'source_pool_entry_index')::integer
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'SCMDB_BLUEPRINT_SYNC_DUPLICATE_REWARD_OCCURRENCE' USING ERRCODE = '22023';
  END IF;

  -- LIVE references must resolve inside the same dataset: no fallback, no
  -- synthetic blueprint, no mapping onto a similar blueprint.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rewards) AS r
    LEFT JOIN jsonb_array_elements(p_blueprints) AS b ON b->>'source_guid' = r->>'blueprint_source_guid'
    WHERE b IS NULL
  ) THEN
    RAISE EXCEPTION 'SCMDB_BLUEPRINT_SYNC_REWARD_BLUEPRINT_UNRESOLVED' USING ERRCODE = '22023';
  END IF;

  -- Stable assignments: one reward points to one pool with one set of reward
  -- and contract attributes; one pool entry is one blueprint with one weight;
  -- every reward expands its pool completely (entry positions 0..n-1) and
  -- every use of the same pool expands it to the same length.
  IF EXISTS (
    SELECT 1 FROM (
      SELECT r->>'source_pool_guid' AS pool_guid, count(*) AS entries
      FROM jsonb_array_elements(p_rewards) AS r
      GROUP BY r->>'source_contract_id', (r->>'source_reward_index')::integer, r->>'source_pool_guid'
    ) AS expansion
    GROUP BY expansion.pool_guid
    HAVING count(DISTINCT expansion.entries) <> 1
  ) OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rewards) AS r
    GROUP BY r->>'source_contract_id', (r->>'source_reward_index')::integer
    HAVING count(DISTINCT r->>'source_pool_guid') <> 1
      OR count(DISTINCT r->>'trigger') <> 1
      OR count(DISTINCT (r->>'chance')::numeric) <> 1
      OR max((r->>'source_pool_entry_index')::integer) + 1 <> count(*)
  ) OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rewards) AS r
    GROUP BY r->>'source_contract_id'
    HAVING count(DISTINCT r->>'contract_debug_name') <> 1
      OR count(DISTINCT r->'contract_category') <> 1
      OR count(DISTINCT r->'contract_mission_type') <> 1
  ) OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rewards) AS r
    GROUP BY r->>'source_pool_guid'
    HAVING count(DISTINCT r->>'pool_name') <> 1 OR count(DISTINCT r->>'pool_source') <> 1
  ) OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rewards) AS r
    GROUP BY r->>'source_pool_guid', (r->>'source_pool_entry_index')::integer
    HAVING count(DISTINCT r->>'blueprint_source_guid') <> 1
      OR count(DISTINCT (r->>'weight')::numeric) <> 1
      OR count(DISTINCT (r->>'has_source_known_issue')::boolean) <> 1
  ) THEN
    RAISE EXCEPTION 'SCMDB_BLUEPRINT_SYNC_UNSTABLE_REWARD_ASSIGNMENT' USING ERRCODE = '22023';
  END IF;

  -- duplicateSourceRows: rows that repeat a contract + pool + blueprint
  -- combination. Recomputed here; a mismatch with the declared value fails.
  SELECT count(*) - count(DISTINCT (r->>'source_contract_id', r->>'source_pool_guid', r->>'blueprint_source_guid'))
    INTO v_count FROM jsonb_array_elements(p_rewards) AS r;
  IF v_count <> p_duplicate_source_rows THEN
    RAISE EXCEPTION 'SCMDB_BLUEPRINT_SYNC_DUPLICATE_COUNT_MISMATCH' USING ERRCODE = '22023';
  END IF;

  -- Write phase.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('scmdb_blueprint_catalog:' || p_source || ':' || p_channel, 0));

  SELECT d.* INTO v_existing FROM public.scmdb_blueprint_datasets d
    WHERE d.source = p_source AND d.channel = p_channel AND d.version = p_version FOR UPDATE;
  IF v_existing.id IS NOT NULL AND v_existing.status = 'ACTIVE'
    AND v_existing.catalog_source_file = p_catalog_source_file
    AND v_existing.reward_source_file = p_reward_source_file
    AND v_existing.blueprint_total = p_blueprint_total AND v_existing.blueprint_valid = p_blueprint_valid
    AND v_existing.blueprint_review_required = p_blueprint_review_required
    AND v_existing.reward_total = p_reward_total
    AND v_existing.duplicate_source_rows = p_duplicate_source_rows THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'source_guid', b.source_guid, 'source_tag', c.source_tag,
        'product_entity_class', c.product_entity_class, 'product_name', c.product_name,
        'gear', c.gear, 'type', c.type, 'subtype', c.subtype, 'manufacturer', c.manufacturer,
        'recipe', c.recipe, 'scmdb_is_default', c.scmdb_is_default, 'cig_data_error', c.cig_data_error,
        'scmdb_suggested_name', c.scmdb_suggested_name, 'review_state', c.review_state,
        'issues', to_jsonb(c.issues)) ORDER BY b.source_guid COLLATE "C"), '[]'::jsonb)
      INTO v_stored
    FROM public.scmdb_blueprint_catalog c JOIN public.blueprints b ON b.id = c.blueprint_id
    WHERE c.dataset_id = v_existing.id;
    SELECT coalesce(jsonb_agg(value ORDER BY (value->>'source_guid') COLLATE "C"), '[]'::jsonb)
      INTO v_input FROM jsonb_array_elements(p_blueprints);
    IF v_stored = v_input THEN
      SELECT coalesce(jsonb_agg(jsonb_build_object(
          'source_contract_id', r.source_contract_id, 'source_reward_index', r.source_reward_index,
          'source_pool_guid', r.source_pool_guid, 'source_pool_entry_index', r.source_pool_entry_index,
          'blueprint_source_guid', b.source_guid, 'pool_name', r.pool_name, 'pool_source', r.pool_source,
          'contract_debug_name', r.contract_debug_name, 'contract_category', r.contract_category,
          'contract_mission_type', r.contract_mission_type, 'trigger', r.trigger,
          'chance', r.chance, 'weight', r.weight, 'has_source_known_issue', r.has_source_known_issue)
          ORDER BY r.source_contract_id COLLATE "C", r.source_reward_index,
            r.source_pool_guid COLLATE "C", r.source_pool_entry_index), '[]'::jsonb)
        INTO v_stored
      FROM public.scmdb_blueprint_reward_sources r JOIN public.blueprints b ON b.id = r.blueprint_id
      WHERE r.dataset_id = v_existing.id;
      SELECT coalesce(jsonb_agg(value ORDER BY (value->>'source_contract_id') COLLATE "C",
          (value->>'source_reward_index')::integer, (value->>'source_pool_guid') COLLATE "C",
          (value->>'source_pool_entry_index')::integer), '[]'::jsonb)
        INTO v_input FROM jsonb_array_elements(p_rewards);
      IF v_stored = v_input THEN
        RETURN v_existing.id;
      END IF;
    END IF;
  END IF;

  INSERT INTO public.scmdb_blueprint_datasets (source, channel, version, catalog_source_file,
    reward_source_file, status, blueprint_total, blueprint_valid, blueprint_review_required,
    reward_total, duplicate_source_rows)
  VALUES (p_source, p_channel, p_version, p_catalog_source_file, p_reward_source_file, 'STAGING',
    p_blueprint_total, p_blueprint_valid, p_blueprint_review_required, p_reward_total, p_duplicate_source_rows)
  ON CONFLICT (source, channel, version) DO UPDATE SET
    catalog_source_file = EXCLUDED.catalog_source_file, reward_source_file = EXCLUDED.reward_source_file,
    status = CASE WHEN scmdb_blueprint_datasets.status = 'ACTIVE' THEN 'ACTIVE' ELSE 'STAGING' END, -- 006
    blueprint_total = EXCLUDED.blueprint_total,
    blueprint_valid = EXCLUDED.blueprint_valid, blueprint_review_required = EXCLUDED.blueprint_review_required,
    reward_total = EXCLUDED.reward_total, duplicate_source_rows = EXCLUDED.duplicate_source_rows,
    updated_at = now()
  RETURNING id INTO v_id;

  -- Replacing the catalog rows of this dataset also removes its reward rows.
  DELETE FROM public.scmdb_blueprint_catalog WHERE dataset_id = v_id;

  -- Stable identities are created once and never deleted by a sync.
  INSERT INTO public.blueprints (source, source_guid)
  SELECT 'SCMDB', b->>'source_guid' FROM jsonb_array_elements(p_blueprints) AS b
  ON CONFLICT (source, source_guid) DO NOTHING;

  INSERT INTO public.scmdb_blueprint_catalog (dataset_id, blueprint_id, source_tag, product_entity_class,
    product_name, gear, type, subtype, manufacturer, recipe, scmdb_is_default, cig_data_error,
    scmdb_suggested_name, review_state, issues)
  SELECT v_id, bp.id, b->>'source_tag', b->>'product_entity_class', b->>'product_name', b->>'gear',
    b->>'type', b->>'subtype', b->>'manufacturer', b->'recipe', (b->>'scmdb_is_default')::boolean,
    (b->>'cig_data_error')::boolean, b->>'scmdb_suggested_name', b->>'review_state',
    ARRAY(SELECT jsonb_array_elements_text(b->'issues'))
  FROM jsonb_array_elements(p_blueprints) AS b
  JOIN public.blueprints bp ON bp.source = 'SCMDB' AND bp.source_guid = b->>'source_guid';

  INSERT INTO public.scmdb_blueprint_reward_sources (dataset_id, source_contract_id, source_reward_index,
    source_pool_guid, source_pool_entry_index, blueprint_id, pool_name, pool_source, contract_debug_name,
    contract_category, contract_mission_type, trigger, chance, weight, has_source_known_issue)
  SELECT v_id, r->>'source_contract_id', (r->>'source_reward_index')::integer, r->>'source_pool_guid',
    (r->>'source_pool_entry_index')::integer, bp.id, r->>'pool_name', r->>'pool_source',
    r->>'contract_debug_name', r->>'contract_category', r->>'contract_mission_type', r->>'trigger',
    (r->>'chance')::numeric, (r->>'weight')::numeric, (r->>'has_source_known_issue')::boolean
  FROM jsonb_array_elements(p_rewards) AS r
  JOIN public.blueprints bp ON bp.source = 'SCMDB' AND bp.source_guid = r->>'blueprint_source_guid';

  -- Verify what was stored, not only what was sent.
  IF (SELECT count(*) FROM public.scmdb_blueprint_catalog WHERE dataset_id = v_id) <> p_blueprint_total
    OR (SELECT count(*) FROM public.scmdb_blueprint_reward_sources WHERE dataset_id = v_id) <> p_reward_total THEN
    RAISE EXCEPTION 'SCMDB_BLUEPRINT_SYNC_COUNT_MISMATCH' USING ERRCODE = '22023';
  END IF;
  SELECT count(*) - count(DISTINCT (r.source_contract_id, r.source_pool_guid, r.blueprint_id))
    INTO v_count FROM public.scmdb_blueprint_reward_sources r WHERE r.dataset_id = v_id;
  IF v_count <> p_duplicate_source_rows THEN
    RAISE EXCEPTION 'SCMDB_BLUEPRINT_SYNC_DUPLICATE_COUNT_MISMATCH' USING ERRCODE = '22023';
  END IF;

  UPDATE public.scmdb_blueprint_datasets SET status = 'SUPERSEDED', updated_at = now()
    WHERE source = p_source AND channel = p_channel AND status = 'ACTIVE' AND id <> v_id;
  UPDATE public.scmdb_blueprint_datasets SET status = 'ACTIVE', updated_at = now() WHERE id = v_id;
  RETURN v_id;
END;
$$;

-- ---------------------------------------------------------------------------
-- Fabricator source of the ACTIVE dataset: the two SCMDB documents it reads.
-- content_id changes with every stored content, so a web process knows when to
-- read again. Written only by the functions below.
-- ---------------------------------------------------------------------------
CREATE TABLE public.scmdb_fabricator_sources (
  dataset_id uuid PRIMARY KEY REFERENCES public.scmdb_blueprint_datasets(id) ON DELETE CASCADE,
  content_id uuid NOT NULL DEFAULT gen_random_uuid(),
  blueprint_document jsonb NOT NULL CHECK (jsonb_typeof(blueprint_document) = 'object'),
  item_document jsonb NOT NULL CHECK (jsonb_typeof(item_document) = 'object')
);
ALTER TABLE public.scmdb_fabricator_sources ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.scmdb_fabricator_sources FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.scmdb_fabricator_sources TO authenticated;
CREATE POLICY scmdb_fabricator_sources_read ON public.scmdb_fabricator_sources
  FOR SELECT TO authenticated USING (true);

-- ---------------------------------------------------------------------------
-- Record of the publications. previous_content is what was active before, kept
-- for the newest publication only: it is the way back.
-- operation_id is chosen by the run that publishes: it proves whose publication
-- this is, which a checksum cannot. stored_at and stored_sha256 are the
-- dataset's updated_at and the checksum of what the tables held right after the
-- write: a later import or edit of the same dataset differs from them. Neither is
-- ever changed. returned_at is the dataset's updated_at of the last way back that
-- made this publication the active one again.
-- ---------------------------------------------------------------------------
CREATE TABLE private.scmdb_publications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  operation_id uuid NOT NULL UNIQUE,
  dataset_id uuid NOT NULL REFERENCES public.scmdb_blueprint_datasets(id) ON DELETE CASCADE,
  version text NOT NULL,
  source_revision text NOT NULL CHECK (source_revision ~ '^[0-9a-f]{40}$'),
  source_committed_at timestamptz NOT NULL CHECK (isfinite(source_committed_at)),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  stored_at timestamptz NOT NULL,
  stored_sha256 text NOT NULL,
  returned_at timestamptz,
  previous_publication_id bigint,
  previous_content jsonb,
  restored_at timestamptz,
  restore_reason text CHECK (length(restore_reason) <= 500)
);

-- The newest source revision accepted so far, with all its ancestors (git
-- rev-list). It also moves when the content was unchanged and stays after a way
-- back, so an older revision is recognised whatever its commit time says.
CREATE TABLE private.scmdb_source_head (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision text NOT NULL,
  history text[] NOT NULL CHECK (history[1] = revision),
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- SHA-256 of the publisher token and the name of this database, so a mix-up of
-- the two targets is noticed before a write. One row; no row: nothing is allowed.
CREATE TABLE private.scmdb_publisher (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  target text NOT NULL CHECK (target IN ('DEVELOP', 'PRODUCTION')),
  token_sha256 text NOT NULL CHECK (token_sha256 ~ '^[0-9a-f]{64}$')
);
ALTER TABLE private.scmdb_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.scmdb_publisher ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.scmdb_source_head ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.scmdb_publications, private.scmdb_publisher, private.scmdb_source_head FROM PUBLIC, anon, authenticated, service_role;

-- Operator function, called by the database owner only. Enters or replaces the
-- token; NULL withdraws it and stops every publication at once.
CREATE FUNCTION private.scmdb_publisher_set(p_target text, p_token_sha256 text) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  DELETE FROM private.scmdb_publisher;
  IF p_token_sha256 IS NOT NULL THEN
    INSERT INTO private.scmdb_publisher (target, token_sha256) VALUES (p_target, p_token_sha256);
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- Internal helpers (schema private, no EXECUTE for application roles)
-- ---------------------------------------------------------------------------

-- The token travels in a request header, so the publishable key is enough as
-- API key and no key with general write access leaves the database.
CREATE FUNCTION private.scmdb_publisher_check() RETURNS void
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_token text := nullif(pg_catalog.current_setting('request.headers', true), '')::json ->> 'x-vector-publish-token';
BEGIN
  IF v_token IS NULL OR NOT EXISTS (SELECT 1 FROM private.scmdb_publisher p
    WHERE p.token_sha256 = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_token, 'UTF8')), 'hex')) THEN
    RAISE EXCEPTION 'SCMDB_PUBLISH_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
END;
$$;

-- The stored content of one dataset in the form in which it is published, read
-- from the tables the web reads.
CREATE FUNCTION private.scmdb_content(p_dataset uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT pg_catalog.jsonb_build_object(
    'catalog', pg_catalog.jsonb_build_object(
      'p_source', d.source, 'p_channel', d.channel, 'p_version', d.version,
      'p_catalog_source_file', d.catalog_source_file, 'p_reward_source_file', d.reward_source_file,
      'p_blueprint_total', d.blueprint_total, 'p_blueprint_valid', d.blueprint_valid,
      'p_blueprint_review_required', d.blueprint_review_required,
      'p_reward_total', d.reward_total, 'p_duplicate_source_rows', d.duplicate_source_rows,
      'p_blueprints', (SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'source_guid', b.source_guid, 'source_tag', c.source_tag,
          'product_entity_class', c.product_entity_class, 'product_name', c.product_name,
          'gear', c.gear, 'type', c.type, 'subtype', c.subtype, 'manufacturer', c.manufacturer,
          'recipe', c.recipe, 'scmdb_is_default', c.scmdb_is_default, 'cig_data_error', c.cig_data_error,
          'scmdb_suggested_name', c.scmdb_suggested_name, 'review_state', c.review_state,
          'issues', pg_catalog.to_jsonb(c.issues)) ORDER BY b.source_guid COLLATE "C"), '[]'::jsonb)
        FROM public.scmdb_blueprint_catalog c JOIN public.blueprints b ON b.id = c.blueprint_id
        WHERE c.dataset_id = d.id),
      'p_rewards', (SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'source_contract_id', r.source_contract_id, 'source_reward_index', r.source_reward_index,
          'source_pool_guid', r.source_pool_guid, 'source_pool_entry_index', r.source_pool_entry_index,
          'blueprint_source_guid', b.source_guid, 'pool_name', r.pool_name, 'pool_source', r.pool_source,
          'contract_debug_name', r.contract_debug_name, 'contract_category', r.contract_category,
          'contract_mission_type', r.contract_mission_type, 'trigger', r.trigger,
          'chance', r.chance, 'weight', r.weight, 'has_source_known_issue', r.has_source_known_issue)
          ORDER BY r.source_contract_id COLLATE "C", r.source_reward_index,
            r.source_pool_guid COLLATE "C", r.source_pool_entry_index), '[]'::jsonb)
        FROM public.scmdb_blueprint_reward_sources r JOIN public.blueprints b ON b.id = r.blueprint_id
        WHERE r.dataset_id = d.id)),
    'fabricator', (SELECT pg_catalog.jsonb_build_object('blueprints', f.blueprint_document, 'items', f.item_document)
      FROM public.scmdb_fabricator_sources f WHERE f.dataset_id = d.id))
  FROM public.scmdb_blueprint_datasets d WHERE d.id = p_dataset
$$;

-- Makes one complete content the active one and proves it from the tables. Any
-- difference ends the transaction, so the previous content stays.
CREATE FUNCTION private.scmdb_activate(p_content jsonb) RETURNS uuid
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  c jsonb := p_content -> 'catalog';
  v_fabricator jsonb := nullif(p_content -> 'fabricator', 'null'::jsonb);
  v_id uuid;
BEGIN
  v_id := public.sync_scmdb_blueprint_catalog(
    c ->> 'p_source', c ->> 'p_channel', c ->> 'p_version', c ->> 'p_catalog_source_file', c ->> 'p_reward_source_file',
    (c ->> 'p_blueprint_total')::integer, (c ->> 'p_blueprint_valid')::integer,
    (c ->> 'p_blueprint_review_required')::integer, (c ->> 'p_reward_total')::integer,
    (c ->> 'p_duplicate_source_rows')::integer, c -> 'p_blueprints', c -> 'p_rewards');
  DELETE FROM public.scmdb_fabricator_sources;
  IF v_fabricator IS NOT NULL THEN
    INSERT INTO public.scmdb_fabricator_sources (dataset_id, blueprint_document, item_document)
    VALUES (v_id, v_fabricator -> 'blueprints', v_fabricator -> 'items');
  END IF;
  IF private.scmdb_content(v_id) IS DISTINCT FROM p_content THEN
    RAISE EXCEPTION 'SCMDB_PUBLISH_READBACK_MISMATCH';
  END IF;
  RETURN v_id;
END;
$$;

-- The same lock as in the import, taken first: one publication at a time. The
-- tables may also be written without the import and its lock (service_role), so
-- nobody changes them between the comparison and the write.
CREATE FUNCTION private.scmdb_publication_lock() RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('scmdb_blueprint_catalog:SCMDB:LIVE', 0));
  LOCK TABLE public.scmdb_blueprint_datasets, public.scmdb_blueprint_catalog, public.scmdb_blueprint_reward_sources,
    public.scmdb_fabricator_sources IN SHARE ROW EXCLUSIVE MODE;
END;
$$;

CREATE FUNCTION private.scmdb_stored_sha256(p_dataset uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(private.scmdb_content(p_dataset)::text, 'UTF8')), 'hex')
$$;

-- The publication whose content is the active one. No row when the active
-- dataset was written by anything else since: a direct import of the same version
-- changes updated_at, an edit of a single row or document only the checksum.
CREATE FUNCTION private.scmdb_active_publication() RETURNS SETOF private.scmdb_publications
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT l.* FROM public.scmdb_blueprint_datasets d
  CROSS JOIN LATERAL (SELECT p.* FROM private.scmdb_publications p
    WHERE p.dataset_id = d.id AND p.restored_at IS NULL ORDER BY p.id DESC LIMIT 1) l
  WHERE d.source = 'SCMDB' AND d.channel = 'LIVE' AND d.status = 'ACTIVE'
    AND coalesce(l.returned_at, l.stored_at) = d.updated_at AND l.stored_sha256 = private.scmdb_stored_sha256(d.id)
$$;

CREATE FUNCTION private.scmdb_source_accept(p_history text[]) RETURNS void
LANGUAGE sql SET search_path = '' AS $$
  INSERT INTO private.scmdb_source_head (revision, history) VALUES (p_history[1], p_history)
  ON CONFLICT (singleton) DO UPDATE SET revision = EXCLUDED.revision, history = EXCLUDED.history, accepted_at = clock_timestamp()
$$;

-- ---------------------------------------------------------------------------
-- The three functions of the automatic run
-- ---------------------------------------------------------------------------

-- What is active now. With p_with_content also the complete stored content. The
-- publication fields are null when the active content is not that of a publication.
CREATE FUNCTION public.get_scmdb_live_publication_v1(p_with_content boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET statement_timeout = '180s' AS $$
DECLARE
  v_active public.scmdb_blueprint_datasets;
  v_last private.scmdb_publications;
BEGIN
  PERFORM private.scmdb_publisher_check();
  SELECT * INTO v_active FROM public.scmdb_blueprint_datasets d
  WHERE d.source = 'SCMDB' AND d.channel = 'LIVE' AND d.status = 'ACTIVE';
  SELECT * INTO v_last FROM private.scmdb_active_publication();
  RETURN pg_catalog.jsonb_build_object(
    'target', (SELECT p.target FROM private.scmdb_publisher p),
    'dataset_id', v_active.id, 'version', v_active.version,
    'publication_id', v_last.id, 'operation_id', v_last.operation_id, 'content_sha256', v_last.content_sha256, 'source_revision', v_last.source_revision,
    'content', CASE WHEN p_with_content THEN private.scmdb_content(v_active.id) END);
END;
$$;

-- p_content is the exact published text, so its checksum is checked here and is
-- the same on every target. p_source_history is the source revision followed by
-- all its ancestors. p_operation_id is new for every run and the same for every
-- repeat of its request.
CREATE FUNCTION public.publish_scmdb_live_v1(
  p_content text, p_content_sha256 text, p_source_revision text, p_source_committed_at timestamptz,
  p_source_history text[], p_operation_id uuid, p_retry_restored boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET statement_timeout = '180s' AS $$
DECLARE
  v_content jsonb;
  v_catalog jsonb;
  v_blueprints jsonb;
  v_items jsonb;
  v_version text;
  v_active public.scmdb_blueprint_datasets;
  v_last private.scmdb_publications;
  v_own private.scmdb_publications;
  v_head private.scmdb_source_head;
  v_source text;
  v_before jsonb;
  v_id uuid;
  v_publication bigint;
BEGIN
  PERFORM private.scmdb_publisher_check();
  IF p_content IS NULL OR p_source_revision IS NULL OR p_source_revision !~ '^[0-9a-f]{40}$'
    OR p_source_committed_at IS NULL OR p_source_committed_at > pg_catalog.clock_timestamp() + interval '1 day'
    OR p_operation_id IS NULL OR p_source_history[1] IS DISTINCT FROM p_source_revision
    OR EXISTS (SELECT 1 FROM pg_catalog.unnest(p_source_history) h WHERE h IS NULL OR h !~ '^[0-9a-f]{40}$') THEN
    RAISE EXCEPTION 'SCMDB_PUBLISH_INVALID' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_content, 'UTF8')), 'hex')
    IS DISTINCT FROM p_content_sha256 THEN
    RAISE EXCEPTION 'SCMDB_PUBLISH_CHECKSUM_MISMATCH' USING ERRCODE = '22023';
  END IF;

  v_content := p_content::jsonb;
  v_catalog := v_content -> 'catalog';
  v_blueprints := v_content -> 'fabricator' -> 'blueprints';
  v_items := v_content -> 'fabricator' -> 'items';
  v_version := v_catalog ->> 'p_version';
  -- One LIVE dataset, complete and from one version only.
  IF v_version IS NULL OR v_version !~ '^\d{1,4}\.\d{1,4}\.\d{1,4}-live\.\d{1,18}$'
    OR v_catalog ->> 'p_channel' IS DISTINCT FROM 'LIVE'
    OR v_catalog ->> 'p_catalog_source_file' IS DISTINCT FROM 'crafting_blueprints-' || v_version || '.json'
    OR v_catalog ->> 'p_reward_source_file' IS DISTINCT FROM 'merged-' || v_version || '.json'
    OR coalesce(pg_catalog.jsonb_array_length(v_catalog -> 'p_blueprints'), 0) = 0
    OR coalesce(pg_catalog.jsonb_array_length(v_catalog -> 'p_rewards'), 0) = 0
    OR v_blueprints ->> 'version' IS DISTINCT FROM v_version OR v_items ->> 'version' IS DISTINCT FROM v_version
    OR coalesce(pg_catalog.jsonb_array_length(v_items -> 'items'), 0) = 0
    OR (SELECT pg_catalog.array_agg(b ->> 'guid' ORDER BY b ->> 'guid') FROM pg_catalog.jsonb_array_elements(v_blueprints -> 'blueprints') b)
      IS DISTINCT FROM
      (SELECT pg_catalog.array_agg(b ->> 'source_guid' ORDER BY b ->> 'source_guid') FROM pg_catalog.jsonb_array_elements(v_catalog -> 'p_blueprints') b) THEN
    RAISE EXCEPTION 'SCMDB_PUBLISH_INCONSISTENT' USING ERRCODE = '22023';
  END IF;

  PERFORM private.scmdb_publication_lock();
  SELECT * INTO v_active FROM public.scmdb_blueprint_datasets d
  WHERE d.source = 'SCMDB' AND d.channel = 'LIVE' AND d.status = 'ACTIVE' FOR UPDATE;
  SELECT * INTO v_last FROM private.scmdb_active_publication();

  -- A repeat of a request that had arrived. It never writes a second time.
  SELECT * INTO v_own FROM private.scmdb_publications p WHERE p.operation_id = p_operation_id;
  IF v_own.id IS NOT NULL THEN
    IF v_own.content_sha256 <> p_content_sha256 THEN
      RAISE EXCEPTION 'SCMDB_PUBLISH_INVALID' USING ERRCODE = '22023';
    ELSIF v_own.restored_at IS NOT NULL THEN
      RAISE EXCEPTION 'SCMDB_PUBLISH_RESTORED_BEFORE' USING ERRCODE = '22023';
    ELSIF v_own.id IS DISTINCT FROM v_last.id THEN
      RAISE EXCEPTION 'SCMDB_PUBLISH_OVERTAKEN' USING ERRCODE = '22023';
    END IF;
    RETURN pg_catalog.jsonb_build_object('result', 'PUBLISHED', 'dataset_id', v_own.dataset_id, 'version', v_own.version,
      'publication_id', v_own.id, 'operation_id', v_own.operation_id);
  END IF;

  -- Where this revision stands to the newest accepted one: by ancestry, never by time.
  SELECT * INTO v_head FROM private.scmdb_source_head;
  v_source := CASE
    WHEN v_head.revision IS NULL THEN 'FIRST'
    WHEN v_head.revision = p_source_revision THEN 'SAME'
    WHEN p_source_revision = ANY (v_head.history) THEN 'OLDER'
    WHEN v_head.revision = ANY (p_source_history) THEN 'NEWER'
    ELSE 'DIVERGED' END;
  -- Both also for the same content: a run that ends well lets the next target follow.
  IF v_source = 'OLDER' THEN
    RAISE EXCEPTION 'SCMDB_PUBLISH_STALE' USING ERRCODE = '22023';
  END IF;
  -- The source history was rewritten. Only a newer build proves newer data then.
  IF v_source = 'DIVERGED' AND v_version = v_active.version THEN
    RAISE EXCEPTION 'SCMDB_PUBLISH_DIVERGED' USING ERRCODE = '22023';
  END IF;
  v_before := private.scmdb_content(v_active.id);

  -- The same content is never written again. A newer revision is remembered all the same.
  IF v_before = v_content THEN
    IF v_source IN ('FIRST', 'NEWER') THEN
      PERFORM private.scmdb_source_accept(p_source_history);
    END IF;
    RETURN pg_catalog.jsonb_build_object('result', 'UNCHANGED', 'dataset_id', v_active.id, 'version', v_version,
      'publication_id', v_last.id, 'operation_id', v_last.operation_id, 'source', v_source);
  END IF;

  IF v_active.id IS NOT NULL THEN
    -- Never back to an older build.
    IF pg_catalog.split_part(v_version, '-live.', 2)::bigint
        < pg_catalog.split_part(v_active.version, '-live.', 2)::bigint THEN
      RAISE EXCEPTION 'SCMDB_PUBLISH_STALE' USING ERRCODE = '22023';
    END IF;
    -- The same build number under another version name is a mixed source.
    IF v_version <> v_active.version AND pg_catalog.split_part(v_version, '-live.', 2)::bigint
        = pg_catalog.split_part(v_active.version, '-live.', 2)::bigint THEN
      RAISE EXCEPTION 'SCMDB_PUBLISH_INCONSISTENT' USING ERRCODE = '22023';
    END IF;
    -- Fewer than half of the blueprints or rewards is a cut-off source, not a
    -- game change. Every smaller difference is a regular one.
    IF (v_catalog ->> 'p_blueprint_total')::bigint * 2 < v_active.blueprint_total
      OR (v_catalog ->> 'p_reward_total')::bigint * 2 < v_active.reward_total THEN
      RAISE EXCEPTION 'SCMDB_PUBLISH_INCOMPLETE' USING ERRCODE = '22023';
    END IF;
  END IF;
  -- What was taken back after its check does not come back by itself.
  IF p_retry_restored IS NOT TRUE AND EXISTS (SELECT 1 FROM private.scmdb_publications p
    WHERE p.content_sha256 = p_content_sha256 AND p.restored_at IS NOT NULL) THEN
    RAISE EXCEPTION 'SCMDB_PUBLISH_RESTORED_BEFORE' USING ERRCODE = '22023';
  END IF;

  v_id := private.scmdb_activate(v_content);
  UPDATE private.scmdb_publications SET previous_content = NULL WHERE previous_content IS NOT NULL;
  INSERT INTO private.scmdb_publications (operation_id, dataset_id, version, source_revision, source_committed_at,
    content_sha256, stored_at, stored_sha256, previous_publication_id, previous_content)
  VALUES (p_operation_id, v_id, v_version, p_source_revision, p_source_committed_at, p_content_sha256,
    (SELECT d.updated_at FROM public.scmdb_blueprint_datasets d WHERE d.id = v_id), private.scmdb_stored_sha256(v_id),
    v_last.id, v_before)
  RETURNING id INTO v_publication;
  PERFORM private.scmdb_source_accept(p_source_history);
  RETURN pg_catalog.jsonb_build_object('result', 'PUBLISHED', 'dataset_id', v_id, 'version', v_version,
    'previous_version', v_active.version, 'publication_id', v_publication, 'operation_id', p_operation_id, 'source', v_source);
END;
$$;

-- Takes the newest publication back when its check afterwards failed. It names
-- the publication and the operation that wrote it, so it can undo neither a later
-- one nor that of another run. Under the lock of the import it also proves that
-- the tables still hold exactly what this publication wrote.
CREATE FUNCTION public.restore_scmdb_live_v1(p_publication_id bigint, p_operation_id uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET statement_timeout = '180s' AS $$
DECLARE
  v_publication private.scmdb_publications;
  v_id uuid;
BEGIN
  PERFORM private.scmdb_publisher_check();
  PERFORM private.scmdb_publication_lock();
  SELECT * INTO v_publication FROM private.scmdb_publications p ORDER BY p.id DESC LIMIT 1 FOR UPDATE;
  IF v_publication.id IS DISTINCT FROM p_publication_id
    OR v_publication.operation_id IS DISTINCT FROM p_operation_id OR v_publication.restored_at IS NOT NULL
    OR v_publication.previous_content IS NULL
    OR NOT EXISTS (SELECT 1 FROM public.scmdb_blueprint_datasets d
      WHERE d.id = v_publication.dataset_id AND d.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'SCMDB_RESTORE_REFUSED' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM private.scmdb_active_publication() a WHERE a.id = v_publication.id) THEN
    RAISE EXCEPTION 'SCMDB_RESTORE_CHANGED' USING ERRCODE = '22023';
  END IF;
  v_id := private.scmdb_activate(v_publication.previous_content);
  UPDATE private.scmdb_publications SET restored_at = pg_catalog.clock_timestamp(),
    restore_reason = pg_catalog.left(p_reason, 500), previous_content = NULL WHERE id = v_publication.id;
  -- What was active before is active again. Its publication is the active one again only if it
  -- was that before and the content is still the one it wrote; its own record stays as it is.
  UPDATE private.scmdb_publications SET returned_at = (SELECT d.updated_at FROM public.scmdb_blueprint_datasets d WHERE d.id = v_id)
  WHERE id = v_publication.previous_publication_id AND dataset_id = v_id AND stored_sha256 = private.scmdb_stored_sha256(v_id);
  RETURN pg_catalog.jsonb_build_object('result', 'RESTORED', 'dataset_id', v_id,
    'version', (SELECT d.version FROM public.scmdb_blueprint_datasets d WHERE d.id = v_id));
END;
$$;

-- Explicit, independent of default privileges.
DO $$
DECLARE
  v_function regprocedure;
BEGIN
  FOR v_function IN SELECT p.oid FROM pg_catalog.pg_proc p
    WHERE (p.pronamespace = 'private'::regnamespace AND p.proname IN ('scmdb_publisher_set', 'scmdb_publisher_check',
      'scmdb_content', 'scmdb_activate', 'scmdb_publication_lock', 'scmdb_active_publication', 'scmdb_source_accept',
      'scmdb_stored_sha256'))
      OR (p.pronamespace = 'public'::regnamespace AND p.proname IN ('get_scmdb_live_publication_v1',
        'publish_scmdb_live_v1', 'restore_scmdb_live_v1'))
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', v_function);
  END LOOP;
END;
$$;
-- anon is the role of the publishable key; the token decides.
GRANT EXECUTE ON FUNCTION public.get_scmdb_live_publication_v1(boolean),
  public.publish_scmdb_live_v1(text, text, text, timestamptz, text[], uuid, boolean),
  public.restore_scmdb_live_v1(bigint, uuid, text) TO anon;

NOTIFY pgrst, 'reload schema';

COMMIT;
