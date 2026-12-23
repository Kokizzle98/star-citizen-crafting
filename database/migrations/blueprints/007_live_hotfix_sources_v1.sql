-- Automatic finds from LIVE and HOTFIX in one regular state per player.
--
-- Repository migration only. It is not applied to any database by this file's
-- presence; every hosted database needs the approval of
-- docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md.
-- Rules: BLUEPRINT_SYNC_V1.md, section "LIVE and HOTFIX". Needs 004, not 006.
--
-- HOTFIX is a second place a find may come from, nothing more: the same catalog,
-- the same release, the same entry. No release is opened, no counter moves and
-- no stored entry changes.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE
  v text;
BEGIN
  IF to_regclass('private.blueprint_before_007') IS NOT NULL THEN
    RAISE EXCEPTION 'BLUEPRINT_HOTFIX_ALREADY_APPLIED';
  END IF;
  -- Three functions are replaced below, so they must be exactly those of 004.
  SELECT string_agg(f.signature, ', ') INTO v FROM (VALUES
      ('private.blueprint_sync_fields(bigint, private.blueprint_release_windows, timestamptz)', '326b8fa4335b13b92bbdfd27e51038b2'),
      ('public.prepare_blueprint_sync_v1(jsonb)', '4a0a9085b6ecf482fc4e428686ef2dce'),
      ('public.commit_blueprint_import_v1(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb)', '02eb9d42d992a425fb9cea8da17b1ef8')
    ) AS f(signature, source)
  LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(f.signature)
  WHERE p.oid IS NULL OR pg_catalog.md5(pg_catalog.replace(p.prosrc, E'\r', '')) <> f.source;
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'BLUEPRINT_HOTFIX_PRECONDITION_FAILED: not as in blueprints/004: %', v;
  END IF;
  -- The second form is what the way back leaves when HOTFIX entries exist.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c
    WHERE c.conrelid = 'public.player_blueprint_states'::regclass AND c.conname = 'player_blueprint_states_source_check'
      AND pg_catalog.pg_get_constraintdef(c.oid) IN (
        'CHECK ((((recording_provenance = ''MANUAL''::text) AND (technical_source = ''WEB_UI''::text)) OR ((recording_provenance = ''WATCHER''::text) AND (technical_source = ''GAME_LOG_LIVE''::text))))',
        'CHECK ((((recording_provenance = ''MANUAL''::text) AND (technical_source = ''WEB_UI''::text)) OR ((recording_provenance = ''WATCHER''::text) AND (technical_source = ANY (ARRAY[''GAME_LOG_LIVE''::text, ''GAME_LOG_HOTFIX''::text])))))')) THEN
    RAISE EXCEPTION 'BLUEPRINT_HOTFIX_PRECONDITION_FAILED: player_blueprint_states_source_check';
  END IF;
END;
$$;

-- What the way back puts back: the three functions exactly as they are now.
CREATE TABLE private.blueprint_before_007 (
  position integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  statement text NOT NULL
);
ALTER TABLE private.blueprint_before_007 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.blueprint_before_007 FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO private.blueprint_before_007 (statement)
  SELECT pg_get_functiondef(f) FROM unnest(ARRAY[
    'private.blueprint_sync_fields(bigint, private.blueprint_release_windows, timestamptz)',
    'public.prepare_blueprint_sync_v1(jsonb)',
    'public.commit_blueprint_import_v1(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb)']::regprocedure[]) f;

ALTER TABLE public.player_blueprint_states
  DROP CONSTRAINT player_blueprint_states_source_check,
  ADD CONSTRAINT player_blueprint_states_source_check CHECK (
    (recording_provenance = 'MANUAL' AND technical_source = 'WEB_UI') OR
    (recording_provenance = 'WATCHER' AND technical_source IN ('GAME_LOG_LIVE', 'GAME_LOG_HOTFIX'))
  );

-- A pin remembers which content of the catalog it was issued for. NULL: issued
-- before this migration; such a pin asks the client to prepare again.
ALTER TABLE public.blueprint_read_pins ADD COLUMN catalog_revision text;

-- ---------------------------------------------------------------------------
-- Internal helpers (schema private, no EXECUTE for application roles)
-- ---------------------------------------------------------------------------

-- The only list of accepted sources: reported in the answers, checked in commit.
CREATE FUNCTION private.blueprint_watcher_sources() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY['GAME_LOG_LIVE', 'GAME_LOG_HOTFIX']
$$;

-- Which content of a dataset the catalog holds now: a new random value with every
-- change of its rows, whoever makes it, so no value ever comes back. A table of
-- its own, because the publication of 006 locks the dataset and catalog tables;
-- without a foreign key, because the rows of a deleted dataset are removed too.
CREATE TABLE private.blueprint_catalog_contents (
  dataset_id uuid PRIMARY KEY,
  content_id uuid NOT NULL DEFAULT gen_random_uuid()
);
ALTER TABLE private.blueprint_catalog_contents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.blueprint_catalog_contents FROM PUBLIC, anon, authenticated, service_role;

-- Runs in the statement that writes the catalog, so both become visible together.
-- service_role may write these rows directly; it needs no right on the table above.
CREATE FUNCTION private.blueprint_catalog_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_datasets uuid[];
BEGIN
  IF TG_OP = 'TRUNCATE' OR TG_TABLE_NAME = 'blueprints' THEN
    UPDATE private.blueprint_catalog_contents SET content_id = pg_catalog.gen_random_uuid();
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
CREATE TRIGGER scmdb_blueprint_catalog_inserted AFTER INSERT ON public.scmdb_blueprint_catalog
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.blueprint_catalog_changed();
CREATE TRIGGER scmdb_blueprint_catalog_updated AFTER UPDATE ON public.scmdb_blueprint_catalog
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.blueprint_catalog_changed();
CREATE TRIGGER scmdb_blueprint_catalog_deleted AFTER DELETE ON public.scmdb_blueprint_catalog
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION private.blueprint_catalog_changed();
CREATE TRIGGER scmdb_blueprint_catalog_truncated AFTER TRUNCATE ON public.scmdb_blueprint_catalog
  FOR EACH STATEMENT EXECUTE FUNCTION private.blueprint_catalog_changed();
-- Another GUID on an existing blueprint. Rare, and it may touch every dataset.
-- BEFORE: a commit takes the content first and the blueprint second.
CREATE TRIGGER blueprints_guid_changed BEFORE UPDATE OF source, source_guid ON public.blueprints
  FOR EACH STATEMENT EXECUTE FUNCTION private.blueprint_catalog_changed();
INSERT INTO private.blueprint_catalog_contents (dataset_id) SELECT d.id FROM public.scmdb_blueprint_datasets d;

-- One row by its key, also for every state request. NULL: nothing is known about
-- the content, and nothing is taken over.
CREATE FUNCTION private.blueprint_catalog_revision(p public.scmdb_blueprint_datasets) RETURNS text
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'cat1_' || pg_catalog.replace(c.content_id::text, '-', '')
  FROM private.blueprint_catalog_contents c WHERE c.dataset_id = p.id
$$;

-- The additional fields of the answers of state and prepare, two of them new.
CREATE OR REPLACE FUNCTION private.blueprint_sync_fields(
  p_generation bigint, p_window private.blueprint_release_windows, p_at timestamptz
) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT pg_catalog.jsonb_build_object(
    'supported_watcher_sources', pg_catalog.to_jsonb(private.blueprint_watcher_sources()),
    'catalog_revision', (SELECT private.blueprint_catalog_revision(d) FROM public.scmdb_blueprint_datasets d
      WHERE d.source = 'SCMDB' AND d.channel = 'LIVE' AND d.status = 'ACTIVE'),
    'sync_generation', p_generation, 'acquisition_window',
    CASE WHEN p_window.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
      'area', 'BLUEPRINTS',
      'channel', 'LIVE',
      'dataset', (SELECT d.version FROM public.scmdb_blueprint_datasets d WHERE d.id = p_window.dataset_id),
      'opened_at', private.blueprint_utc(p_window.opened_at),
      'valid_until', private.blueprint_utc(p_window.valid_until),
      'source', p_window.source,
      'status', private.blueprint_window_status(p_window, p_at)) END)
$$;

-- ---------------------------------------------------------------------------
-- Desktop: prepare and commit. Taken over from 004; changes are marked "007".
-- The answer of state gets the new fields through the function above.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prepare_blueprint_sync_v1(p_contract_version jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_desktop_actor();
  v_account public.blueprint_accounts;
  v_dataset public.scmdb_blueprint_datasets;
  v_now timestamptz;
  v_issued bigint;
  v_oldest timestamptz;
  v_pin text;
  v_payload jsonb;
  v_generation bigint;
  v_window private.blueprint_release_windows;
BEGIN
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  v_account := private.blueprint_lock_account(v_actor);
  v_now := pg_catalog.clock_timestamp();

  SELECT count(*), min(p.issued_at) INTO v_issued, v_oldest FROM public.blueprint_read_pins p
  WHERE p.user_id = v_actor AND p.issued_at > v_now - interval '1 hour';
  IF v_issued >= 120 THEN
    PERFORM private.blueprint_fail('RATE_LIMITED', 'RETRY_LATER', pg_catalog.jsonb_build_object('retry_after_s',
      pg_catalog.ceil(extract(epoch FROM v_oldest + interval '1 hour' - v_now))::integer));
  END IF;

  -- The share locks keep catalog, counter and release in the answer equal to
  -- the pinned ones.
  SELECT * INTO v_dataset FROM public.scmdb_blueprint_datasets d
  WHERE d.source = 'SCMDB' AND d.channel = 'LIVE' AND d.status = 'ACTIVE' FOR SHARE;
  IF NOT FOUND THEN PERFORM private.blueprint_fail('CATALOG_MISMATCH', 'RELOAD'); END IF;
  PERFORM 1 FROM private.blueprint_catalog_contents c WHERE c.dataset_id = v_dataset.id FOR SHARE; -- 007
  v_generation := v_account.sync_generation + private.blueprint_release_generation();
  v_window := private.blueprint_current_window();
  v_now := pg_catalog.clock_timestamp();

  v_pin := 'bp1_' || pg_catalog.left(pg_catalog.encode(pg_catalog.sha256(
    pg_catalog.uuid_send(pg_catalog.gen_random_uuid()) || pg_catalog.uuid_send(pg_catalog.gen_random_uuid())), 'hex'), 32);
  INSERT INTO public.blueprint_read_pins
    (pin_hash, user_id, account_revision, dataset_id, dataset_version, issued_at, expires_at, sync_generation, window_id, catalog_revision)
  VALUES (private.blueprint_sha256(v_pin), v_actor, v_account.revision, v_dataset.id, v_dataset.version,
    v_now, v_now + interval '30 days', v_generation,
    CASE WHEN private.blueprint_window_status(v_window, v_now) = 'OPEN' THEN v_window.id END,
    private.blueprint_catalog_revision(v_dataset)); -- 007

  v_payload := private.blueprint_state_payload(v_actor);
  RETURN v_payload || private.blueprint_sync_fields(v_generation, v_window, v_now) || pg_catalog.jsonb_build_object(
    'read_pin', v_pin,
    'pin_issued_at', private.blueprint_utc(v_now),
    'pin_expires_at', private.blueprint_utc(v_now + interval '30 days'));
END;
$$;

CREATE OR REPLACE FUNCTION public.commit_blueprint_import_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_read_pin jsonb DEFAULT NULL,
  p_target_game_account_id jsonb DEFAULT NULL, p_entries jsonb DEFAULT NULL, p_readd_refs jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_desktop_actor();
  v_version bigint := private.blueprint_integer(p_contract_version);
  v_operation uuid := private.blueprint_uuid(p_operation_id);
  v_payload_hash bytea;
  v_pin_hash bytea;
  v_account public.blueprint_accounts;
  v_replay jsonb;
  v_target uuid;
  v_entry jsonb;
  v_operation_time timestamptz;
  v_now timestamptz;
  v_pin public.blueprint_read_pins;
  v_dataset public.scmdb_blueprint_datasets;
  v_blueprint uuid;
  v_effect text;
  v_generation bigint;
  v_window private.blueprint_release_windows;
BEGIN
  v_payload_hash := private.blueprint_sha256(pg_catalog.jsonb_build_object(
    'rpc', 'commit_blueprint_import_v1', 'operation_id', p_operation_id,
    'target', p_target_game_account_id, 'entries', p_entries, 'readd_refs', p_readd_refs)::text);
  v_pin_hash := private.blueprint_sha256(coalesce(p_read_pin #>> '{}', ''));

  -- Repetition is decided under the account lock and before every other
  -- business check, so no version, pin or revision error hides a stored answer.
  v_account := private.blueprint_lock_account(v_actor);
  v_replay := private.blueprint_replay(v_actor, v_operation, v_payload_hash, v_pin_hash);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;

  PERFORM private.blueprint_require_v1(v_version);

  IF pg_catalog.jsonb_typeof(p_read_pin) IS DISTINCT FROM 'string'
    OR (p_read_pin #>> '{}') !~ '^bp1_[0-9a-f]{32}$'
    OR pg_catalog.jsonb_typeof(p_entries) IS DISTINCT FROM 'array'
    OR coalesce(pg_catalog.jsonb_typeof(p_readd_refs), 'null') NOT IN ('null', 'array') THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;
  IF p_target_game_account_id IS DISTINCT FROM '"UNASSIGNED"'::jsonb THEN
    v_target := private.blueprint_uuid(p_target_game_account_id);
  END IF;
  IF pg_catalog.jsonb_array_length(p_entries) > 1 THEN
    PERFORM private.blueprint_fail('TOO_MANY_ITEMS', 'NONE', '{"max_items": 1}');
  END IF;
  v_entry := p_entries -> 0;
  -- Unknown keys are refused: no log line, name or local id can slip in.
  IF pg_catalog.jsonb_typeof(v_entry) IS DISTINCT FROM 'object'
    OR (v_entry - ARRAY['source_guid', 'recording_provenance', 'technical_source',
      'acquisition_provenance', 'observed_at_client']) <> '{}'::jsonb
    OR pg_catalog.jsonb_typeof(v_entry -> 'source_guid') IS DISTINCT FROM 'string'
    OR v_entry -> 'recording_provenance' IS DISTINCT FROM '"WATCHER"'::jsonb
    -- 007: the game channel the find really comes from.
    OR pg_catalog.jsonb_typeof(v_entry -> 'technical_source') IS DISTINCT FROM 'string'
    OR (v_entry ->> 'technical_source') <> ALL (private.blueprint_watcher_sources())
    OR pg_catalog.jsonb_typeof(v_entry -> 'acquisition_provenance') IS DISTINCT FROM 'string'
    OR (coalesce(pg_catalog.jsonb_typeof(v_entry -> 'observed_at_client'), 'null') <> 'null'
      AND (pg_catalog.jsonb_typeof(v_entry -> 'observed_at_client') <> 'string'
        OR (v_entry ->> 'observed_at_client') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$'))
    OR (pg_catalog.jsonb_typeof(p_readd_refs) = 'array' AND pg_catalog.jsonb_array_length(p_readd_refs) > 0) THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;
  v_operation_time := private.blueprint_operation_time(v_operation);

  SELECT * INTO v_pin FROM public.blueprint_read_pins p WHERE p.pin_hash = v_pin_hash AND p.user_id = v_actor;
  IF NOT FOUND OR v_pin.consumed_at IS NOT NULL THEN
    PERFORM private.blueprint_fail('PIN_INVALID', 'RELOAD');
  END IF;
  -- Always dataset before counter, as in prepare. The share locks serialize this
  -- commit against a catalog change and against a change of the release.
  SELECT * INTO v_dataset FROM public.scmdb_blueprint_datasets d WHERE d.id = v_pin.dataset_id FOR SHARE;
  -- 007: also against a direct change of catalog rows, which leaves the dataset row alone.
  PERFORM 1 FROM private.blueprint_catalog_contents c WHERE c.dataset_id = v_pin.dataset_id FOR SHARE;
  v_generation := v_account.sync_generation + private.blueprint_release_generation();
  v_window := private.blueprint_current_window();
  v_now := pg_catalog.clock_timestamp();

  -- Before every answer after which a client may prepare again: a find from an
  -- ended run must be dropped, not prepared a second time.
  IF NOT v_account.sync_enabled THEN PERFORM private.blueprint_fail('SYNC_AREA_DISABLED', 'ENABLE_SYNC'); END IF;
  IF private.blueprint_window_status(v_window, v_now) IS DISTINCT FROM 'OPEN' THEN
    PERFORM private.blueprint_fail('ACQUISITION_WINDOW_CLOSED', 'DISCARD');
  END IF;
  IF v_pin.sync_generation IS DISTINCT FROM v_generation OR v_pin.window_id IS DISTINCT FROM v_window.id THEN
    PERFORM private.blueprint_fail('SYNC_GENERATION_CHANGED', 'DISCARD');
  END IF;

  IF v_pin.expires_at <= v_now THEN PERFORM private.blueprint_fail('PIN_EXPIRED', 'RELOAD'); END IF;
  IF v_operation_time NOT BETWEEN v_pin.issued_at - interval '15 minutes' AND v_now + interval '15 minutes' THEN
    PERFORM private.blueprint_fail('OPERATION_ID_STALE', 'RELOAD');
  END IF;
  IF v_pin.account_revision <> v_account.revision THEN
    PERFORM private.blueprint_fail('REVISION_CONFLICT', 'RELOAD');
  END IF;

  -- 007: a changed content of the same version counts as another catalog.
  IF v_dataset.status IS DISTINCT FROM 'ACTIVE' OR v_dataset.version <> v_pin.dataset_version
    OR v_pin.catalog_revision IS NULL
    OR v_pin.catalog_revision IS DISTINCT FROM private.blueprint_catalog_revision(v_dataset) THEN
    PERFORM private.blueprint_fail('CATALOG_MISMATCH', 'RELOAD');
  END IF;
  IF v_dataset.channel <> 'LIVE' THEN PERFORM private.blueprint_fail('CHANNEL_NOT_SUPPORTED', 'NONE'); END IF;

  IF v_target IS NULL THEN PERFORM private.blueprint_fail('TARGET_NOT_ALLOWED', 'RELOAD'); END IF;
  PERFORM private.blueprint_own_player(v_actor, v_target);

  SELECT c.blueprint_id INTO v_blueprint
  FROM public.blueprints b
  JOIN public.scmdb_blueprint_catalog c ON c.blueprint_id = b.id AND c.dataset_id = v_dataset.id
    AND c.review_state = 'VALID' -- 007
  WHERE b.source = v_dataset.source AND b.source_guid = v_entry ->> 'source_guid';

  -- WATCHER follows from the desktop session. Which of the two game channels it
  -- was is what the client says; it gives no right and changes no rule here.
  v_effect := CASE
    WHEN v_entry ->> 'acquisition_provenance' <> 'UNKNOWN' THEN 'PROVENANCE_NOT_ALLOWED'
    WHEN v_blueprint IS NULL THEN 'UNKNOWN_BLUEPRINT'
    ELSE private.blueprint_write_state(v_actor, v_target, v_blueprint, 'OWNED', false, 'WATCHER', v_entry ->> 'technical_source')
  END;

  UPDATE public.blueprint_read_pins p SET consumed_at = v_now WHERE p.pin_hash = v_pin_hash;
  RETURN private.blueprint_finish(v_actor, v_operation, v_payload_hash, v_pin_hash,
    pg_catalog.jsonb_build_object('source_guid', v_entry -> 'source_guid'), v_blueprint, v_effect);
END;
$$;

-- The replaced functions keep their owner and rights. Explicit for the new ones.
REVOKE ALL ON FUNCTION private.blueprint_watcher_sources(), private.blueprint_catalog_changed(),
  private.blueprint_catalog_revision(public.scmdb_blueprint_datasets) FROM PUBLIC, anon, authenticated, service_role;

-- The API reads the changed functions right after the commit.
NOTIFY pgrst, 'reload schema';

COMMIT;
