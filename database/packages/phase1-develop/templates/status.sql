BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- While the package still runs, or its COMMIT is still being written, its tables
-- are locked and nothing can be decided. An error here means: wait, read again.
DO $package$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_locks l WHERE l.locktype = 'advisory' AND l.objsubid = 2 AND l.granted
    AND (l.classid, l.objid) = (/*@lock@*/)
    AND l.database = (SELECT d.oid FROM pg_database d WHERE d.datname = current_database())) THEN
    RAISE EXCEPTION 'VECTOR_PACKAGE_STATUS: RUNNING, nothing is decided yet';
  END IF;
END;
$package$;

/*@settings-on@*/

WITH expected AS (
  SELECT * FROM (VALUES
/*@expected@*/
  ) e(name, fingerprint, is_new, is_optional)
), structure AS (
  SELECT q.name, md5(q.value) AS fingerprint FROM (
/*@structure@*/
  ) q
), stored AS (
/*@rows@*/
), seen AS (
  SELECT
    (SELECT count(*) FROM expected e WHERE e.is_new) AS new_total,
    (SELECT count(*) FROM expected e JOIN structure s USING (name) WHERE e.is_new) AS new_found,
    (SELECT count(*) FROM expected e LEFT JOIN structure s USING (name)
      WHERE s.fingerprint IS DISTINCT FROM e.fingerprint AND NOT (e.is_optional AND s.name IS NULL)) AS different,
    (SELECT count(*) FROM structure s WHERE s.name ~ /*@removed@*/) AS not_removed,
    /*@group-found@*/ AS group_found,
    /*@group-total@*/ AS group_total,
    /*@group-as-bound@*/ AS group_as_bound,
    (SELECT /*@full-hash@*/ FROM structure s) AS full_hash,
    (SELECT /*@rest-hash@*/ FROM structure s) AS rest_hash,
    (SELECT /*@rows-hash@*/ FROM stored r) AS rows_hash,
    (SELECT r.n FROM stored r WHERE r.name = 'public.user_blueprint_ownership') AS ownership_rows,
    (SELECT r.n FROM stored r WHERE r.name = 'public.inventory') AS lots,
    (SELECT s.system_identifier::text FROM pg_catalog.pg_control_system() s) AS system
), judged AS (
  SELECT seen.*, new_found = 0 AS is_old, different = 0 AND not_removed = 0 AND group_found IN (0, group_total) AS is_new,
    coalesce(current_setting('vector.package_structure', true), '') <> '' AS bound,
    coalesce(current_setting('vector.package_build', true) = '/*@build@*/'
      AND current_setting('vector.package_database', true) = current_database()
      AND current_setting('vector.package_system', true) = system, false) AS same_target,
    coalesce(current_setting('vector.package_structure', true) = full_hash, false) AS same_structure,
    coalesce(current_setting('vector.package_rest', true) = rest_hash, false) AS same_rest,
    coalesce(current_setting('vector.package_rows', true) = rows_hash, false) AS same_rows
  FROM seen
)
SELECT line FROM judged, LATERAL (VALUES
  (1, '-- state: ' || CASE
    WHEN NOT bound THEN 'UNBOUND ' || CASE WHEN is_old THEN 'OLD' WHEN is_new THEN 'NEW' ELSE 'UNCLEAR' END
    WHEN same_target AND same_rows AND is_old AND same_structure THEN 'OLD'
    WHEN same_target AND same_rows AND is_new AND same_rest AND group_as_bound THEN 'NEW'
    ELSE 'UNCLEAR' END),
  (2, format('-- new objects found: %s of %s, different from the review: %s, previous objects left: %s, sequence rights: %s of %s',
    new_found, new_total, different, not_removed, group_found, group_total)),
  (3, format('-- same as the binding: target %s, structure %s, unchanged part %s, rows %s',
    same_target, same_structure, same_rest, same_rows)),
  (4, format('-- counted: previous ownership rows %s, lots %s', ownership_rows, lots)),
  (5, format('SET vector.package_build = %L;', '/*@build@*/')),
  (6, format('SET vector.package_role = %L;', current_user)),
  (7, format('SET vector.package_database = %L;', current_database())),
  (8, format('SET vector.package_system = %L;', system)),
  (9, format('SET vector.package_structure = %L;', full_hash)),
  (10, format('SET vector.package_rest = %L;', rest_hash)),
  (11, format('SET vector.package_rows = %L;', rows_hash))
) l(position, line)
WHERE position <= 4 OR (NOT bound AND is_old)
ORDER BY position;

ROLLBACK;
