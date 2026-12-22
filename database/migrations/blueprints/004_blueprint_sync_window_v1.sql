-- Change counter and acquisition window for the automatic takeover.
--
-- Repository migration only. It is not applied to any database by this file's
-- presence; every hosted database needs the approval of
-- docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md.
-- Rules: BLUEPRINT_SYNC_V1.md, section "Counter and window". Needs 002 and 003.
--
-- Without a release nothing is taken over automatically. This migration enters
-- none, so after it the automatic path is closed until an operator opens it.
-- Changes by hand are not affected.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regprocedure('public.commit_blueprint_import_v1(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb)') IS NULL
    OR to_regprocedure('private.blueprint_desktop_actor()') IS NULL
    OR to_regprocedure('public.set_blueprint_sync_v1(jsonb, jsonb, jsonb)') IS NULL THEN
    RAISE EXCEPTION 'BLUEPRINT_SYNC_WINDOW_PRECONDITION_FAILED: blueprints/002 or 003 is missing';
  END IF;
END;
$$;

-- What 004_blueprint_sync_window_v1.rollback.sql puts back: the three functions
-- replaced below, exactly as they are now.
CREATE TABLE private.blueprint_before_004 (
  position integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  statement text NOT NULL
);
ALTER TABLE private.blueprint_before_004 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.blueprint_before_004 FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO private.blueprint_before_004 (statement)
  SELECT pg_get_functiondef(f) FROM unnest(ARRAY[
    'public.get_blueprint_state_v1(jsonb)',
    'public.prepare_blueprint_sync_v1(jsonb)',
    'public.commit_blueprint_import_v1(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb)']::regprocedure[]) f;

-- ---------------------------------------------------------------------------
-- Counter: one part per account, one part shared by all accounts. The answer
-- carries the sum. Both parts only rise, so an equal sum means "no change".
-- ---------------------------------------------------------------------------
ALTER TABLE public.blueprint_accounts
  ADD COLUMN sync_generation bigint NOT NULL DEFAULT 0 CHECK (sync_generation >= 0);

-- Every effective change of the switch, whoever makes it.
CREATE FUNCTION private.blueprint_count_switch() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.sync_generation := OLD.sync_generation + 1;
  RETURN NEW;
END;
$$;
CREATE TRIGGER blueprint_accounts_count_switch BEFORE UPDATE ON public.blueprint_accounts
  FOR EACH ROW WHEN (OLD.sync_enabled IS DISTINCT FROM NEW.sync_enabled)
  EXECUTE FUNCTION private.blueprint_count_switch();

-- One row. Its lock serializes commits against changes of the release.
CREATE TABLE private.blueprint_release_counter (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  generation bigint NOT NULL DEFAULT 0 CHECK (generation >= 0)
);
INSERT INTO private.blueprint_release_counter DEFAULT VALUES;

-- Releases of the area BLUEPRINTS per LIVE dataset. Written only by the operator
-- functions below. Old rows stay as the record of what was open and when.
CREATE TABLE private.blueprint_release_windows (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dataset_id uuid NOT NULL REFERENCES public.scmdb_blueprint_datasets(id) ON DELETE CASCADE,
  opened_at timestamptz NOT NULL CHECK (isfinite(opened_at)),
  valid_until timestamptz NOT NULL CHECK (isfinite(valid_until)),
  source text NOT NULL CHECK (btrim(source) <> '' AND length(source) <= 200),
  created_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK (opened_at >= created_at),
  CHECK (valid_until > opened_at)
);
CREATE UNIQUE INDEX blueprint_release_windows_current_key
  ON private.blueprint_release_windows (dataset_id) WHERE revoked_at IS NULL;

ALTER TABLE private.blueprint_release_counter ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.blueprint_release_windows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.blueprint_release_counter, private.blueprint_release_windows
  FROM PUBLIC, anon, authenticated, service_role;

-- A pin remembers the counter and the release that was open when it was issued.
-- NULL: issued before this migration, or while nothing was open.
ALTER TABLE public.blueprint_read_pins
  ADD COLUMN sync_generation bigint,
  ADD COLUMN window_id bigint;

-- ---------------------------------------------------------------------------
-- Internal helpers (schema private, no EXECUTE for application roles)
-- ---------------------------------------------------------------------------

-- Shared part of the counter, held until the end of the transaction.
CREATE FUNCTION private.blueprint_release_generation() RETURNS bigint
LANGUAGE sql SET search_path = '' AS $$
  SELECT c.generation FROM private.blueprint_release_counter c FOR SHARE
$$;

-- Latest release of the active LIVE dataset, a row of NULLs without one. A
-- release of any other dataset never counts.
CREATE FUNCTION private.blueprint_current_window() RETURNS private.blueprint_release_windows
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT w.* FROM private.blueprint_release_windows w
  JOIN public.scmdb_blueprint_datasets d ON d.id = w.dataset_id
    AND d.source = 'SCMDB' AND d.channel = 'LIVE' AND d.status = 'ACTIVE'
  ORDER BY w.id DESC LIMIT 1
$$;

CREATE FUNCTION private.blueprint_window_status(p private.blueprint_release_windows, p_at timestamptz) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN p.id IS NULL THEN NULL
    WHEN p.revoked_at IS NOT NULL THEN 'REVOKED'
    WHEN p_at >= p.valid_until THEN 'EXPIRED'
    WHEN p_at < p.opened_at THEN 'PENDING'
    ELSE 'OPEN' END
$$;

-- The two additional fields of the answers of state and prepare.
CREATE FUNCTION private.blueprint_sync_fields(
  p_generation bigint, p_window private.blueprint_release_windows, p_at timestamptz
) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT pg_catalog.jsonb_build_object('sync_generation', p_generation, 'acquisition_window',
    CASE WHEN p_window.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
      'area', 'BLUEPRINTS',
      'channel', 'LIVE',
      'dataset', (SELECT d.version FROM public.scmdb_blueprint_datasets d WHERE d.id = p_window.dataset_id),
      'opened_at', private.blueprint_utc(p_window.opened_at),
      'valid_until', private.blueprint_utc(p_window.valid_until),
      'source', p_window.source,
      'status', private.blueprint_window_status(p_window, p_at)) END)
$$;

-- A change of the active LIVE dataset counts, also there and back again. It
-- ends the release of the dataset that was active: a release is never opened
-- by a catalog change, not even an earlier one of the same dataset. Definer
-- rights, because the catalog sync runs as service_role.
CREATE FUNCTION private.blueprint_count_dataset() RETURNS trigger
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
    UPDATE private.blueprint_release_counter SET generation = generation + 1;
    IF v_old IS NOT NULL THEN
      UPDATE private.blueprint_release_windows w SET revoked_at = pg_catalog.clock_timestamp()
      WHERE w.dataset_id = OLD.id AND w.revoked_at IS NULL;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER scmdb_blueprint_datasets_count_active AFTER INSERT OR UPDATE OR DELETE
  ON public.scmdb_blueprint_datasets FOR EACH ROW EXECUTE FUNCTION private.blueprint_count_dataset();

-- ---------------------------------------------------------------------------
-- Operator functions: called by the database owner only, never by the app.
-- ---------------------------------------------------------------------------

-- Opens the automatic takeover for the active LIVE dataset, which is named so
-- that a release for another dataset cannot slip through. Replaces the current
-- release. The beginning is now or later, never earlier.
CREATE FUNCTION private.blueprint_window_open(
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
  UPDATE private.blueprint_release_counter SET generation = generation + 1;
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

-- A later end for the current release before it has run out. Nothing else
-- changes and the counter stays, so open finds are kept.
CREATE FUNCTION private.blueprint_window_extend(p_valid_until timestamptz) RETURNS text
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_window private.blueprint_release_windows;
  v_now timestamptz;
BEGIN
  PERFORM 1 FROM private.blueprint_release_counter FOR UPDATE;
  v_window := private.blueprint_current_window();
  v_now := pg_catalog.clock_timestamp();
  IF coalesce(private.blueprint_window_status(v_window, v_now), '') NOT IN ('OPEN', 'PENDING') THEN
    RAISE EXCEPTION 'WINDOW_NOT_OPEN';
  END IF;
  IF p_valid_until IS NULL OR p_valid_until < v_window.valid_until THEN RAISE EXCEPTION 'WINDOW_NOT_EXTENDED'; END IF;
  UPDATE private.blueprint_release_windows w SET valid_until = p_valid_until WHERE w.id = v_window.id
  RETURNING * INTO v_window;
  RETURN private.blueprint_window_status(v_window, v_now);
END;
$$;

-- Ends the current release at once. NULL: there was none; nothing is counted
-- when it had already ended.
CREATE FUNCTION private.blueprint_window_close() RETURNS text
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
    UPDATE private.blueprint_release_counter SET generation = generation + 1;
  END IF;
  RETURN private.blueprint_window_status(v_window, v_now);
END;
$$;

-- ---------------------------------------------------------------------------
-- Desktop: read, prepare, commit. Taken over from 002; changed are the two
-- additional fields, the pin and the checks marked in commit.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_blueprint_state_v1(p_contract_version jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(false);
BEGIN
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  RETURN private.blueprint_state_payload(v_actor) || private.blueprint_sync_fields(
    coalesce((SELECT a.sync_generation FROM public.blueprint_accounts a WHERE a.user_id = v_actor), 0)
      + (SELECT c.generation FROM private.blueprint_release_counter c),
    private.blueprint_current_window(), pg_catalog.clock_timestamp());
END;
$$;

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
  v_generation := v_account.sync_generation + private.blueprint_release_generation();
  v_window := private.blueprint_current_window();
  v_now := pg_catalog.clock_timestamp();

  v_pin := 'bp1_' || pg_catalog.left(pg_catalog.encode(pg_catalog.sha256(
    pg_catalog.uuid_send(pg_catalog.gen_random_uuid()) || pg_catalog.uuid_send(pg_catalog.gen_random_uuid())), 'hex'), 32);
  INSERT INTO public.blueprint_read_pins
    (pin_hash, user_id, account_revision, dataset_id, dataset_version, issued_at, expires_at, sync_generation, window_id)
  VALUES (private.blueprint_sha256(v_pin), v_actor, v_account.revision, v_dataset.id, v_dataset.version,
    v_now, v_now + interval '30 days', v_generation,
    CASE WHEN private.blueprint_window_status(v_window, v_now) = 'OPEN' THEN v_window.id END);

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
    OR v_entry -> 'technical_source' IS DISTINCT FROM '"GAME_LOG_LIVE"'::jsonb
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

  IF v_dataset.status IS DISTINCT FROM 'ACTIVE' OR v_dataset.version <> v_pin.dataset_version THEN
    PERFORM private.blueprint_fail('CATALOG_MISMATCH', 'RELOAD');
  END IF;
  IF v_dataset.channel <> 'LIVE' THEN PERFORM private.blueprint_fail('CHANNEL_NOT_SUPPORTED', 'NONE'); END IF;

  IF v_target IS NULL THEN PERFORM private.blueprint_fail('TARGET_NOT_ALLOWED', 'RELOAD'); END IF;
  PERFORM private.blueprint_own_player(v_actor, v_target);

  SELECT c.blueprint_id INTO v_blueprint
  FROM public.blueprints b
  JOIN public.scmdb_blueprint_catalog c ON c.blueprint_id = b.id AND c.dataset_id = v_dataset.id
  WHERE b.source = v_dataset.source AND b.source_guid = v_entry ->> 'source_guid';

  -- The origin follows from the desktop session, not from what the entry says.
  v_effect := CASE
    WHEN v_entry ->> 'acquisition_provenance' <> 'UNKNOWN' THEN 'PROVENANCE_NOT_ALLOWED'
    WHEN v_blueprint IS NULL THEN 'UNKNOWN_BLUEPRINT'
    ELSE private.blueprint_write_state(v_actor, v_target, v_blueprint, 'OWNED', false, 'WATCHER', 'GAME_LOG_LIVE')
  END;

  UPDATE public.blueprint_read_pins p SET consumed_at = v_now WHERE p.pin_hash = v_pin_hash;
  RETURN private.blueprint_finish(v_actor, v_operation, v_payload_hash, v_pin_hash,
    pg_catalog.jsonb_build_object('source_guid', v_entry -> 'source_guid'), v_blueprint, v_effect);
END;
$$;

-- Explicit, independent of default privileges. The way back closes prepare and
-- commit, so they are granted here again.
GRANT EXECUTE ON FUNCTION public.prepare_blueprint_sync_v1(jsonb),
  public.commit_blueprint_import_v1(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) TO authenticated;
DO $$
DECLARE
  v_function regprocedure;
BEGIN
  FOR v_function IN
    SELECT p.oid FROM pg_catalog.pg_proc p
    WHERE p.pronamespace = 'private'::regnamespace AND p.proname IN (
      'blueprint_count_switch', 'blueprint_count_dataset', 'blueprint_release_generation', 'blueprint_current_window',
      'blueprint_window_status', 'blueprint_sync_fields', 'blueprint_window_open', 'blueprint_window_extend',
      'blueprint_window_close')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', v_function);
  END LOOP;
END;
$$;

-- The API reads the changed functions right after the commit.
NOTIFY pgrst, 'reload schema';

COMMIT;
