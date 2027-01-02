-- Switch for the automatic takeover of new LIVE blueprints, for the web client.
--
-- Repository migration only. It is not applied to any database by this file's
-- presence; every hosted database needs the approval of
-- docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md.
-- Rules: BLUEPRINT_SYNC_V1.md, section "Switch". Needs 002.
--
-- Adds one function. No table, policy, grant on a table or function of 002 is
-- changed: commit_blueprint_import_v1 already refuses while the switch is off,
-- and get_blueprint_state_v1 already returns the current value.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regprocedure('private.blueprint_lock_account(uuid)') IS NULL OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns i
    WHERE i.table_schema = 'public' AND i.table_name = 'blueprint_accounts'
      AND i.column_name = 'sync_enabled' AND i.data_type = 'boolean'
  ) THEN
    RAISE EXCEPTION 'BLUEPRINT_SYNC_SWITCH_PRECONDITION_FAILED: blueprints/002 is missing';
  END IF;
END;
$$;

-- Web sessions only. The row lock of the account puts the change either before
-- or after a commit, never into the middle of one.
--
-- Switching on raises the revision, so every pin issued before is void: a find
-- prepared before or during the pause cannot be sent afterwards with its old
-- pin. Switching off leaves the revision alone, so a waiting commit gets the
-- precise answer SYNC_AREA_DISABLED.
CREATE FUNCTION public.set_blueprint_sync_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_enabled jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_version bigint := private.blueprint_integer(p_contract_version);
  v_operation uuid := private.blueprint_uuid(p_operation_id);
  v_payload_hash bytea;
  v_account public.blueprint_accounts;
  v_result jsonb;
  v_enabled boolean;
  v_changed boolean;
BEGIN
  v_payload_hash := private.blueprint_sha256(pg_catalog.jsonb_build_object(
    'rpc', 'set_blueprint_sync_v1', 'operation_id', p_operation_id, 'enabled', p_enabled)::text);
  v_account := private.blueprint_lock_account(v_actor);
  v_result := private.blueprint_replay(v_actor, v_operation, v_payload_hash, NULL);
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;

  PERFORM private.blueprint_require_v1(v_version);
  IF pg_catalog.jsonb_typeof(p_enabled) IS DISTINCT FROM 'boolean' THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;
  PERFORM private.blueprint_require_fresh(v_operation);

  v_enabled := p_enabled = 'true'::jsonb;
  v_changed := v_enabled <> v_account.sync_enabled;
  UPDATE public.blueprint_accounts a
  SET sync_enabled = v_enabled, revision = a.revision + (v_changed AND v_enabled)::integer
  WHERE a.user_id = v_actor
  RETURNING * INTO STRICT v_account;

  v_result := pg_catalog.jsonb_build_object('status', 'COMMITTED', 'operation_id', v_operation,
    'result', CASE WHEN v_changed THEN 'ACCEPTED' ELSE 'NO_CHANGE' END,
    'enabled', v_enabled, 'new_revision', v_account.revision);
  INSERT INTO public.blueprint_operations (user_id, operation_id, payload_hash, result, created_at)
  VALUES (v_actor, v_operation, v_payload_hash, v_result, pg_catalog.clock_timestamp());
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.set_blueprint_sync_v1(jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_blueprint_sync_v1(jsonb, jsonb, jsonb) TO authenticated;

-- The API reads the changed functions right after the commit.
NOTIFY pgrst, 'reload schema';

COMMIT;
