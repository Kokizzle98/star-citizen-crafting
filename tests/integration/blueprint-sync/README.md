# Local integration test: sign-in, players, blueprint sync, RSI check

Starts a temporary PostgreSQL, the real Supabase Auth server and PostgREST, applies the migrations and calls
them over HTTP with real sessions, including the OAuth 2.1 sign-in of a desktop client with PKCE. It uses only
synthetic data, listens on 127.0.0.1 and deletes everything afterwards. It is not part of `npm test`.

```
VECTOR_PG_BIN=/usr/lib/postgresql/16/bin \
VECTOR_POSTGREST_BIN=/path/to/postgrest \
VECTOR_AUTH_DIR=/path/to/auth \
node --test tests/integration/blueprint-sync/run.mjs
```

- `VECTOR_PG_BIN`: directory with `initdb`, `pg_ctl` and `psql` (15 or newer).
- `VECTOR_PG_IMAGE`, instead of `VECTOR_PG_BIN`: the Docker image `supabase/postgres:17.11.0.003` (Linux, host network).
  PostgREST then signs in as `authenticator` with `safeupdate` loaded, as in a hosted project: every `UPDATE` and `DELETE`
  without `WHERE` ends with SQLSTATE 21000. A plain PostgreSQL does not show that. Prefer the image for everything that
  writes over the API. `tests/integration/safeupdate/run.mjs` needs it.
- `VECTOR_POSTGREST_BIN`: program file from the PostgREST releases (used: 13.0.7).
- `VECTOR_AUTH_DIR`: directory with the program `auth` and its `migrations`, from the releases of
  `supabase/auth` (used: 2.200.0).

The last test makes the switch from the previous version live behind PostgREST, with writes running during it.

`desktop.mjs` holds the desktop sign-in, `live-catalog.mjs` loads the LIVE catalog of the repository mirror. To run
the web app against the stack, see `../local`. `stack.mjs` can also be imported;
`previous: true` starts it before migration 002, `publication: true` adds 006 and 008,
`index: true` 009 and `content: true` 010 as well.

What it does not show: the behaviour of a hosted project, its settings and its Auth version. The public RSI
profile is always simulated.
