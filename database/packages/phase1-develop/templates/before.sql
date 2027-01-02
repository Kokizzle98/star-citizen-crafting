SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';
SET LOCAL idle_in_transaction_session_timeout = '60s';
SET LOCAL transaction_timeout = '5min';

-- ---------------------------------------------------------------------------
-- 1. The confirmed target. The values come from a private file that is loaded
--    in the same session (README.md). Without it nothing starts.
-- ---------------------------------------------------------------------------
DO $package$
DECLARE
  v_name text;
  v_missing text[];
BEGIN
  IF pg_current_xact_id_if_assigned() IS NOT NULL THEN
    RAISE EXCEPTION 'VECTOR_PACKAGE_REFUSED: TRANSACTION_NOT_FRESH';
  END IF;
  FOREACH v_name IN ARRAY ARRAY['build', 'target', 'write_pause', 'role', 'database', 'system', 'structure', 'rest',
    'rows', 'ownership_rows', 'lots', 'sequence_rights'] LOOP
    IF coalesce(current_setting('vector.package_' || v_name, true), '') = '' THEN v_missing := v_missing || v_name; END IF;
  END LOOP;
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'VECTOR_PACKAGE_REFUSED: BINDING_MISSING %', v_missing;
  END IF;
  IF current_setting('vector.package_build') <> '/*@build@*/' THEN
    RAISE EXCEPTION 'VECTOR_PACKAGE_REFUSED: BINDING_OF_ANOTHER_BUILD';
  END IF;
  IF current_setting('vector.package_target') <> '/*@target@*/' THEN
    RAISE EXCEPTION 'VECTOR_PACKAGE_REFUSED: TARGET_NOT_CONFIRMED';
  END IF;
  IF current_setting('vector.package_write_pause') <> 'CONFIRMED' THEN
    RAISE EXCEPTION 'VECTOR_PACKAGE_REFUSED: WRITE_PAUSE_NOT_CONFIRMED';
  END IF;
  IF current_setting('vector.package_sequence_rights') NOT IN ('NONE', 'ALL') THEN
    RAISE EXCEPTION 'VECTOR_PACKAGE_REFUSED: SEQUENCE_RIGHTS_NOT_CONFIRMED';
  END IF;
  IF current_setting('vector.package_database') <> current_database()
    OR current_setting('vector.package_system') <> (SELECT s.system_identifier::text FROM pg_control_system() s) THEN
    RAISE EXCEPTION 'VECTOR_PACKAGE_REFUSED: WRONG_TARGET';
  END IF;
  IF current_setting('server_version_num')::integer / 10000 <> 17 THEN
    RAISE EXCEPTION 'VECTOR_PACKAGE_REFUSED: WRONG_SERVER_VERSION';
  END IF;
  IF current_user <> current_setting('vector.package_role') OR session_user <> current_user THEN
    RAISE EXCEPTION 'VECTOR_PACKAGE_REFUSED: WRONG_ROLE';
  END IF;
  IF NOT pg_try_advisory_xact_lock(/*@lock@*/) THEN
    RAISE EXCEPTION 'VECTOR_PACKAGE_REFUSED: ALREADY_RUNNING';
  END IF;
END;
$package$;

-- ---------------------------------------------------------------------------
-- 2. Rights of the executing role
-- ---------------------------------------------------------------------------
DO $package$
DECLARE
  v_missing text[];
BEGIN
  SELECT array_agg(r.what ORDER BY r.what) INTO v_missing FROM (
    SELECT 'CREATE and USAGE on schema ' || s.name AS what FROM (VALUES ('public'), ('private')) s(name)
      WHERE to_regnamespace(s.name) IS NULL OR NOT has_schema_privilege(s.name, 'CREATE')
        OR NOT has_schema_privilege(s.name, 'USAGE')
    UNION ALL
    SELECT a.p || ' on ' || a.t FROM (VALUES ('auth.users', 'SELECT'), ('auth.users', 'REFERENCES'),
        ('auth.sessions', 'SELECT'), ('auth.sessions', 'DELETE')) a(t, p)
      WHERE to_regclass(a.t) IS NULL OR NOT coalesce(has_table_privilege(to_regclass(a.t), a.p), false)
    UNION ALL
    SELECT 'ownership of ' || c.oid::regclass FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('public', 'private') AND c.relkind IN ('r', 'p') AND NOT pg_has_role(c.relowner, 'USAGE')
    UNION ALL
    SELECT 'reading every row (BYPASSRLS)' FROM pg_roles r
      WHERE r.rolname = current_user AND NOT r.rolbypassrls AND NOT r.rolsuper
  ) r;
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'VECTOR_PACKAGE_REFUSED: RIGHTS_MISSING %', v_missing;
  END IF;
END;
$package$;

-- ---------------------------------------------------------------------------
-- 3. No writes from here to the end, in one fixed order. Reading goes on until
--    a step changes a table. Then what is there now is recorded.
-- ---------------------------------------------------------------------------
DO $package$
DECLARE
  v_table text;
BEGIN
  FOR v_table IN
    SELECT format('%I.%I', n.nspname, c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'private') AND c.relkind IN ('r', 'p')
    ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C"
  LOOP
    EXECUTE 'LOCK TABLE ' || v_table || ' IN SHARE ROW EXCLUSIVE MODE';
  END LOOP;
END;
$package$;

/*@settings-on@*/

CREATE TEMP TABLE package_expected ON COMMIT DROP AS
SELECT * FROM (VALUES
/*@expected@*/
) e(name, fingerprint, is_new, is_optional);

CREATE TEMP TABLE package_before ON COMMIT DROP AS
SELECT q.name, md5(q.value) AS fingerprint FROM (
/*@structure@*/
) q;

CREATE TEMP TABLE package_rows_before ON COMMIT DROP AS
/*@rows@*/;

DO $package$
DECLARE
  v_new integer := (SELECT count(*) FROM pg_temp.package_expected e WHERE e.is_new);
  v_found integer := (SELECT count(*) FROM pg_temp.package_expected e JOIN pg_temp.package_before b USING (name) WHERE e.is_new);
  v_full text;
  v_rest text;
  v_rows text;
  v_ownership bigint := (SELECT r.n FROM pg_temp.package_rows_before r WHERE r.name = 'public.user_blueprint_ownership');
  v_lots bigint := (SELECT r.n FROM pg_temp.package_rows_before r WHERE r.name = 'public.inventory');
BEGIN
  IF v_found = v_new THEN RAISE EXCEPTION 'VECTOR_PACKAGE_REFUSED: ALREADY_APPLIED'; END IF;
  IF v_found > 0 THEN RAISE EXCEPTION 'VECTOR_PACKAGE_REFUSED: PARTIAL_STATE % of %', v_found, v_new; END IF;
  SELECT /*@full-hash@*/, /*@rest-hash@*/ INTO v_full, v_rest FROM pg_temp.package_before s;
  SELECT /*@rows-hash@*/ INTO v_rows FROM pg_temp.package_rows_before r;
  IF v_full <> current_setting('vector.package_structure') OR v_rest <> current_setting('vector.package_rest') THEN
    RAISE EXCEPTION 'VECTOR_PACKAGE_REFUSED: STRUCTURE_CHANGED since the binding was written';
  END IF;
  IF v_ownership IS DISTINCT FROM current_setting('vector.package_ownership_rows')::bigint
    OR v_lots IS DISTINCT FROM current_setting('vector.package_lots')::bigint THEN
    RAISE EXCEPTION 'VECTOR_PACKAGE_REFUSED: UNEXPECTED_COUNTS';
  END IF;
  IF v_rows <> current_setting('vector.package_rows') THEN
    RAISE EXCEPTION 'VECTOR_PACKAGE_REFUSED: ROWS_CHANGED since the binding was written';
  END IF;
END;
$package$;

/*@settings-off@*/
