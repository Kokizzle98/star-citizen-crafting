# Ops migrations

- `001_keepalive.sql`: read-only `public.keepalive()` that returns the constant `ok`. Called every
  3 days by `.github/workflows/vector-supabase-keepalive.yml` so the Supabase free plan does not
  pause an idle project.

Applied to `DEVELOP` under `DB-ENV-12`; Production needs a named owner GO and the `DB-ENV-08`
postchecks. Tested in `tests/keepalive-migration.test.mjs`.
