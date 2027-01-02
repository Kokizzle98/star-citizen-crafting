SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

/*@settings-on@*/

CREATE TEMP TABLE package_after ON COMMIT DROP AS
SELECT q.name, md5(q.value) AS fingerprint FROM (
/*@structure@*/
) q;

CREATE TEMP TABLE package_rows_after ON COMMIT DROP AS
/*@rows@*/;

-- ---------------------------------------------------------------------------
-- 1. Structure: exactly the reviewed difference, nothing missing, nothing more
-- ---------------------------------------------------------------------------
DO $package$
DECLARE
  v_names text[];
BEGIN
  SELECT array_agg(e.name ORDER BY e.name) INTO v_names
  FROM pg_temp.package_expected e LEFT JOIN pg_temp.package_after a USING (name)
  WHERE a.fingerprint IS DISTINCT FROM e.fingerprint AND NOT (e.is_optional AND a.name IS NULL);
  IF v_names IS NOT NULL THEN RAISE EXCEPTION 'VECTOR_PACKAGE_FAILED: STRUCTURE_NOT_AS_REVIEWED %', v_names[1:20]; END IF;

  -- Rights that follow the target's default privileges: none or all of them, as confirmed.
  IF NOT /*@group-as-bound@*/ THEN
    RAISE EXCEPTION 'VECTOR_PACKAGE_FAILED: SEQUENCE_RIGHTS % of %, confirmed %', /*@group-found@*/, /*@group-total@*/,
      current_setting('vector.package_sequence_rights');
  END IF;

  SELECT array_agg(a.name ORDER BY a.name) INTO v_names
  FROM pg_temp.package_after a LEFT JOIN pg_temp.package_before b USING (name)
  WHERE a.fingerprint IS DISTINCT FROM b.fingerprint
    AND NOT EXISTS (SELECT 1 FROM pg_temp.package_expected e WHERE e.name = a.name);
  IF v_names IS NOT NULL THEN RAISE EXCEPTION 'VECTOR_PACKAGE_FAILED: UNEXPECTED_CHANGE %', v_names[1:20]; END IF;

  SELECT array_agg(b.name ORDER BY b.name) INTO v_names
  FROM pg_temp.package_before b LEFT JOIN pg_temp.package_after a USING (name)
  WHERE a.name IS NULL AND b.name !~ /*@removed@*/;
  IF v_names IS NOT NULL THEN RAISE EXCEPTION 'VECTOR_PACKAGE_FAILED: UNEXPECTED_REMOVAL %', v_names[1:20]; END IF;

  SELECT array_agg(a.name ORDER BY a.name) INTO v_names FROM pg_temp.package_after a WHERE a.name ~ /*@removed@*/;
  IF v_names IS NOT NULL THEN RAISE EXCEPTION 'VECTOR_PACKAGE_FAILED: STILL_THERE %', v_names[1:20]; END IF;
END;
$package$;

-- ---------------------------------------------------------------------------
-- 2. Rows: every previous table has the same rows with the same content
-- ---------------------------------------------------------------------------
DO $package$
DECLARE
  v_names text[];
BEGIN
  SELECT array_agg(coalesce(a.name, b.name) ORDER BY 1) INTO v_names
  FROM pg_temp.package_rows_before b FULL JOIN pg_temp.package_rows_after a USING (name)
  WHERE (a.n, a.fingerprint) IS DISTINCT FROM (b.n, b.fingerprint);
  IF v_names IS NOT NULL THEN RAISE EXCEPTION 'VECTOR_PACKAGE_FAILED: ROWS_CHANGED %', v_names; END IF;
END;
$package$;

-- ---------------------------------------------------------------------------
-- 3. What must hold for the owner's decisions, asked directly and not only
--    through the comparison above
-- ---------------------------------------------------------------------------
DO $package$
DECLARE
  v_table text;
  v_count bigint;
  v_names text[];
  v_call text;
BEGIN
  -- New tables start empty. The three with a fixed content are named here.
  FOR v_table, v_count IN SELECT * FROM (VALUES
    /*@new-table-rows@*/
  ) t(name, n) LOOP
    DECLARE
      v_found bigint;
    BEGIN
      EXECUTE 'SELECT count(*) FROM ' || v_table INTO v_found;
      IF v_found <> v_count THEN RAISE EXCEPTION 'VECTOR_PACKAGE_FAILED: NOT_EMPTY %', v_table; END IF;
    END;
  END LOOP;

  IF EXISTS (SELECT 1 FROM public.inventory i WHERE i.is_private IS NOT TRUE OR i.game_account_id IS NOT NULL) THEN
    RAISE EXCEPTION 'VECTOR_PACKAGE_FAILED: LOT_SHARED_OR_ASSIGNED';
  END IF;
  IF EXISTS (SELECT 1 FROM private.player_verification_settings s WHERE s.enabled_since IS NOT NULL) THEN
    RAISE EXCEPTION 'VECTOR_PACKAGE_FAILED: RSI_CHECK_ENABLED';
  END IF;

  -- No direct access of the application, neither to a table nor to one column.
  SELECT array_agg(r.role || ' ' || p.privilege || ' ' || t.name) INTO v_names
  FROM (VALUES ('anon'), ('authenticated')) r(role)
  CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) p(privilege)
  CROSS JOIN (VALUES ('public.user_blueprint_ownership'), ('public.inventory')) t(name)
  WHERE has_table_privilege(r.role, t.name, p.privilege)
    OR (p.privilege <> 'DELETE' AND has_any_column_privilege(r.role, t.name, p.privilege));
  IF v_names IS NOT NULL THEN RAISE EXCEPTION 'VECTOR_PACKAGE_FAILED: DIRECT_ACCESS %', v_names; END IF;
  SELECT array_agg(c.oid::regclass::text) INTO v_names
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_temp.package_expected e ON e.name = format('relation %I.%I', n.nspname, c.relname) AND e.is_new
  WHERE c.relkind = 'r' AND NOT c.relrowsecurity;
  IF v_names IS NOT NULL THEN RAISE EXCEPTION 'VECTOR_PACKAGE_FAILED: RLS_OFF %', v_names; END IF;

  -- The previous functions are closed.
  FOREACH v_call IN ARRAY ARRAY['public.mark_blueprint_owned(NULL)', 'public.unmark_blueprint_owned(NULL)',
    'public.get_active_crew_blueprint_status()'] LOOP
    BEGIN
      EXECUTE 'SELECT * FROM ' || v_call;
      RAISE EXCEPTION 'VECTOR_PACKAGE_FAILED: PREVIOUS_FUNCTION_OPEN %', v_call;
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'CLIENT_UPGRADE_REQUIRED' THEN RAISE; END IF;
    END;
  END LOOP;
  SELECT array_agg(r.role || ' ' || f.name) INTO v_names
  FROM (VALUES ('anon'), ('authenticated'), ('service_role')) r(role) CROSS JOIN (VALUES
    ('public.add_or_merge_inventory_lot(text,numeric,bigint,text,text,integer,uuid)'),
    ('public.update_or_merge_inventory_lot(bigint,numeric,bigint,text,text,integer,uuid)')) f(name)
  WHERE has_function_privilege(r.role, f.name, 'EXECUTE');
  IF v_names IS NOT NULL THEN RAISE EXCEPTION 'VECTOR_PACKAGE_FAILED: PREVIOUS_FUNCTION_OPEN %', v_names; END IF;

  -- The automatic takeover asks for the registered desktop client in both functions.
  SELECT array_agg(f.name) INTO v_names FROM (VALUES
    ('public.prepare_blueprint_sync_v1(jsonb)'),
    ('public.commit_blueprint_import_v1(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)')) f(name)
  JOIN pg_proc p ON p.oid = f.name::regprocedure
  WHERE p.prosrc !~ 'v_\w+ uuid := private\.blueprint_desktop_actor\(\);';
  IF v_names IS NOT NULL THEN RAISE EXCEPTION 'VECTOR_PACKAGE_FAILED: WATCHER_CHECK_MISSING %', v_names; END IF;
END;
$package$;

/*@settings-off@*/
