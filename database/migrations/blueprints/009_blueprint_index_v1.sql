-- The active LIVE catalog as a small list to recognise finds by, for the desktop.
--
-- Repository migration only. It is not applied to any database by this file's
-- presence; every hosted database needs the approval of
-- docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md.
-- Rules: BLUEPRINT_SYNC_V1.md, section "Index". Needs 007.
--
-- It adds one read function. State, prepare and commit stay as they are: they
-- never knew the version a client has on its disk. No data, right, release or
-- counter changes.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE
  v text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'get_blueprint_index_v1') THEN
    RAISE EXCEPTION 'BLUEPRINT_INDEX_ALREADY_APPLIED';
  END IF;
  SELECT string_agg(f.signature, ', ') INTO v FROM (VALUES
      ('private.blueprint_desktop_actor()'),
      ('private.blueprint_integer(jsonb)'),
      ('private.blueprint_require_v1(bigint)'),
      ('private.blueprint_fail(text, text, jsonb)'),
      ('private.blueprint_catalog_revision(public.scmdb_blueprint_datasets)')
    ) AS f(signature)
  WHERE to_regprocedure(f.signature) IS NULL;
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'BLUEPRINT_INDEX_PRECONDITION_FAILED: missing %', v;
  END IF;
END;
$$;

-- One statement reads version, revision and rows, so they always belong
-- together. The rows come as one value, because the API cuts longer row lists
-- without an error. REVIEW_REQUIRED is included: a client must see that a name
-- also fits an entry that is never booked.
CREATE FUNCTION public.get_blueprint_index_v1(
  p_contract_version jsonb DEFAULT NULL, p_known_revision jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_index jsonb;
  v_complete boolean;
BEGIN
  PERFORM private.blueprint_desktop_actor();
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  IF coalesce(pg_catalog.jsonb_typeof(p_known_revision), 'null') NOT IN ('null', 'string') THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;

  SELECT r.revision IS NOT NULL AND i.count = a.blueprint_total,
    pg_catalog.jsonb_build_object(
      'schema_version', 1, 'channel', a.channel, 'dataset', a.version, 'catalog_revision', r.revision,
      'count', i.count,
      'sha256', pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
        pg_catalog.concat_ws(E'\t', 'vector-blueprint-index-v1', a.channel, a.version, r.revision, i.count) || E'\n' || i.lines,
        'UTF8')), 'hex'),
      'unchanged', coalesce(p_known_revision #>> '{}' = r.revision, false))
    || CASE WHEN p_known_revision #>> '{}' = r.revision THEN '{}'::jsonb
      ELSE pg_catalog.jsonb_build_object('entries', i.entries) END
  INTO v_complete, v_index
  FROM public.scmdb_blueprint_datasets a
  CROSS JOIN LATERAL (SELECT private.blueprint_catalog_revision(a) AS revision) r
  CROSS JOIN LATERAL (
    SELECT count(*) AS count,
      coalesce(pg_catalog.string_agg(pg_catalog.concat_ws(E'\t', b.source_guid, c.source_tag, c.product_entity_class,
        coalesce(c.product_name, ''), c.review_state) || E'\n', '' ORDER BY b.source_guid COLLATE "C"), '') AS lines,
      coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('source_guid', b.source_guid, 'source_tag', c.source_tag,
        'product_entity_class', c.product_entity_class, 'product_name', c.product_name, 'review_state', c.review_state)
        ORDER BY b.source_guid COLLATE "C"), '[]'::jsonb) AS entries
    FROM public.scmdb_blueprint_catalog c JOIN public.blueprints b ON b.id = c.blueprint_id
    WHERE c.dataset_id = a.id
  ) i
  WHERE a.source = 'SCMDB' AND a.channel = 'LIVE' AND a.status = 'ACTIVE';

  -- No active catalog, or rows missing after a direct change: rather no list
  -- than one that hides a second meaning of a name.
  IF v_complete IS NOT TRUE THEN PERFORM private.blueprint_fail('CATALOG_MISMATCH', 'RELOAD'); END IF;
  RETURN v_index;
END;
$$;

REVOKE ALL ON FUNCTION public.get_blueprint_index_v1(jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_blueprint_index_v1(jsonb, jsonb) TO authenticated;

-- The API finds the new function right after the commit.
NOTIFY pgrst, 'reload schema';

COMMIT;
