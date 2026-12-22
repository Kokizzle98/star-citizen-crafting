-- Number of rows and one checksum for every previous table in public and private,
-- over its previous columns only, and for the ids of the sign-in accounts.
SELECT q.name, (pg_catalog.xpath('/row/n/text()', q.answer))[1]::text::bigint AS n,
  (pg_catalog.xpath('/row/h/text()', q.answer))[1]::text AS fingerprint
FROM (
  SELECT t.name, pg_catalog.query_to_xml(format(
    'SELECT count(*) AS n, md5(coalesce(string_agg(r.h, '''' ORDER BY r.h COLLATE "C"), '''')) AS h '
    'FROM (SELECT md5((to_jsonb(x) - %L::text[])::text) AS h FROM %s x) r',
    ARRAY(SELECT c.v FROM (VALUES
      /*@new-columns@*/
    ) c(t, v) WHERE c.t = t.name), t.source), false, true, '') AS answer
  FROM (
    SELECT format('%I.%I', n.nspname, c.relname) AS name, format('ONLY %I.%I', n.nspname, c.relname) AS source
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'private') AND c.relkind IN ('r', 'p')
      AND format('%I.%I', n.nspname, c.relname) NOT IN (
        /*@new-tables@*/
      )
    UNION ALL SELECT 'auth.users', '(SELECT id FROM auth.users)'
  ) t
) q
