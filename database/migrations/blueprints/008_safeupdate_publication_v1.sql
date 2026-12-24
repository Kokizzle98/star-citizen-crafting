-- Automatic publication with `safeupdate`: no UPDATE or DELETE without WHERE.
--
-- Repository migration only. It is not applied to any database by this file's
-- presence; every hosted database needs the approval of
-- docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md.
-- Needs 004, 006 and 007; it is applied after them. README.md, section 008.
--
-- Hosted, the API loads the extension safeupdate into its sessions. It refuses
-- every UPDATE and DELETE without WHERE with SQLSTATE 21000, also inside a
-- function and whatever role that runs as. The protection stays. The six
-- functions with such a statement name their rows instead; the changed lines
-- are marked "008". No data, right, table or trigger changes.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE
  v text;
BEGIN
  IF to_regclass('private.blueprint_before_008') IS NOT NULL THEN
    RAISE EXCEPTION 'BLUEPRINT_SAFEUPDATE_ALREADY_APPLIED';
  END IF;
  -- Six functions are replaced below, so they must be exactly those of 004, 006 and 007.
  SELECT string_agg(f.signature, ', ') INTO v FROM (VALUES
      ('private.blueprint_count_dataset()', 'd2099b42e28f01ae28f7adb159683623'),
      ('private.blueprint_window_open(text, timestamptz, text, timestamptz)', '3181a812d69aa91b209d165cc3d5bddf'),
      ('private.blueprint_window_close()', '54bafc5fe435c943f1876fb3301e623b'),
      ('private.scmdb_publisher_set(text, text)', '9a0683a75d41c1aaf5c468e5099e87a0'),
      ('private.scmdb_activate(jsonb)', 'fbad5ccaad9e27611b06ba43d2d861e8'),
      ('private.blueprint_catalog_changed()', '912b8c8454e91f078edb2cc420117bd0')
    ) AS f(signature, source)
  LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(f.signature)
  WHERE p.oid IS NULL OR pg_catalog.md5(pg_catalog.replace(p.prosrc, E'\r', '')) <> f.source;
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'BLUEPRINT_SAFEUPDATE_PRECONDITION_FAILED: not as in blueprints/004, 006 and 007: %', v;
  END IF;
END;
$$;

-- What the way back puts back: the six functions exactly as they are now.
CREATE TABLE private.blueprint_before_008 (
  signature text PRIMARY KEY,
  statement text NOT NULL
);
ALTER TABLE private.blueprint_before_008 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.blueprint_before_008 FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO private.blueprint_before_008 (signature, statement)
  SELECT f, pg_get_functiondef(f::regprocedure) FROM unnest(ARRAY[
      'private.blueprint_count_dataset()',
      'private.blueprint_window_open(text, timestamptz, text, timestamptz)',
      'private.blueprint_window_close()',
      'private.scmdb_publisher_set(text, text)',
      'private.scmdb_activate(jsonb)',
      'private.blueprint_catalog_changed()']) f;

-- CREATE OR REPLACE keeps owner and rights.

-- From 004 ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.blueprint_count_dataset() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_old text;
  v_new text;
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.source = 'SCMDB' AND OLD.channel = 'LIVE' AND OLD.status = 'ACTIVE' THEN
    v_old := OLD.version;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.source = 'SCMDB' AND NEW.channel = 'LIVE' AND NEW.status = 'ACTIVE' THEN
    v_new := NEW.version;
  END IF;
  IF v_old IS DISTINCT FROM v_new THEN
    UPDATE private.blueprint_release_counter SET generation = generation + 1 WHERE singleton; -- 008
    IF v_old IS NOT NULL THEN
      UPDATE private.blueprint_release_windows w SET revoked_at = pg_catalog.clock_timestamp()
      WHERE w.dataset_id = OLD.id AND w.revoked_at IS NULL;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION private.blueprint_window_open(
  p_dataset text, p_valid_until timestamptz, p_source text, p_opened_at timestamptz DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_dataset uuid;
  v_now timestamptz;
  v_window private.blueprint_release_windows;
BEGIN
  SELECT d.id INTO v_dataset FROM public.scmdb_blueprint_datasets d
  WHERE d.source = 'SCMDB' AND d.channel = 'LIVE' AND d.status = 'ACTIVE' AND d.version = p_dataset FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'WINDOW_DATASET_NOT_ACTIVE'; END IF;
  UPDATE private.blueprint_release_counter SET generation = generation + 1 WHERE singleton; -- 008
  -- Milliseconds, as in the answers. Rounded up: not before this moment.
  v_now := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp()) + interval '1 millisecond';
  UPDATE private.blueprint_release_windows w SET revoked_at = v_now
  WHERE w.dataset_id = v_dataset AND w.revoked_at IS NULL;
  INSERT INTO private.blueprint_release_windows (dataset_id, opened_at, valid_until, source, created_at)
  VALUES (v_dataset, coalesce(p_opened_at, v_now), p_valid_until, p_source, v_now)
  RETURNING * INTO v_window;
  RETURN private.blueprint_window_status(v_window, v_now);
END;
$$;

CREATE OR REPLACE FUNCTION private.blueprint_window_close() RETURNS text
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_window private.blueprint_release_windows;
  v_now timestamptz;
BEGIN
  PERFORM 1 FROM private.blueprint_release_counter FOR UPDATE;
  v_window := private.blueprint_current_window();
  v_now := pg_catalog.clock_timestamp();
  IF private.blueprint_window_status(v_window, v_now) IN ('OPEN', 'PENDING') THEN
    UPDATE private.blueprint_release_windows w SET revoked_at = v_now WHERE w.id = v_window.id
    RETURNING * INTO v_window;
    UPDATE private.blueprint_release_counter SET generation = generation + 1 WHERE singleton; -- 008
  END IF;
  RETURN private.blueprint_window_status(v_window, v_now);
END;
$$;

-- From 006 ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.scmdb_publisher_set(p_target text, p_token_sha256 text) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  DELETE FROM private.scmdb_publisher WHERE singleton; -- 008
  IF p_token_sha256 IS NOT NULL THEN
    INSERT INTO private.scmdb_publisher (target, token_sha256) VALUES (p_target, p_token_sha256);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION private.scmdb_activate(p_content jsonb) RETURNS uuid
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
  -- 008: the documents belong to the LIVE dataset that was active until now. Those of every LIVE dataset
  -- go, also one that a direct import has replaced since; a content without documents leaves none behind.
  DELETE FROM public.scmdb_fabricator_sources f USING public.scmdb_blueprint_datasets d
  WHERE d.id = f.dataset_id AND d.source = c ->> 'p_source' AND d.channel = c ->> 'p_channel';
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

-- From 007 ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.blueprint_catalog_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_datasets uuid[];
BEGIN
  IF TG_OP = 'TRUNCATE' OR TG_TABLE_NAME = 'blueprints' THEN
    -- 008: every dataset that exists. TRUNCATE empties all of them. A statement trigger before the
    -- change of a GUID does not know the rows, and it stays one: the lock comes before that of the
    -- blueprint, as in commit. A row that is left of a deleted dataset is no revision any more.
    UPDATE private.blueprint_catalog_contents c SET content_id = pg_catalog.gen_random_uuid()
    WHERE c.dataset_id IN (SELECT d.id FROM public.scmdb_blueprint_datasets d);
    RETURN NULL;
  ELSIF TG_OP = 'INSERT' THEN
    v_datasets := ARRAY(SELECT DISTINCT n.dataset_id FROM new_rows n);
  ELSIF TG_OP = 'DELETE' THEN
    v_datasets := ARRAY(SELECT DISTINCT o.dataset_id FROM old_rows o);
  ELSE
    -- An update that leaves every row as it was is no change.
    v_datasets := ARRAY(SELECT x.dataset_id FROM (TABLE old_rows EXCEPT TABLE new_rows) x
      UNION SELECT y.dataset_id FROM (TABLE new_rows EXCEPT TABLE old_rows) y);
  END IF;
  INSERT INTO private.blueprint_catalog_contents (dataset_id)
    SELECT d FROM pg_catalog.unnest(v_datasets) d ORDER BY d
  ON CONFLICT (dataset_id) DO UPDATE SET content_id = pg_catalog.gen_random_uuid();
  RETURN NULL;
END;
$$;

COMMIT;
