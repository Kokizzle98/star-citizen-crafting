-- The complete way back of release-01-production.sql, first half: takes every
-- object of the application out of the schemas public and private. The second half
-- is the backup taken before the package. Both run in ONE transaction, see
-- README.md. Not a migration. Alone it would leave an empty application, so it
-- only runs together with a backup and only before the first new booking.
--
-- The default rights of the executing role in both schemas are taken away as well:
-- otherwise the tables of the backup would get more rights than they had. The
-- backup puts them back at its end. Kept: both schemas, objects of extensions, functions used
-- by event triggers, everything in other schemas (sign-in accounts, sessions).

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';
SET LOCAL client_min_messages = 'warning';

DO $$
DECLARE
  v_table text;
  v_object record;
  v_found boolean;
BEGIN
  IF coalesce(current_setting('vector.package_target', true), '') <> 'PRODUCTION'
    OR coalesce(current_setting('vector.package_write_pause', true), '') <> 'CONFIRMED'
    OR coalesce(current_setting('vector.package_way_back', true), '') <> 'BACKUP_FOLLOWS'
    OR current_setting('vector.package_database', true) IS DISTINCT FROM current_database()
    OR current_setting('vector.package_system', true) IS DISTINCT FROM (SELECT s.system_identifier::text FROM pg_control_system() s) THEN
    RAISE EXCEPTION 'WAY_BACK_REFUSED: BINDING';
  END IF;
  IF to_regclass('public.player_blueprint_states') IS NULL THEN RAISE EXCEPTION 'WAY_BACK_REFUSED: the package is not applied'; END IF;

  FOR v_table IN SELECT c.oid::regclass::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'private') AND c.relkind IN ('r', 'p') ORDER BY c.oid LOOP
    EXECUTE format('LOCK TABLE %s IN ACCESS EXCLUSIVE MODE', v_table);
  END LOOP;
  -- What only the new version can have written. It is not in the backup.
  FOREACH v_table IN ARRAY ARRAY['public.player_blueprint_states', 'public.blueprint_events', 'public.blueprint_operations',
    'private.scmdb_publications'] LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s)', v_table) INTO v_found;
    IF v_found THEN RAISE EXCEPTION 'WAY_BACK_REFUSED: new rows in %', v_table; END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.inventory i WHERE i.game_account_id IS NOT NULL OR NOT i.is_private) THEN
    RAISE EXCEPTION 'WAY_BACK_REFUSED: lots of players exist';
  END IF;

  FOR v_object IN
    SELECT n.nspname AS name, a.grantee::regrole::text AS role, CASE d.defaclobjtype WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' ELSE 'FUNCTIONS' END AS kind
    FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace, aclexplode(d.defaclacl) a
    WHERE n.nspname IN ('public', 'private') AND d.defaclrole = current_user::regrole AND d.defaclobjtype IN ('r', 'S', 'f')
      AND a.grantee NOT IN (0, d.defaclrole) GROUP BY 1, 2, 3
  LOOP
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE ALL ON %s FROM %s', v_object.name, v_object.kind, v_object.role);
  END LOOP;

  FOR v_object IN
    SELECT c.oid, c.oid::regclass::text AS name, CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END AS kind
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'private') AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
    ORDER BY c.relkind = 'S', c.oid
  LOOP
    IF EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = v_object.oid) THEN
      EXECUTE format('DROP %s %s CASCADE', v_object.kind, v_object.name);
    END IF;
  END LOOP;
  FOR v_object IN
    SELECT p.oid, p.oid::regprocedure::text AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public', 'private')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
      AND NOT EXISTS (SELECT 1 FROM pg_event_trigger e WHERE e.evtfoid = p.oid)
  LOOP
    IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_object.oid) THEN
      -- Without CASCADE: something outside that still needs one of them has to stop this.
      EXECUTE format('DROP ROUTINE %s', v_object.name);
    END IF;
  END LOOP;
END;
$$;
