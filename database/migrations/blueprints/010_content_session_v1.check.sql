-- Reads only: does the database stand before or after 010? For the time before and
-- after it and for its way back. Answer in `state`:
--   BEFORE_010   010 can be applied
--   AFTER_010    010 is applied
--   UNCLEAR      stop; the other columns say why
-- `changed_chain` names functions of 002 that are missing or not as reviewed: the
-- answer of 010 is worth exactly as much as they are. It reads no session or account.

BEGIN TRANSACTION READ ONLY;
SET LOCAL search_path = '';

SELECT
  CASE WHEN n.changed IS NOT NULL OR n.named > 1 THEN 'UNCLEAR'
    WHEN n.named = 0 THEN 'BEFORE_010'
    WHEN f.same_source AND f.definer AND f.volatility = 's' AND f.config = ARRAY['search_path=""']
      AND f.callers = ARRAY['authenticated'] THEN 'AFTER_010'
    ELSE 'UNCLEAR' END AS state,
  n.changed AS changed_chain, n.named AS functions_with_this_name, f.same_source, f.definer, f.volatility, f.config, f.callers
FROM (
  SELECT (SELECT string_agg(s.signature, ', ') FROM (VALUES
      ('private.blueprint_desktop_actor()', '320ce9a146692064c69b864b3469a3b3'),
      ('private.blueprint_actor(boolean)', '65956f36dbf5cbbd2426412d01248dbb'),
      ('private.blueprint_session_valid(uuid, uuid, boolean)', '160ae089391611950042cbc3d520cac5'),
      ('private.blueprint_fail(text, text, jsonb)', 'c363ef385625ad3d56d2214fb777ceff')
    ) AS s(signature, source)
    LEFT JOIN pg_catalog.pg_proc p ON p.oid = pg_catalog.to_regprocedure(s.signature)
    WHERE p.oid IS NULL OR pg_catalog.md5(pg_catalog.replace(p.prosrc, E'\r', '')) <> s.source) AS changed,
    (SELECT count(*) FROM pg_catalog.pg_proc p
      WHERE p.pronamespace = 'public'::pg_catalog.regnamespace AND p.proname = 'check_content_session_v1') AS named
) n
LEFT JOIN LATERAL (
  SELECT pg_catalog.md5(pg_catalog.replace(p.prosrc, E'\r', '')) = '6363f35ca06fdfb2a2606a3207c0fc07' AS same_source,
    p.prosecdef AS definer, p.provolatile AS volatility, p.proconfig AS config,
    (SELECT pg_catalog.array_agg(coalesce(r.rolname::text, 'PUBLIC') ORDER BY 1)
      FROM pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
      LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
      WHERE a.grantee <> p.proowner) AS callers
  FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure('public.check_content_session_v1()')
) f ON true;

ROLLBACK;
