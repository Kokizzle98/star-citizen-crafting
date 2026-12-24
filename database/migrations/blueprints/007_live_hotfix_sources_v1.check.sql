-- Reads only: does the database stand before or after 007? For the time before and
-- after it and for its way back. Answer in `state`:
--   BEFORE_007         007 can be applied
--   AFTER_007          007 is applied
--   BACK_WITH_HOTFIX   007 was taken back while HOTFIX entries exist; it can be applied again
--   UNCLEAR            stop; the other columns say why
-- `hotfix_entries` counts stored entries with that origin, never names or accounts.

BEGIN TRANSACTION READ ONLY;
SET LOCAL search_path = '';

SELECT
  CASE WHEN f.others OR f.callers <> ARRAY['private none', 'public authenticated', 'public authenticated'] THEN 'UNCLEAR'
    WHEN f.before AND NOT h.objects AND c.rule = 'LIVE' THEN 'BEFORE_007'
    WHEN f.before AND NOT h.objects AND c.rule = 'LIVE+HOTFIX' AND e.hotfix_entries > 0 THEN 'BACK_WITH_HOTFIX'
    WHEN f.after AND h.complete AND c.rule = 'LIVE+HOTFIX' THEN 'AFTER_007'
    ELSE 'UNCLEAR' END AS state,
  c.rule, e.hotfix_entries, h.objects AS some_objects, h.complete AS all_objects, f.sources, f.callers
FROM (
  SELECT coalesce(bool_and(x.md5 = x.old), false) AS before, coalesce(bool_and(x.md5 = x.new), false) AS after,
    count(x.md5) <> 3 OR NOT bool_and(x.definer = x.public) OR NOT bool_and(x.config = ARRAY['search_path=""']) AS others,
    array_agg(x.md5 ORDER BY x.signature) AS sources, array_agg(x.callers ORDER BY x.signature) AS callers
  FROM (
    SELECT s.signature, s.old, s.new, pg_catalog.md5(pg_catalog.replace(p.prosrc, E'\r', '')) AS md5, p.prosecdef AS definer,
      p.proconfig AS config, s.signature LIKE 'public.%' AS public,
      pg_catalog.split_part(s.signature, '.', 1) || ' ' || coalesce((
        SELECT pg_catalog.string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END, ',' ORDER BY a.grantee::regrole::text)
        FROM pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a WHERE a.grantee <> p.proowner), 'none') AS callers
    FROM (VALUES
      ('private.blueprint_sync_fields(bigint, private.blueprint_release_windows, timestamptz)', '326b8fa4335b13b92bbdfd27e51038b2', '366bd8e351765475fbdf9daa50140202'),
      ('public.prepare_blueprint_sync_v1(jsonb)', '4a0a9085b6ecf482fc4e428686ef2dce', 'aa8bcc2e3c722fd17f88784bb46ac1c7'),
      ('public.commit_blueprint_import_v1(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb)', '02eb9d42d992a425fb9cea8da17b1ef8', 'caedc690966c095b9a2d6b03a1551dab')
    ) AS s(signature, old, new)
    LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(s.signature)
  ) x
) f
CROSS JOIN (
  SELECT count(o.found) > 0 AS objects, count(o.found) = 11 AS complete FROM (VALUES
    (to_regprocedure('private.blueprint_watcher_sources()')::text),
    (to_regprocedure('private.blueprint_catalog_revision(public.scmdb_blueprint_datasets)')::text),
    (to_regclass('private.blueprint_before_007')::text),
    (to_regclass('private.blueprint_catalog_contents')::text),
    (to_regprocedure('private.blueprint_catalog_changed()')::text),
    ((SELECT a.attname::text FROM pg_catalog.pg_attribute a WHERE a.attrelid = to_regclass('public.blueprint_read_pins')
      AND a.attname = 'catalog_revision' AND NOT a.attisdropped)),
    -- One row per trigger; a disabled one does not count.
    ((SELECT g.tgname::text FROM pg_catalog.pg_trigger g WHERE g.tgrelid = to_regclass('public.scmdb_blueprint_catalog')
      AND g.tgname = 'scmdb_blueprint_catalog_inserted' AND g.tgenabled = 'O')),
    ((SELECT g.tgname::text FROM pg_catalog.pg_trigger g WHERE g.tgrelid = to_regclass('public.scmdb_blueprint_catalog')
      AND g.tgname = 'scmdb_blueprint_catalog_updated' AND g.tgenabled = 'O')),
    ((SELECT g.tgname::text FROM pg_catalog.pg_trigger g WHERE g.tgrelid = to_regclass('public.scmdb_blueprint_catalog')
      AND g.tgname = 'scmdb_blueprint_catalog_deleted' AND g.tgenabled = 'O')),
    ((SELECT g.tgname::text FROM pg_catalog.pg_trigger g WHERE g.tgrelid = to_regclass('public.scmdb_blueprint_catalog')
      AND g.tgname = 'scmdb_blueprint_catalog_truncated' AND g.tgenabled = 'O')),
    ((SELECT g.tgname::text FROM pg_catalog.pg_trigger g WHERE g.tgrelid = to_regclass('public.blueprints')
      AND g.tgname = 'blueprints_guid_changed' AND g.tgenabled = 'O'))
  ) AS o(found)
) h
CROSS JOIN (
  SELECT (SELECT CASE pg_catalog.pg_get_constraintdef(k.oid)
      WHEN 'CHECK ((((recording_provenance = ''MANUAL''::text) AND (technical_source = ''WEB_UI''::text)) OR ((recording_provenance = ''WATCHER''::text) AND (technical_source = ''GAME_LOG_LIVE''::text))))' THEN 'LIVE'
      WHEN 'CHECK ((((recording_provenance = ''MANUAL''::text) AND (technical_source = ''WEB_UI''::text)) OR ((recording_provenance = ''WATCHER''::text) AND (technical_source = ANY (ARRAY[''GAME_LOG_LIVE''::text, ''GAME_LOG_HOTFIX''::text])))))' THEN 'LIVE+HOTFIX'
      ELSE 'OTHER' END
    FROM pg_catalog.pg_constraint k WHERE k.conrelid = to_regclass('public.player_blueprint_states')
      AND k.conname = 'player_blueprint_states_source_check') AS rule
) c
CROSS JOIN (
  SELECT count(*) AS hotfix_entries FROM public.player_blueprint_states s WHERE s.technical_source = 'GAME_LOG_HOTFIX'
) e;

ROLLBACK;
