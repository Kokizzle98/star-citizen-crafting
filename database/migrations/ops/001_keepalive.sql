-- Keepalive ping against the Supabase free-plan inactivity pause (7 days).
--
-- Purpose
--   A scheduled GitHub Actions workflow (.github/workflows/vector-supabase-keepalive.yml)
--   calls public.keepalive() through the REST API every 3 days so that the
--   project registers database activity.
--
-- Security model
--   - Read only: the function runs `select 1`-style logic and returns a constant.
--     It touches no table and returns no personal data, no timestamps of users
--     and no project information.
--   - SECURITY INVOKER, empty search_path, STABLE.
--   - EXECUTE is granted to anon and authenticated only (the publishable key is
--     public by design); PUBLIC is revoked.
--
-- Not part of this migration
--   - No table, policy or existing grant is changed.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '30s';

create or replace function public.keepalive()
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select 'ok'::text;
$$;

revoke all on function public.keepalive() from public;
grant execute on function public.keepalive() to anon, authenticated;

commit;
