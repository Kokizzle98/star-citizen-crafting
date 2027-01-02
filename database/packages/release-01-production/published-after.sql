-- The end of the transaction that published-before.sql begins: after the backup and
-- before COMMIT. Every previous table except the four of the catalog has to hold exactly
-- the rows it held before the way back, in the columns of the backup. If one differs,
-- somebody wrote after the backup: everything is taken back and nothing is lost.

DO $$
DECLARE
  v_table record;
  v_columns text;
  v_differs boolean;
BEGIN
  IF to_regclass('pg_temp.vector_set_aside') IS NULL THEN RAISE EXCEPTION 'WAY_BACK_REFUSED: published-before.sql is missing'; END IF;
  IF to_regclass('private.scmdb_publications') IS NOT NULL OR to_regclass('public.inventory') IS NULL THEN
    RAISE EXCEPTION 'WAY_BACK_REFUSED: the backup is missing or is not the one before the package';
  END IF;
  FOR v_table IN SELECT format('%I.%I', n.nspname, c.relname) AS name, c.oid, s.copy
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace LEFT JOIN pg_temp.vector_set_aside s ON s.name = format('%I.%I', n.nspname, c.relname)
    WHERE n.nspname IN ('public', 'private') AND c.relkind IN ('r', 'p')
      AND format('%I.%I', n.nspname, c.relname) <> ALL (ARRAY['public.scmdb_blueprint_datasets', 'public.scmdb_blueprint_catalog', 'public.scmdb_blueprint_reward_sources', 'public.blueprints']) LOOP
    IF v_table.copy IS NULL THEN RAISE EXCEPTION 'WAY_BACK_REFUSED: % is only in the backup', v_table.name; END IF;
    SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) INTO v_columns
      FROM pg_attribute a WHERE a.attrelid = v_table.oid AND a.attnum > 0 AND NOT a.attisdropped;
    EXECUTE format('SELECT EXISTS ((SELECT ROW(%1$s)::text FROM ONLY %2$s EXCEPT ALL SELECT ROW(%1$s)::text FROM %3$s)
      UNION ALL (SELECT ROW(%1$s)::text FROM %3$s EXCEPT ALL SELECT ROW(%1$s)::text FROM ONLY %2$s))', v_columns, v_table.name, v_table.copy) INTO v_differs;
    IF v_differs THEN RAISE EXCEPTION 'WAY_BACK_REFUSED: % was changed after the backup', v_table.name; END IF;
  END LOOP;
  -- Tables the backup does not have: with rows only those the package fills itself, a publication writes, or the operator enters.
  FOR v_table IN SELECT s.name, s.copy FROM pg_temp.vector_set_aside s WHERE to_regclass(s.name) IS NULL
    AND s.name <> ALL (ARRAY['private.blueprint_before_004', 'private.blueprint_before_007', 'private.blueprint_before_008',
      'private.blueprint_catalog_contents', 'private.blueprint_release_counter', 'private.inventory_before_005',
      'private.player_verification_settings', 'private.scmdb_before_006', 'private.scmdb_publications', 'private.scmdb_publisher',
      'private.scmdb_source_head', 'public.scmdb_fabricator_sources']) LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s)', v_table.copy) INTO v_differs;
    IF v_differs THEN RAISE EXCEPTION 'WAY_BACK_REFUSED: unexpected rows in %', v_table.name; END IF;
  END LOOP;
  IF (isfinite(current_setting('vector.package_pause_until', true)::timestamptz)
    AND clock_timestamp() < current_setting('vector.package_pause_until', true)::timestamptz) IS NOT TRUE THEN
    RAISE EXCEPTION 'WAY_BACK_REFUSED: WRITE PAUSE ENDED';
  END IF;
END;
$$;
