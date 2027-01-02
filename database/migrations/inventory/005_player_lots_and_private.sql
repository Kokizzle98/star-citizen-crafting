-- Inventory per player with one private switch per lot.
--
-- Repository migration only. It is not applied to any database by this file's
-- presence; every hosted database needs the approval of
-- docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md.
-- Rules, functions, errors and the way back: README.md in this folder.
-- Needs inventory/001 to 004, blueprints/001 and 002 and crews/001. Material can
-- be booked only while the blueprint catalog has an ACTIVE LIVE dataset.
--
-- Scope
--   - a lot belongs to one player (game_accounts) of its account, and is
--     either shared with every crew of that player or private;
--   - lots from before have no player. They stay private and unassigned until
--     their owner assigns them. Nothing is derived from names;
--   - every read and write of the application goes through the functions
--     below. Direct access of signed-in users to the table ends, and the two
--     previous write functions, which know no player, are closed;
--   - material and unit are checked here against the LIVE catalog, for every
--     new, changed or joined lot. The web check is only a convenience;
--   - get_active_group_inventory() keeps its signature and returns shared lots
--     only.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- Preconditions. The table, its policies and get_active_group_inventory() are
-- not repository migrations, so everything assumed about them is verified.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_problem text[];
BEGIN
  IF to_regprocedure('private.crew_begin(uuid,uuid,jsonb,jsonb,jsonb)') IS NULL
    OR to_regprocedure('private.blueprint_own_player(uuid,uuid)') IS NULL
    OR to_regclass('public.player_group_memberships') IS NULL
    OR to_regclass('public.scmdb_blueprint_catalog') IS NULL THEN
    RAISE EXCEPTION 'INVENTORY_PLAYER_PRECONDITION_FAILED: blueprints/001, blueprints/002 or crews/001 is missing';
  END IF;
  IF to_regprocedure('public.get_active_group_inventory()') IS NULL
    OR to_regprocedure('public.add_or_merge_inventory_lot(text,numeric,bigint,text,text,integer,uuid)') IS NULL
    OR to_regprocedure('public.update_or_merge_inventory_lot(bigint,numeric,bigint,text,text,integer,uuid)') IS NULL THEN
    RAISE EXCEPTION 'INVENTORY_PLAYER_PRECONDITION_FAILED: an inventory function is missing';
  END IF;

  SELECT array_agg(r.c ORDER BY r.c) INTO v_problem
  FROM (VALUES
    ('id', 'bigint'), ('user_id', 'uuid'), ('player_name', 'text'), ('material', 'text'), ('amount', 'numeric'),
    ('amount_micro_scu', 'bigint'), ('input_unit', 'text'), ('quality', 'integer'), ('location_id', 'uuid'),
    ('created_at', 'timestamp with time zone'), ('updated_at', 'timestamp with time zone')
  ) AS r(c, d)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns i
    WHERE i.table_schema = 'public' AND i.table_name = 'inventory' AND i.column_name = r.c AND i.data_type = r.d
  );
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'INVENTORY_PLAYER_PRECONDITION_FAILED: columns %', v_problem;
  END IF;

  -- Columns the insert below leaves out must fill themselves.
  SELECT array_agg(i.column_name::text ORDER BY i.column_name) INTO v_problem
  FROM information_schema.columns i
  WHERE i.table_schema = 'public' AND i.table_name = 'inventory' AND i.is_nullable = 'NO'
    AND i.column_default IS NULL AND i.is_identity = 'NO'
    AND i.column_name NOT IN ('user_id', 'player_name', 'material', 'amount', 'amount_micro_scu', 'input_unit',
      'quality', 'location_id', 'created_at', 'updated_at');
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'INVENTORY_PLAYER_PRECONDITION_FAILED: no default for %', v_problem;
  END IF;

  -- Another function or view on the table could still show private lots.
  SELECT array_agg(p.oid::regprocedure::text ORDER BY 1) INTO v_problem
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND p.prokind = 'f'
    AND p.prosrc ~* '(from|join|into|update|table)\s+(only\s+)?("?public"?\.)?"?inventory\M'
    AND p.oid NOT IN (
      'public.get_active_group_inventory()'::regprocedure,
      'public.add_or_merge_inventory_lot(text,numeric,bigint,text,text,integer,uuid)'::regprocedure,
      'public.update_or_merge_inventory_lot(bigint,numeric,bigint,text,text,integer,uuid)'::regprocedure);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'INVENTORY_PLAYER_PRECONDITION_FAILED: unknown functions on inventory %', v_problem;
  END IF;
  SELECT array_agg(DISTINCT r.ev_class::regclass::text) INTO v_problem
  FROM pg_depend d JOIN pg_rewrite r ON r.oid = d.objid
  WHERE d.classid = 'pg_rewrite'::regclass AND d.refclassid = 'pg_class'::regclass
    AND d.refobjid = 'public.inventory'::regclass AND r.ev_class <> 'public.inventory'::regclass;
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'INVENTORY_PLAYER_PRECONDITION_FAILED: views on inventory %', v_problem;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- What 005_rollback.sql needs, because it exists in no repository file.
-- ---------------------------------------------------------------------------
CREATE TABLE private.inventory_before_005 (
  position integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  statement text NOT NULL
);
ALTER TABLE private.inventory_before_005 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.inventory_before_005 FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO private.inventory_before_005 (statement)
  SELECT pg_get_functiondef('public.get_active_group_inventory()'::regprocedure);
INSERT INTO private.inventory_before_005 (statement)
  SELECT format('GRANT %s ON public.inventory TO %I', a.privilege_type, r.rolname)
  FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a JOIN pg_roles r ON r.oid = a.grantee
  WHERE c.oid = 'public.inventory'::regclass AND r.rolname IN ('anon', 'authenticated');
INSERT INTO private.inventory_before_005 (statement)
  SELECT format('GRANT EXECUTE ON FUNCTION %s TO %I', p.oid::regprocedure, r.rolname)
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  CROSS JOIN LATERAL aclexplode(p.proacl) a JOIN pg_roles r ON r.oid = a.grantee
  WHERE n.nspname = 'public' AND r.rolname IN ('anon', 'authenticated', 'service_role')
    AND p.proname IN ('get_active_group_inventory', 'add_or_merge_inventory_lot', 'update_or_merge_inventory_lot');
INSERT INTO private.inventory_before_005 (statement)
  SELECT format('CREATE POLICY %I ON public.inventory AS %s FOR %s TO %s', p.policyname, p.permissive, p.cmd,
      (SELECT string_agg(CASE WHEN r = 'public' THEN 'PUBLIC' ELSE quote_ident(r) END, ', ') FROM unnest(p.roles) r))
    || coalesce(' USING (' || p.qual || ')', '') || coalesce(' WITH CHECK (' || p.with_check || ')', '')
  FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'inventory';

-- ---------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------
ALTER TABLE public.inventory
  ADD COLUMN game_account_id uuid,
  -- Without an explicit value a lot is hidden, never shared.
  ADD COLUMN is_private boolean NOT NULL DEFAULT true,
  ADD COLUMN revision bigint NOT NULL DEFAULT 1,
  ADD CONSTRAINT inventory_player_fkey FOREIGN KEY (game_account_id, user_id)
    REFERENCES public.game_accounts (id, user_id),
  ADD CONSTRAINT inventory_unassigned_is_private CHECK (game_account_id IS NOT NULL OR is_private);

-- Two lots may be alike: switching the visibility never joins them.
ALTER TABLE public.inventory DROP CONSTRAINT inventory_lot_identity_v1_key;
CREATE INDEX inventory_owner_player_idx ON public.inventory (user_id, game_account_id, material, quality, location_id);
CREATE INDEX inventory_shared_player_idx ON public.inventory (game_account_id) WHERE NOT is_private;

ALTER TABLE public.inventory ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE
  v_policy text;
BEGIN
  FOR v_policy IN SELECT p.policyname FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'inventory' LOOP
    EXECUTE format('DROP POLICY %I ON public.inventory', v_policy);
  END LOOP;
END;
$$;
REVOKE ALL ON public.inventory FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.add_or_merge_inventory_lot(text, numeric, bigint, text, text, integer, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.update_or_merge_inventory_lot(bigint, numeric, bigint, text, text, integer, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Internal helpers (schema private, no EXECUTE for application roles)
-- ---------------------------------------------------------------------------

-- A positive bigint as text; JSON numbers lose digits above 2^53.
CREATE FUNCTION private.inventory_bigint(p jsonb, p_code text) RETURNS bigint
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
BEGIN
  IF pg_catalog.jsonb_typeof(p) IS DISTINCT FROM 'string' OR (p #>> '{}') !~ '^[1-9][0-9]{0,18}$'
    OR (p #>> '{}')::numeric > 9223372036854775807 THEN
    PERFORM private.blueprint_fail(p_code, 'NONE');
  END IF;
  RETURN (p #>> '{}')::bigint;
END;
$$;

CREATE FUNCTION private.inventory_boolean(p jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
BEGIN
  IF pg_catalog.jsonb_typeof(p) IS DISTINCT FROM 'boolean' THEN PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE'); END IF;
  RETURN (p #>> '{}')::boolean;
END;
$$;

CREATE FUNCTION private.inventory_is_count(p_unit text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT p_unit = 'COUNT' $$;

CREATE FUNCTION private.inventory_unit(p jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
BEGIN
  IF pg_catalog.jsonb_typeof(p) IS DISTINCT FROM 'string'
    OR (p #>> '{}') NOT IN ('COUNT', 'SCU', 'cSCU', 'mSCU', U&'\00B5SCU') THEN
    PERFORM private.blueprint_fail('UNIT_NOT_ALLOWED_FOR_MATERIAL_KIND', 'NONE');
  END IF;
  RETURN p #>> '{}';
END;
$$;

-- Displayed amount of a stored quantity: pieces, or SCU from micro SCU.
CREATE FUNCTION private.inventory_amount(p_micro bigint, p_unit text) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN private.inventory_is_count(p_unit) THEN p_micro::numeric ELSE p_micro::numeric * 0.000001 END
$$;

CREATE FUNCTION private.inventory_quality(p jsonb) RETURNS integer
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v bigint := private.blueprint_integer(p);
BEGIN
  IF v NOT BETWEEN 0 AND 1000 THEN PERFORM private.blueprint_fail('QUALITY_OUT_OF_RANGE', 'NONE'); END IF;
  RETURN v::integer;
END;
$$;

-- A location that may be chosen now.
CREATE FUNCTION private.inventory_require_location(p uuid) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.inventory_locations l WHERE l.id = p AND NOT l.is_archived) THEN
    PERFORM private.blueprint_fail('LOCATION_INVALID', 'RELOAD');
  END IF;
END;
$$;

-- Every material the recipes of the active LIVE catalog name, and how it is
-- counted: items in pieces, resources in volume. The catalog comes from the
-- SCMDB sync; there is no second list to maintain. is_count is NULL for a name
-- used in both ways. No active LIVE dataset, no material: never PTU instead.
CREATE FUNCTION private.inventory_materials() RETURNS TABLE (material text, is_count boolean)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT o ->> 'name', CASE WHEN count(DISTINCT o ->> 'kind') = 1 THEN min(o ->> 'kind') = 'ITEM' END
  FROM public.scmdb_blueprint_datasets d
  JOIN public.scmdb_blueprint_catalog c ON c.dataset_id = d.id
  CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(c.recipe -> 'slots') s
  CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(s -> 'options') o
  WHERE d.source = 'SCMDB' AND d.channel = 'LIVE' AND d.status = 'ACTIVE'
  GROUP BY 1
$$;

-- Nothing is booked without a clear answer for exactly this name.
CREATE FUNCTION private.inventory_require_material(p_material text, p_unit text) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_is_count boolean;
BEGIN
  SELECT m.is_count INTO v_is_count FROM private.inventory_materials() m WHERE m.material = p_material;
  IF NOT FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM public.scmdb_blueprint_datasets d
      WHERE d.source = 'SCMDB' AND d.channel = 'LIVE' AND d.status = 'ACTIVE') THEN
      PERFORM private.blueprint_fail('MATERIAL_CATALOG_UNAVAILABLE', 'RELOAD');
    END IF;
    PERFORM private.blueprint_fail('MATERIAL_UNKNOWN', 'RELOAD');
  END IF;
  IF v_is_count IS NULL THEN PERFORM private.blueprint_fail('MATERIAL_UNIT_UNKNOWN', 'NONE'); END IF;
  IF v_is_count <> private.inventory_is_count(p_unit) THEN
    PERFORM private.blueprint_fail('UNIT_NOT_ALLOWED_FOR_MATERIAL_KIND', 'NONE');
  END IF;
END;
$$;

CREATE FUNCTION private.inventory_finish(p_actor uuid, p_operation jsonb, p_request jsonb, p_result text, p_lot bigint)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_answer jsonb := pg_catalog.jsonb_build_object('status', 'COMMITTED', 'result', p_result, 'lot_id', p_lot::text);
BEGIN
  INSERT INTO public.blueprint_operations (user_id, operation_id, payload_hash, result, created_at)
  VALUES (p_actor, private.blueprint_uuid(p_operation), private.blueprint_sha256(p_request::text), v_answer,
    pg_catalog.clock_timestamp());
  RETURN v_answer;
END;
$$;

-- An own lot in exactly the state the user saw. Missing and foreign lots get
-- the same answer. The caller holds the account row.
CREATE FUNCTION private.inventory_own_lot(p_user uuid, p_lot bigint, p_revision bigint) RETURNS public.inventory
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_lot public.inventory;
BEGIN
  SELECT * INTO v_lot FROM public.inventory i WHERE i.id = p_lot AND i.user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN PERFORM private.blueprint_fail('LOT_NOT_FOUND', 'RELOAD'); END IF;
  IF v_lot.game_account_id IS NOT NULL THEN PERFORM private.blueprint_own_player(p_user, v_lot.game_account_id); END IF;
  IF v_lot.revision <> p_revision THEN PERFORM private.blueprint_fail('LOT_CHANGED', 'RELOAD'); END IF;
  RETURN v_lot;
END;
$$;

-- The one lot a quantity may be added to, NULL for none. Several equal lots
-- are never chosen from; the user decides to store a separate lot.
CREATE FUNCTION private.inventory_merge_target(
  p_player uuid, p_material text, p_quality integer, p_location uuid, p_private boolean, p_unit text,
  p_exclude bigint, p_separate boolean
) RETURNS bigint LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_ids bigint[];
BEGIN
  IF p_separate THEN RETURN NULL; END IF;
  SELECT array_agg(i.id) INTO v_ids FROM public.inventory i
  WHERE i.game_account_id = p_player AND i.material = p_material AND i.quality = p_quality
    AND i.location_id = p_location AND i.is_private = p_private
    AND private.inventory_is_count(i.input_unit) = private.inventory_is_count(p_unit)
    AND i.id IS DISTINCT FROM p_exclude;
  IF pg_catalog.cardinality(v_ids) > 1 THEN PERFORM private.blueprint_fail('LOT_TARGET_AMBIGUOUS', 'NONE'); END IF;
  RETURN v_ids[1];
END;
$$;

CREATE FUNCTION private.inventory_increase(p_lot bigint, p_micro bigint) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE public.inventory i
  SET amount_micro_scu = i.amount_micro_scu + p_micro,
    amount = private.inventory_amount(i.amount_micro_scu + p_micro, i.input_unit),
    revision = i.revision + 1, updated_at = pg_catalog.now()
  WHERE i.id = p_lot AND i.amount_micro_scu <= 9223372036854775807 - p_micro;
  IF NOT FOUND THEN PERFORM private.blueprint_fail('AMOUNT_OUT_OF_RANGE', 'NONE'); END IF;
END;
$$;

CREATE FUNCTION private.inventory_lot_json(i public.inventory, p_location text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT pg_catalog.jsonb_build_object('inventory_id', i.id::text, 'player_name', i.player_name,
    'material', i.material, 'amount', i.amount::text, 'amount_micro_scu', i.amount_micro_scu::text,
    'input_unit', i.input_unit, 'quality', i.quality, 'location_id', i.location_id, 'location_name', p_location,
    'created_at', i.created_at, 'updated_at', i.updated_at)
$$;

-- The active crew, if the caller takes part in it with an own active player.
-- Another player of the same account that did not join gives no access.
CREATE FUNCTION private.inventory_active_crew(p_actor uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_group uuid := (SELECT s.active_group_id FROM public.user_settings s WHERE s.user_id = p_actor);
BEGIN
  IF v_group IS NULL THEN PERFORM private.blueprint_fail('ACTIVE_GROUP_REQUIRED', 'RELOAD'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.group_members gm
    JOIN public.groups g ON g.id = gm.group_id AND g.archived_at IS NULL
    WHERE gm.group_id = v_group AND gm.user_id = p_actor) THEN
    PERFORM private.blueprint_fail('ACTIVE_GROUP_NOT_ALLOWED', 'RELOAD');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.player_group_memberships m
    JOIN public.game_accounts ga ON ga.id = m.game_account_id AND ga.revoked_at IS NULL
    WHERE m.group_id = v_group AND m.user_id = p_actor) THEN
    PERFORM private.blueprint_fail('PLAYER_NOT_IN_CREW', 'RELOAD');
  END IF;
  RETURN v_group;
END;
$$;

-- The only place that decides what a crew sees.
CREATE FUNCTION private.inventory_crew_lots(p_group uuid) RETURNS TABLE (lot public.inventory, handle text, location text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT i, ga.handle, l.canonical_name
  FROM public.player_group_memberships m
  JOIN public.group_members gm ON gm.group_id = m.group_id AND gm.user_id = m.user_id
  JOIN public.game_accounts ga ON ga.id = m.game_account_id AND ga.user_id = m.user_id AND ga.revoked_at IS NULL
  JOIN public.inventory i ON i.game_account_id = ga.id AND i.user_id = ga.user_id AND NOT i.is_private
  JOIN public.inventory_locations l ON l.id = i.location_id
  WHERE m.group_id = p_group
$$;

-- ---------------------------------------------------------------------------
-- Reading
-- ---------------------------------------------------------------------------

-- Own stock of one own player. Needs no crew, no main player and no confirmed
-- RSI profile. Without p_game_account_id the only player is used; several
-- players are never chosen from: then `player` is null and no lot is returned.
CREATE FUNCTION public.get_my_inventory_v1(p_contract_version jsonb DEFAULT NULL, p_game_account_id jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_players uuid[] := private.blueprint_active_players(v_actor);
  v_player uuid;
BEGIN
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  IF coalesce(pg_catalog.jsonb_typeof(p_game_account_id), 'null') <> 'null' THEN
    v_player := private.blueprint_uuid(p_game_account_id);
    IF v_player <> ALL (v_players) THEN PERFORM private.blueprint_fail('LINK_NOT_ALLOWED', 'RELOAD'); END IF;
  ELSIF pg_catalog.cardinality(v_players) = 1 THEN
    v_player := v_players[1];
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'contract_version', 1,
    'player', v_player,
    'players', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'game_account_id', ga.id, 'handle', ga.handle, 'confirmed', ga.verification_status = 'VERIFIED')
        ORDER BY ga.created_at, ga.id)
      FROM public.game_accounts ga WHERE ga.id = ANY (v_players)), '[]'::jsonb),
    'lots', coalesce((
      SELECT pg_catalog.jsonb_agg(private.inventory_lot_json(i, l.canonical_name) || pg_catalog.jsonb_build_object(
          'player_id', i.game_account_id, 'own', true, 'is_private', i.is_private, 'revision', i.revision::text) ORDER BY i.id)
      FROM public.inventory i JOIN public.inventory_locations l ON l.id = i.location_id
      WHERE i.user_id = v_actor AND i.game_account_id = v_player), '[]'::jsonb),
    -- Lots without a player, and the number of lots of removed players.
    'unassigned', coalesce((
      SELECT pg_catalog.jsonb_agg(private.inventory_lot_json(i, l.canonical_name) || pg_catalog.jsonb_build_object(
          'player_id', NULL, 'own', true, 'is_private', true, 'revision', i.revision::text) ORDER BY i.id)
      FROM public.inventory i JOIN public.inventory_locations l ON l.id = i.location_id
      WHERE i.user_id = v_actor AND i.game_account_id IS NULL), '[]'::jsonb),
    'removed_player_lots', (SELECT count(*) FROM public.inventory i
      WHERE i.user_id = v_actor AND i.game_account_id <> ALL (v_players)));
END;
$$;

-- Shared lots of the players in the active crew. Private lots leave no trace
-- here, not even the caller's own. `player_id` is the internal id of the player
-- (game_accounts.id): opaque and stable, so the crew can tell players apart. The
-- id of the sign-in account (auth.users.id) is not returned.
CREATE FUNCTION public.get_crew_inventory_v1(p_contract_version jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_group uuid;
BEGIN
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  v_group := private.inventory_active_crew(v_actor);
  RETURN pg_catalog.jsonb_build_object(
    'contract_version', 1,
    'crew', (SELECT pg_catalog.jsonb_build_object('group_id', g.id, 'name', g.name) FROM public.groups g WHERE g.id = v_group),
    'lots', coalesce((
      SELECT pg_catalog.jsonb_agg(private.inventory_lot_json(c.lot, c.location) || pg_catalog.jsonb_build_object(
          'player_id', (c.lot).game_account_id, 'player_name', c.handle, 'own', (c.lot).user_id = v_actor)
        ORDER BY (c.lot).id)
      FROM private.inventory_crew_lots(v_group) c), '[]'::jsonb));
END;
$$;

-- The materials that can be booked and their kind of unit. The web server and the
-- checks below use the same source, so the form offers what is accepted.
CREATE FUNCTION public.get_inventory_materials_v1(p_contract_version jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.blueprint_actor(true);
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  RETURN pg_catalog.jsonb_build_object(
    'contract_version', 1,
    'channel', 'LIVE',
    'dataset', (SELECT d.version FROM public.scmdb_blueprint_datasets d
      WHERE d.source = 'SCMDB' AND d.channel = 'LIVE' AND d.status = 'ACTIVE'),
    'units', coalesce((
      SELECT pg_catalog.jsonb_object_agg(m.material, CASE WHEN m.is_count THEN 'count' ELSE 'volume' END)
      FROM private.inventory_materials() m WHERE m.is_count IS NOT NULL), '{}'::jsonb));
END;
$$;

-- Previous crew function, for callers that are not switched yet.
CREATE OR REPLACE FUNCTION public.get_active_group_inventory() RETURNS TABLE (
  inventory_id bigint, owner_user_id uuid, player_name text, material text, amount numeric, amount_micro_scu bigint,
  input_unit text, quality integer, location_id uuid, location_name text, created_at timestamptz, updated_at timestamptz
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  SELECT (c.lot).id, (c.lot).user_id, c.handle, (c.lot).material, (c.lot).amount, (c.lot).amount_micro_scu,
    (c.lot).input_unit, (c.lot).quality, (c.lot).location_id, c.location, (c.lot).created_at, (c.lot).updated_at
  FROM private.inventory_crew_lots(private.inventory_active_crew(private.blueprint_actor(true))) c;
END;
$$;

-- ---------------------------------------------------------------------------
-- Changes. private.crew_begin locks the account row, so all changes of one
-- account run one after another, and answers a repeated request with its
-- stored result. No change can therefore book twice.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.add_inventory_lot_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_game_account_id jsonb DEFAULT NULL,
  p_material jsonb DEFAULT NULL, p_amount_micro_scu jsonb DEFAULT NULL, p_input_unit jsonb DEFAULT NULL,
  p_quality jsonb DEFAULT NULL, p_location_id jsonb DEFAULT NULL, p_private jsonb DEFAULT NULL,
  p_separate jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_request jsonb := pg_catalog.jsonb_build_object('rpc', 'add_inventory_lot_v1', 'player', p_game_account_id,
    'material', p_material, 'amount', p_amount_micro_scu, 'unit', p_input_unit, 'quality', p_quality,
    'location', p_location_id, 'private', p_private, 'separate', p_separate);
  v_result jsonb := private.crew_begin(v_actor, NULL, p_contract_version, p_operation_id, v_request);
  v_player uuid;
  v_material text;
  v_micro bigint;
  v_unit text;
  v_quality integer;
  v_location uuid;
  v_private boolean;
  v_lot bigint;
BEGIN
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;
  v_player := private.blueprint_uuid(p_game_account_id);
  v_material := pg_catalog.btrim(p_material #>> '{}');
  IF pg_catalog.jsonb_typeof(p_material) IS DISTINCT FROM 'string' OR pg_catalog.length(v_material) NOT BETWEEN 1 AND 200
    OR v_material ~ '[[:cntrl:]]' THEN
    PERFORM private.blueprint_fail('MATERIAL_REQUIRED', 'NONE');
  END IF;
  v_micro := private.inventory_bigint(p_amount_micro_scu, 'AMOUNT_OUT_OF_RANGE');
  v_unit := private.inventory_unit(p_input_unit);
  v_quality := private.inventory_quality(p_quality);
  v_location := private.blueprint_uuid(p_location_id);
  v_private := private.inventory_boolean(p_private);
  PERFORM private.blueprint_own_player(v_actor, v_player);
  PERFORM private.inventory_require_location(v_location);
  PERFORM private.inventory_require_material(v_material, v_unit);

  v_lot := private.inventory_merge_target(v_player, v_material, v_quality, v_location, v_private, v_unit, NULL,
    private.inventory_boolean(p_separate));
  IF v_lot IS NOT NULL THEN
    PERFORM private.inventory_increase(v_lot, v_micro);
    RETURN private.inventory_finish(v_actor, p_operation_id, v_request, 'MERGED', v_lot);
  END IF;
  INSERT INTO public.inventory (user_id, game_account_id, player_name, material, amount, amount_micro_scu, input_unit,
    quality, location_id, is_private, created_at, updated_at)
  SELECT v_actor, ga.id, ga.handle, v_material, private.inventory_amount(v_micro, v_unit), v_micro, v_unit,
    v_quality, v_location, v_private, pg_catalog.now(), pg_catalog.now()
  FROM public.game_accounts ga WHERE ga.id = v_player
  RETURNING id INTO v_lot;
  RETURN private.inventory_finish(v_actor, p_operation_id, v_request, 'CREATED', v_lot);
END;
$$;

-- Corrects quantity, unit, quality or location. Only a changed quality or
-- location can join the lot with another one; the visibility stays.
CREATE FUNCTION public.update_inventory_lot_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_lot_id jsonb DEFAULT NULL,
  p_expected_revision jsonb DEFAULT NULL, p_amount_micro_scu jsonb DEFAULT NULL, p_input_unit jsonb DEFAULT NULL,
  p_quality jsonb DEFAULT NULL, p_location_id jsonb DEFAULT NULL, p_separate jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_request jsonb := pg_catalog.jsonb_build_object('rpc', 'update_inventory_lot_v1', 'lot', p_lot_id,
    'revision', p_expected_revision, 'amount', p_amount_micro_scu, 'unit', p_input_unit, 'quality', p_quality,
    'location', p_location_id, 'separate', p_separate);
  v_result jsonb := private.crew_begin(v_actor, NULL, p_contract_version, p_operation_id, v_request);
  v_lot public.inventory;
  v_micro bigint;
  v_unit text;
  v_quality integer;
  v_location uuid;
  v_target bigint;
BEGIN
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;
  v_micro := private.inventory_bigint(p_amount_micro_scu, 'AMOUNT_OUT_OF_RANGE');
  v_unit := private.inventory_unit(p_input_unit);
  v_quality := private.inventory_quality(p_quality);
  v_location := private.blueprint_uuid(p_location_id);
  v_lot := private.inventory_own_lot(v_actor, private.inventory_bigint(p_lot_id, 'LOT_ID_INVALID'),
    private.inventory_bigint(p_expected_revision, 'INVALID_INPUT'));
  IF v_lot.game_account_id IS NULL THEN PERFORM private.blueprint_fail('LOT_NOT_ASSIGNED', 'RELOAD'); END IF;
  IF private.inventory_is_count(v_unit) IS DISTINCT FROM private.inventory_is_count(v_lot.input_unit) THEN
    PERFORM private.blueprint_fail('UNIT_NOT_ALLOWED_FOR_MATERIAL_KIND', 'NONE');
  END IF;
  -- Also for a lot from before: hiding and deleting it stay possible.
  PERFORM private.inventory_require_material(v_lot.material, v_unit);
  -- An archived location may stay, but not be chosen.
  IF v_location <> v_lot.location_id THEN PERFORM private.inventory_require_location(v_location); END IF;

  IF v_quality <> v_lot.quality OR v_location <> v_lot.location_id THEN
    v_target := private.inventory_merge_target(v_lot.game_account_id, v_lot.material, v_quality, v_location,
      v_lot.is_private, v_unit, v_lot.id, private.inventory_boolean(p_separate));
  END IF;
  IF v_target IS NOT NULL THEN
    PERFORM private.inventory_increase(v_target, v_micro);
    DELETE FROM public.inventory i WHERE i.id = v_lot.id;
    RETURN private.inventory_finish(v_actor, p_operation_id, v_request, 'MERGED', v_target);
  END IF;
  UPDATE public.inventory i
  SET amount = private.inventory_amount(v_micro, v_unit), amount_micro_scu = v_micro, input_unit = v_unit,
    quality = v_quality, location_id = v_location, revision = i.revision + 1, updated_at = pg_catalog.now()
  WHERE i.id = v_lot.id;
  RETURN private.inventory_finish(v_actor, p_operation_id, v_request, 'UPDATED', v_lot.id);
END;
$$;

-- Changes nothing but the visibility: id, quantity, time of the last change
-- and every other lot stay as they are.
CREATE FUNCTION public.set_inventory_lot_private_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_lot_id jsonb DEFAULT NULL,
  p_expected_revision jsonb DEFAULT NULL, p_private jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_request jsonb := pg_catalog.jsonb_build_object('rpc', 'set_inventory_lot_private_v1', 'lot', p_lot_id,
    'revision', p_expected_revision, 'private', p_private);
  v_result jsonb := private.crew_begin(v_actor, NULL, p_contract_version, p_operation_id, v_request);
  v_lot public.inventory;
  v_private boolean;
BEGIN
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;
  v_private := private.inventory_boolean(p_private);
  v_lot := private.inventory_own_lot(v_actor, private.inventory_bigint(p_lot_id, 'LOT_ID_INVALID'),
    private.inventory_bigint(p_expected_revision, 'INVALID_INPUT'));
  IF v_lot.game_account_id IS NULL THEN PERFORM private.blueprint_fail('LOT_NOT_ASSIGNED', 'RELOAD'); END IF;
  UPDATE public.inventory i SET is_private = v_private, revision = i.revision + 1
  WHERE i.id = v_lot.id AND i.is_private <> v_private;
  RETURN private.inventory_finish(v_actor, p_operation_id, v_request, CASE WHEN v_private THEN 'PRIVATE' ELSE 'SHARED' END, v_lot.id);
END;
$$;

CREATE FUNCTION public.delete_inventory_lot_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_lot_id jsonb DEFAULT NULL,
  p_expected_revision jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_request jsonb := pg_catalog.jsonb_build_object('rpc', 'delete_inventory_lot_v1', 'lot', p_lot_id, 'revision', p_expected_revision);
  v_result jsonb := private.crew_begin(v_actor, NULL, p_contract_version, p_operation_id, v_request);
  v_lot public.inventory;
BEGIN
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;
  v_lot := private.inventory_own_lot(v_actor, private.inventory_bigint(p_lot_id, 'LOT_ID_INVALID'),
    private.inventory_bigint(p_expected_revision, 'INVALID_INPUT'));
  DELETE FROM public.inventory i WHERE i.id = v_lot.id;
  RETURN private.inventory_finish(v_actor, p_operation_id, v_request, 'DELETED', v_lot.id);
END;
$$;

-- Gives lots from before to an own player. They stay private and separate;
-- sharing them is a second, explicit step.
CREATE FUNCTION public.assign_inventory_lots_v1(
  p_contract_version jsonb DEFAULT NULL, p_operation_id jsonb DEFAULT NULL, p_game_account_id jsonb DEFAULT NULL,
  p_lot_ids jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_request jsonb := pg_catalog.jsonb_build_object('rpc', 'assign_inventory_lots_v1', 'player', p_game_account_id, 'lots', p_lot_ids);
  v_result jsonb := private.crew_begin(v_actor, NULL, p_contract_version, p_operation_id, v_request);
  v_player uuid;
  v_ids bigint[];
  v_rows integer;
BEGIN
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;
  v_player := private.blueprint_uuid(p_game_account_id);
  IF pg_catalog.jsonb_typeof(p_lot_ids) IS DISTINCT FROM 'array' THEN PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE'); END IF;
  IF pg_catalog.jsonb_array_length(p_lot_ids) NOT BETWEEN 1 AND 1000 THEN PERFORM private.blueprint_fail('LOTS_REQUIRED', 'NONE'); END IF;
  SELECT array_agg(DISTINCT private.inventory_bigint(e, 'LOT_ID_INVALID')) INTO v_ids FROM pg_catalog.jsonb_array_elements(p_lot_ids) e;
  PERFORM private.blueprint_own_player(v_actor, v_player);
  UPDATE public.inventory i SET game_account_id = v_player, player_name = ga.handle, revision = i.revision + 1
  FROM public.game_accounts ga
  WHERE ga.id = v_player AND i.id = ANY (v_ids) AND i.user_id = v_actor AND i.game_account_id IS NULL;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> pg_catalog.cardinality(v_ids) THEN PERFORM private.blueprint_fail('LOT_NOT_FOUND', 'RELOAD'); END IF;
  RETURN private.inventory_finish(v_actor, p_operation_id, v_request, 'ASSIGNED', NULL);
END;
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v record;
BEGIN
  FOR v IN
    SELECT p.oid::regprocedure AS f, n.nspname = 'public' AS open
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE (n.nspname = 'private' AND p.proname LIKE 'inventory\_%')
      OR (n.nspname = 'public' AND p.proname IN ('get_my_inventory_v1', 'get_crew_inventory_v1', 'get_inventory_materials_v1',
        'add_inventory_lot_v1',
        'update_inventory_lot_v1', 'set_inventory_lot_private_v1', 'delete_inventory_lot_v1', 'assign_inventory_lots_v1',
        'get_active_group_inventory'))
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', v.f);
    IF v.open THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', v.f); END IF;
  END LOOP;

  IF has_table_privilege('authenticated', 'public.inventory', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
    OR has_any_column_privilege('authenticated', 'public.inventory', 'SELECT, INSERT, UPDATE')
    OR has_table_privilege('anon', 'public.inventory', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
    OR EXISTS (SELECT 1 FROM public.inventory i WHERE i.game_account_id IS NOT NULL OR NOT i.is_private) THEN
    RAISE EXCEPTION 'INVENTORY_PLAYER_POSTCHECK_FAILED';
  END IF;
END;
$$;

-- The API reads the changed functions right after the commit.
NOTIFY pgrst, 'reload schema';

COMMIT;
