-- Corrects create_player_v1: a player could not be created on the hosted table.
--
-- Repository migration only. It is not applied to any database by this file's
-- presence; every hosted database needs the approval of
-- docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md.
-- Needs blueprints/002. Way back and checks: README.md in this folder.
--
-- game_accounts.normalized_handle is GENERATED ALWAYS AS (lower(btrim(handle)))
-- STORED there. 002 wrote a value into it, which PostgreSQL refuses with 428C9.
-- The value is now left to the column. It is the same value as before. Nothing
-- else changes: no table, no row, no right, no other function.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE
  v_function regprocedure := to_regprocedure('public.create_player_v1(jsonb,jsonb,jsonb)');
  v_source text;
  v_columns text;
BEGIN
  IF v_function IS NULL THEN RAISE EXCEPTION 'CREATE_PLAYER_PRECONDITION_FAILED: public.create_player_v1 is missing'; END IF;
  SELECT md5(p.prosrc) INTO v_source FROM pg_proc p WHERE p.oid = v_function;
  IF v_source = '4852ef34394ddd2298069cfbb4d7db81' THEN RAISE EXCEPTION 'CREATE_PLAYER_ALREADY_CORRECTED'; END IF;
  IF v_source <> '63fe487896f5ed17f8027b51b96774b9' THEN
    RAISE EXCEPTION 'CREATE_PLAYER_PRECONDITION_FAILED: create_player_v1 is not the one of 002';
  END IF;
  IF NOT (SELECT pg_has_role(p.proowner, 'USAGE') AND p.prosecdef AND p.proconfig = ARRAY['search_path=""']
    FROM pg_proc p WHERE p.oid = v_function) THEN
    RAISE EXCEPTION 'CREATE_PLAYER_PRECONDITION_FAILED: unexpected owner, SECURITY DEFINER or search_path';
  END IF;

  -- The database computes this column itself (GENERATED ALWAYS ... STORED).
  SELECT string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || coalesce(nullif(a.attgenerated::text, ''), '-')
      || ' ' || coalesce(CASE WHEN a.attgenerated <> '' THEN pg_get_expr(d.adbin, d.adrelid) END, '-'), ', ' ORDER BY a.attname COLLATE "C")
    INTO v_columns
  FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE a.attrelid = 'public.game_accounts'::regclass AND NOT a.attisdropped AND a.attname IN
    ('user_id', 'game_code', 'handle', 'normalized_handle', 'verification_status', 'verification_method', 'is_primary');
  IF v_columns IS DISTINCT FROM 'game_code text - -, handle text - -, is_primary boolean - -, normalized_handle text s lower(btrim(handle)), user_id uuid - -, verification_method text - -, verification_status text - -' THEN
    RAISE EXCEPTION 'CREATE_PLAYER_PRECONDITION_FAILED: columns of game_accounts are %', v_columns;
  END IF;

  -- Compared again after the change.
  PERFORM set_config('vector.create_player_before', (SELECT jsonb_build_object('owner', p.proowner::regrole, 'acl', p.proacl::text, 'definer', p.prosecdef,
    'config', p.proconfig, 'volatile', p.provolatile, 'arguments', pg_get_function_arguments(p.oid), 'result', pg_get_function_result(p.oid),
    'language', p.prolang, 'strict', p.proisstrict, 'parallel', p.proparallel)::text FROM pg_proc p WHERE p.oid = v_function), true);
END;
$$;

-- Copy from 002 with one difference, DEFAULT for normalized_handle; the test compares both.
CREATE OR REPLACE FUNCTION public.create_player_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_handle jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_version bigint := private.blueprint_integer(p_contract_version);
  v_operation uuid := private.blueprint_uuid(p_operation_id);
  v_payload_hash bytea;
  v_account public.blueprint_accounts;
  v_result jsonb;
  v_handle text := pg_catalog.btrim(p_handle #>> '{}');
  v_player uuid;
BEGIN
  v_payload_hash := private.blueprint_sha256(pg_catalog.jsonb_build_object(
    'rpc', 'create_player_v1', 'operation_id', p_operation_id, 'handle', p_handle)::text);
  v_account := private.blueprint_lock_account(v_actor);
  v_result := private.blueprint_replay(v_actor, v_operation, v_payload_hash, NULL);
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;

  PERFORM private.blueprint_require_v1(v_version);
  IF pg_catalog.jsonb_typeof(p_handle) IS DISTINCT FROM 'string'
    OR pg_catalog.length(v_handle) NOT BETWEEN 1 AND 60 OR v_handle ~ '[[:cntrl:]]' THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;
  PERFORM private.blueprint_require_fresh(v_operation);

  IF EXISTS (SELECT 1 FROM public.game_accounts ga
    WHERE ga.user_id = v_actor AND ga.game_code = 'STAR_CITIZEN' AND ga.revoked_at IS NULL
      AND pg_catalog.lower(pg_catalog.btrim(ga.handle)) = pg_catalog.lower(v_handle)) THEN
    PERFORM private.blueprint_fail('PLAYER_ALREADY_LINKED', 'RELOAD');
  END IF;
  IF pg_catalog.cardinality(private.blueprint_active_players(v_actor)) >= 5 THEN
    PERFORM private.blueprint_fail('PLAYER_LIMIT_REACHED', 'NONE');
  END IF;

  INSERT INTO public.game_accounts
    (user_id, game_code, handle, normalized_handle, verification_status, verification_method, is_primary)
  VALUES (v_actor, 'STAR_CITIZEN', v_handle, DEFAULT, 'UNVERIFIED', 'NONE', false)
  RETURNING id INTO STRICT v_player;
  UPDATE public.blueprint_accounts a SET revision = a.revision + 1 WHERE a.user_id = v_actor;

  v_result := pg_catalog.jsonb_build_object('contract_version', 1, 'game_account_id', v_player,
    'account_revision', v_account.revision + 1);
  INSERT INTO public.blueprint_operations (user_id, operation_id, payload_hash, result, created_at)
  VALUES (v_actor, v_operation, v_payload_hash, v_result, pg_catalog.clock_timestamp());
  RETURN v_result;
END;
$$;

-- Only the body may differ: owner, rights, SECURITY DEFINER, search_path and signature stay.
DO $$
BEGIN
  IF (SELECT md5(p.prosrc) <> '4852ef34394ddd2298069cfbb4d7db81' OR jsonb_build_object('owner', p.proowner::regrole, 'acl', p.proacl::text, 'definer', p.prosecdef,
    'config', p.proconfig, 'volatile', p.provolatile, 'arguments', pg_get_function_arguments(p.oid), 'result', pg_get_function_result(p.oid),
    'language', p.prolang, 'strict', p.proisstrict, 'parallel', p.proparallel)
      IS DISTINCT FROM current_setting('vector.create_player_before')::jsonb
    FROM pg_proc p WHERE p.oid = 'public.create_player_v1(jsonb,jsonb,jsonb)'::regprocedure) THEN
    RAISE EXCEPTION 'CREATE_PLAYER_PRECONDITION_FAILED: the result is not as reviewed';
  END IF;
END;
$$;

-- The API reads the changed function right after the commit.
NOTIFY pgrst, 'reload schema';

COMMIT;
