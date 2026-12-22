# Phase 1 for DEVELOP in one transaction

The seven migrations of [PHASE1_ORDER.md](../../migrations/PHASE1_ORDER.md) as one file: either all of them take
effect or none. It is not a migration of its own, nothing runs it automatically, and having it approves nothing. A run
needs the owner's approval for DEVELOP (`docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md`). Production is out of scope.

| File | Purpose |
| --- | --- |
| `phase1-develop.sql` | the package: checks, seven files, checks, one `COMMIT` |
| `phase1-develop-status.sql` | reads only; writes the binding and tells the previous from the new state |
| `manifest.json` | base commit, inputs in order, tool, command, SHA-256 of every part and result |
| `expected-structure.json` | every object the seven files add or change, for review |
| `build.mjs`, `templates/` | the generator and its parts |

## Build

    node database/packages/phase1-develop/build.mjs          # writes the three generated files
    node database/packages/phase1-develop/build.mjs --check  # compares the committed files with a new build

It reads the seven files from Git (base commit in `manifest.json`), never from the working tree, and works offline. It
stops when a checksum, the order, a line end or the one outer `BEGIN;`/`COMMIT;` of a file is not as reviewed. Only
these seven pairs are replaced. Function bodies, locks, time limits, rights and `NOTIFY` stay as they are.
`expected-structure.json` comes from the original files alone, see `tests/integration/develop-package/README.md`.

## Before the run

1. The owner has approved this run, this commit and the target. Backup and way to restore are ready.
2. Compare the SHA-256 of both SQL files with `manifest.json` (`Get-FileHash`, `sha256sum`).
3. **Write pause.** Nobody and no job writes to DEVELOP: web version, desktop, SCMDB sync, operators, Auth sign-up. It
   lasts until the end of "After COMMIT". The package also blocks writes while it runs, but a change between
   binding and start, or after the COMMIT, is only visible through the pause.
4. **Connection.** psql 17, one direct PostgreSQL connection or the *session* pooler (port 5432), with TLS. Never the
   transaction pooler (port 6543), the SQL editor or an API. Compare the project reference in host or user name with
   the private record of DEVELOP. SQL cannot see that reference, so this comparison is the operator's.
5. **Binding.** Write the current state into a private file outside the repository:

       psql -X -q -A -t -v ON_ERROR_STOP=1 -f phase1-develop-status.sql > binding.sql

   It has to say `-- state: UNBOUND OLD`. Compare the counted rows and the checksums with the private record of the
   last probe and clear up every difference first. Then add by hand:

       SET vector.package_target = 'DEVELOP';
       SET vector.package_write_pause = 'CONFIRMED';
       SET vector.package_ownership_rows = '<expected number, from the private record>';
       SET vector.package_lots = '<expected number, from the private record>';
       SET vector.package_sequence_rights = 'NONE';

   `NONE` is the confirmed profile of DEVELOP, see "Known limits". The file holds no credentials, but it identifies the target. It never belongs in Git. The system identifier alone
   need not be unique among hosted projects; the checksum of the rows, with account ids, is the stronger mark.
   In PowerShell older than 7.4, use `-o binding.sql` instead of `>`, which would write UTF-16.

Host, user and password come from `PGHOST`, `PGUSER`, `PGPASSWORD` or a password file, never from the command line.

## Run

Once, both files in one call and in this order, so that they share one session:

    psql -X -q -v ON_ERROR_STOP=1 -f binding.sql -f phase1-develop.sql

Exit status 0 means committed. The decision never rests on printed text: a deviation raises an SQL error, and then
PostgreSQL cannot commit, whatever the client does next.

| Message | Meaning |
| --- | --- |
| `VECTOR_PACKAGE_REFUSED: …` | stopped before the first step: binding, target, role, rights, or starting state (`ALREADY_APPLIED`, `PARTIAL_STATE`, `STRUCTURE_CHANGED`, `ROWS_CHANGED`, `UNEXPECTED_COUNTS`) |
| `VECTOR_PACKAGE_FAILED: …` | a final check did not hold; everything was taken back |
| `lock timeout`, `statement timeout`, `transaction timeout` | somebody else holds a table, or it took too long; everything was taken back |
| any other SQL error | a step stopped; everything was taken back |

Limits: 3 seconds for a lock, 60 seconds for a statement, 60 seconds without a word from the client, 5 minutes in
all. The order of the checks before the `COMMIT` can be read in `templates/after.sql`.

## Starting again

- **After an error:** read the state with the same binding. `OLD` means nothing changed. Find the cause, then write a
  new binding and start again. Never repeat automatically and never leave out a step.
- **Connection lost, or no exit status 0 without an SQL error:** the result is *unknown*. Only read:

      psql -X -q -A -t -v ON_ERROR_STOP=1 -f binding.sql -f phase1-develop-status.sql

  | Answer | What to do |
  | --- | --- |
  | error `VECTOR_PACKAGE_STATUS: RUNNING` or a lock timeout | the server is still at it: wait, read again |
  | `-- state: OLD` | nothing was committed; continue as after an error |
  | `-- state: NEW` | committed; go on with "After COMMIT", do not start again |
  | `-- state: UNCLEAR` | keep the write pause, change nothing, ask the project lead |

  The state is judged by all definitions, rights and previous rows together, not by one table.
- **After a confirmed COMMIT** there is no way back to the previous state as a whole. On a fault keep the write pause and
  prepare a compatible web version or a reviewed forward correction. The four rollback scripts in
  `database/migrations/` stay separate, with their own conditions and their own approval. Replacing the project and its
  cost are decisions of the owner.

## After COMMIT

The write pause stays until all of this is done:

1. State with the same binding: `-- state: NEW`.
2. API: the schema was read again. With a synthetic test account `get_blueprint_state_v1`, `get_my_inventory_v1` and the crew
   functions answer; `mark_blueprint_owned` answers `CLIENT_UPGRADE_REQUIRED`; a direct read of `inventory` and
   `user_blueprint_ownership` is refused, signed in and not signed in.
3. Switch the web to the version of the same commit and check sign-in, own inventory, a private lot, crew view.
4. Compare the Supabase security advisor with its result before the run.
5. Still closed: no desktop client registered, no release window, RSI check off. Opening any of them is a separate decision.

The package itself cannot check 2 to 4, because they lie outside the database transaction.

## Known limits

- Compared are the schemas `public` and `private` and the ids in `auth.users`. Not compared: comments, the current
  value of sequences, publications, other schemas. The seven files change none of these in previous objects.
- `identity/001` states no rights for `player_verification_events_id_seq`. That sequence therefore follows the default
  privileges of the target. `anon`, `authenticated` and `service_role` get either none of these rights or all three in
  the known form, and the binding names which: `NONE` or `ALL`. For DEVELOP it is `NONE`. One or two of the three, another form,
  or the outcome that was not confirmed stops the run before the `COMMIT` and makes the status `UNCLEAR`. The package
  itself grants and revokes nothing here.
- The expected structure names the role `postgres` as owner. With another role the package stops.
