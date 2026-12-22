# Test of the DEVELOP package on PostgreSQL 17

Runs `database/packages/phase1-develop` against a throw-away container without network, with synthetic accounts, crews,
blueprints and lots. It cannot reach a hosted project. Needs Docker and `npm ci`, also on Windows.

    node --test --test-reporter=spec tests/integration/develop-package/run.mjs

`VECTOR_PG17_IMAGE` names another image with the roles of a Supabase project (default `supabase/postgres:17.11.0.003`).
It takes about two minutes.

- The result equals, in a `pg_dump` with all rows, what the seven original files leave one after another; with wide and
  without default privileges, and with other policies and columns on `inventory`.
- Rights on the sequence of `identity/001`: none or all three, as the binding confirms; each of the six other combinations
  is refused before the `COMMIT` and makes a later status `UNCLEAR`.
- An error after each of the seven steps, a violated final condition, a wrong target, role, build or number, a partial or
  finished state, locks of others, a stalled client: a new session finds everything as before.
- A client cut off before the `COMMIT` and in the middle of it: the status file tells the previous from the new state.

Faults are put into a copy of the SQL text inside the test. The tables that no repository migration creates are fixtures, so
this does not replace the probe with a private copy of DEVELOP.

`capture-expected.mjs --write` writes `expected-structure.json` again from the original files. Needed only when an input or
`templates/structure.sql` changes; review the difference and build the package again.
