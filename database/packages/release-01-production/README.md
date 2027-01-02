# Release 01 for Production in one transaction

The thirteen migrations that Production does not have yet, as one file: either all take effect or none. It approves nothing
and nothing runs it. A run needs the owner's named GO for Production (`docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md`).
Generator, checks and templates are those of [`../phase1-develop`](../phase1-develop/README.md); its sections "Before the run",
"Run" and "Starting again" apply with the names of this folder and the target `PRODUCTION`. This page holds what differs.

| File | Purpose |
| --- | --- |
| `release-01-production.sql` | the package: checks, thirteen files, checks, one `COMMIT` |
| `release-01-production-status.sql` | reads only; writes the binding and tells the previous from the new state |
| `way-back.sql` | first half of the complete way back; the second half is the backup |
| `history-keep.sql`, `published-before.sql`, `published-after.sql`, `history-return.sql` | the complete way back after the first catalog reference or publication, see below |
| `manifest.json`, `expected-structure.json`, `build.mjs` | inputs with SHA-256, every object that is added or changed, the list |

    node database/packages/release-01-production/build.mjs --check

## Migrations

Order as in [`PHASE1_ORDER.md`](../../migrations/PHASE1_ORDER.md). All thirteen are in use on `DEVELOP`.

| Step | File | Why Production needs it |
| --- | --- | --- |
| 1 to 7 | `blueprints/002`, `003`, `004`, `identity/001`, `crews/001`, `002`, `inventory/005` | the new web reads and writes only through their functions |
| 8 | `blueprints/005` | without it nobody can create a player on the hosted table |
| 9 | `blueprints/006` | automatic LIVE data and the Fabricator documents |
| 10 | `blueprints/007` | HOTFIX finds, the catalog revision that 008 and 009 use |
| 11 | `blueprints/008` | the hosted API loads `safeupdate`; without it the publication and a catalog import fail with `21000` |
| 12 | `blueprints/009` | the desktop reads the active catalog |
| 13 | `blueprints/010` | read-only session answer for the content worker; harmless without it, included so that both databases stay equal |

Not part of it: content tickets (011) and the optional game context. Neither is merged, and nothing in this release calls them.

## What happens to the data

- **Blueprint ownership (BS-CUT-01).** The rows of `user_blueprint_ownership` stay, but no function and no role of the application reads
  them any more. Every player starts empty. Nothing is copied, because the old rows name no player.
- **Inventory.** Every lot stays with amount, quality and place, becomes private and has no player yet. Crews see it again only after its
  owner has assigned it to a player and shared it. **Tell the users before the release.**
- **Crews.** Crews, roles and the active crew stay. Each user chooses once which own player takes part.
- **Closed after the run:** no desktop client is registered, no acquisition window exists, the RSI check is off. The windows of `DEVELOP` do not
  come along.

## Binding for Production

Add by hand to the output of the status file, after comparing it with the private record:

    SET vector.package_target = 'PRODUCTION';
    SET vector.package_write_pause = 'CONFIRMED';
    SET vector.package_ownership_rows = '<counted in the status, compared with the private record>';
    SET vector.package_lots = '<the same>';
    SET vector.package_sequence_rights = 'NONE';

The expected structure is that of a database whose default rights give the application roles nothing on new sequences. If the
profile differs, the package stops before its `COMMIT`.

## Order of the release

Each step starts only after the one before it was checked.

| # | Step | Stop and way back |
| --- | --- | --- |
| 1 | Review and merge of the web candidate to `develop`; deployment there checked, release pull request `develop` to `main` prepared but not merged | leave it |
| 2 | Copy of Production made, restored in a separate local PostgreSQL 17, status, package and way back tried on that copy | leave it |
| 3 | Announce and begin the **write pause**: web, desktop, sign-up, jobs. Fresh backup, status, binding | end the pause |
| 4 | Run the package | an error or a lost connection: "Starting again"; nothing is applied or all of it |
| 5 | Status `NEW`; merge to `main`; the Production deployment of exactly this commit is ready | before the first booking: complete way back below, and the previous web deployment |
| 6 | Check with synthetic accounts: sign-in, empty account, own player, private lot, crew, blueprint, Fabricator, sign-out; `mark_blueprint_owned` answers `CLIENT_UPGRADE_REQUIRED`; the security advisor shows nothing new | as 5 |
| 7 | **End of the write pause.** From the first new booking on only forward | fix with a further reviewed migration or web version |
| 8 | Publication for Production: `docs/workflows/SCMDB_LIVE_PUBLICATION.md`, steps 3 to 9. Read the Fabricator before and after it | variable back to `develop`; the active data stays. If the complete way back shall still be possible after it, do it before 7 |
| 9 | Enable the OAuth server, register the public desktop client with its four loopback addresses, enter it in `private.blueprint_desktop_client` | remove the row: no desktop session works, the web goes on |
| 10 | Final desktop package with the public values of Production, tested, released | the previous desktop version |
| 11 | Open the first acquisition window on purpose, after 8, for exactly the active dataset. A new dataset ends a window | `SELECT private.blueprint_window_close();` stops every takeover at once |

Between 4 and the new deployment the previous web answers without a server error but cannot load inventory or ownership. The new web on the previous schema
does the same. Neither writes anything wrong (`tests/integration/release-switch`), so a short overlap inside the write pause is harmless,
and neither order is meant for normal operation. The new web comes **before** the first publication: the previous Fabricator compares the
database with the mirror in its code and would be unavailable.

## Backup and complete way back

A backup of the application schemas, taken in the write pause and kept private and encrypted outside the repository. Accounts are not changed by
the package; a separate full backup with them is still needed against the loss of the whole project. `rls_auto_enable` stands for each function
behind an event trigger; those stay in place.

    pg_dump -Fc -n public -n private -f before.dump
    pg_restore -l before.dump | grep -vE ' SCHEMA |DEFAULT ACL .* supabase_admin|(FUNCTION|ACL) public (FUNCTION )?rls_auto_enable' > before.list
    pg_restore -L before.list -f before.sql before.dump

Possible only while the write pause lasts, the status with the same binding says `NEW` with unchanged rows, and nothing was booked.
Binding, `way-back.sql` and backup run in one session and one transaction:

    psql -X -v ON_ERROR_STOP=1 -f binding.sql -c "SET vector.package_way_back = 'BACKUP_FOLLOWS'" \
      -c BEGIN -f way-back.sql -f before.sql -c COMMIT

Then the status has to say `OLD`, and the previous web deployment becomes active again. `way-back.sql` refuses as soon as a new booking, a
publication or a lot of a player exists. The rollback scripts of the single files run in reverse order (13 to 7, then 6 and 3) and keep the data, but
they do not bring the previous ownership functions back.

### After the first catalog reference or publication

`way-back.sql` alone ends here, and that is right: a real publication also changes what the backup holds. It writes the four catalog
tables (`scmdb_blueprint_datasets`, `_catalog`, `_reward_sources`, `blueprints`), and `restore_scmdb_live_v1` brings back the content but not
the same rows. The status file then can never say `NEW`, and nothing may pretend that it does. What still works, **only in the same
unbroken write pause as the backup**, is to put the backup in place of everything and to prove that nobody but the publication wrote:

1. Set the repository variable `SCMDB_CATALOG_REFERENCES` back and let no publication run. If 013 is applied: its rollback file, then its
   check file has to say `BEFORE_013` or `BACK_WITH_REFERENCES`.
2. `history-keep.sql` in a transaction of its own. It moves the two tables of 013 with all rows and numbers into the closed schema
   `vector_catalog_history` and copies the rows of the publications there. It deletes nothing.
3. The status file with the binding of this write pause:

   | Answer | Next |
   | --- | --- |
   | `state: NEW` | only references were stored: the way back above, unchanged |
   | `state: UNCLEAR` with exactly `different from the review: 0, previous objects left: 0` and `target t, structure f, unchanged part t, rows f` | a publication: step 4 |
   | anything else | stop. `history-return.sql` puts the tables of 013 back |

4. One session and one transaction; the private guard of the runner stands after `BEGIN` and before `COMMIT` as in every other run:

       psql -X -v ON_ERROR_STOP=1 -f binding.sql -c "SET vector.package_way_back = 'BACKUP_FOLLOWS'" -c BEGIN \
         -f published-before.sql -f way-back.sql -f before.sql -f published-after.sql -c COMMIT

   Every previous table except the four of the catalog is compared with the backup before `COMMIT`. One different row, a row in a table that only
   users write, or an unexpected table with rows takes everything back.
5. The status has to say `OLD`; then the previous web deployment.

All of these files demand the binding of `way-back.sql` and `vector.package_pause_until`, a time in the future with time zone. They refuse at its end;
a longer pause needs a new approval. **After the end of the write pause there is no automatic way back to the backup**: users may have written.
Then only 013's own way back, `restore_scmdb_live_v1`, or forward.

Forward again after that: backup, status, package, status `NEW`, `history-return.sql`, 013. The stored references and their numbers are back and the next number
is higher than each of them. They stay history: none is answered for a catalog it was not written for. The publisher token has to be entered
again. The copied rows of the publications stay in `vector_catalog_history.kept_rows`, because the numbers of 006 start again.

## Tried

`tests/integration/production-package` (PostgreSQL 17, synthetic data, function bodies with CR LF and default rights as on a hosted project), `catalog-history.mjs` beside it (way back after references and real publications, with safeupdate),
`tests/integration/release-switch/run.mjs` (both web versions on both schemas) and `monde-01.mjs` (common acceptance, desktop simulated).
Not shown by them: the hosted project itself, its real rows, its Auth settings, its gateway.
