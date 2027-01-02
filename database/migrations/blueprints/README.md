# Blueprint migrations

Status of `001_blueprint_ownership_foundation.sql`: **applied to VECTOR Supabase Production** on
2026-11-11 under an explicit, named owner GO (`DB-ENV-04`, `DB-ENV-07` in
`docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md`); the read-only `DB-ENV-08` postchecks recorded on the
migration pull request (#39) were PASS. The data import is separate: the first LIVE sync of dataset
`4.10.2-live.12913470` ran once on 2026-11-11 under its own owner GO (`DB-ENV-04`; evidence on PR #40).

This file records the Blueprint Ownership / Tracking PR 2 contracts next to the migration. The owner
decisions behind them are in `docs/handover/VECTOR_RESTART_HANDOVER.md`, section 5. The technical
evidence is the migration itself and the contract tests listed at the end.

## 001 — catalog, personal ownership, derived crew view

The migration creates objects only. It imports no data, changes no existing table, policy or function,
and fails instead of adapting when a blueprint table already exists, any `public` function with one of
the four function names below exists (any argument list, so overloads included), or the verified crew
and profile columns are missing. Existing objects are never dropped or replaced.

### Catalog (global SCMDB data, signed-in users only)

| Table | Purpose | Identity |
| --- | --- | --- |
| `scmdb_blueprint_datasets` | one imported dataset per channel and version; source files, counts, `duplicate_source_rows`, lifecycle `STAGING` / `ACTIVE` / `FAILED` / `SUPERSEDED` | `UNIQUE (source, channel, version)`; at most one `ACTIVE` per channel |
| `blueprints` | stable VECTOR identity across dataset revisions | VECTOR UUID; `UNIQUE (source, source_guid)`, `source = 'SCMDB'` |
| `scmdb_blueprint_catalog` | dataset-specific content: tag, names, gear, type, manufacturer, recipe, `scmdb_is_default`, `cig_data_error`, `review_state`, `issues` | `PRIMARY KEY (dataset_id, blueprint_id)` |
| `scmdb_blueprint_reward_sources` | one reward source occurrence inside one dataset | see below |

`scmdb_is_default` is a raw SCMDB value only. It never creates ownership and says nothing about a user.

Reward source-occurrence identity (owner-approved):

```
UNIQUE (dataset_id, source_contract_id, source_reward_index, source_pool_guid, source_pool_entry_index)
```

- `source_reward_index`: 0-based position in `contracts[].blueprintRewards`;
  `source_pool_entry_index`: 0-based position in `blueprintPools[pool].blueprints`. Both are emitted by
  `lib/blueprints/blueprint-reward-extractor.ts`.
- `blueprint_id` is stored but not part of the key, so a wrong mapping conflicts instead of adding a row.
  A composite foreign key to the catalog of the same dataset makes an unresolved reference impossible.
- Duplicate business references stay separate rows. `duplicate_source_rows` (4 per channel in the
  mirrored data) is declared by the caller, recomputed by the sync and rejected on mismatch.
- No reward row identity is claimed across dataset revisions.

### Personal ownership

`user_blueprint_ownership`: `PRIMARY KEY (user_id, blueprint_id)`, `user_id` references `auth.users`,
`blueprint_id` references the stable `blueprints` identity (never a dataset row). A row means VECTOR
knows the blueprint as owned by this user; no row means *not known*, never *not owned*. No game account,
RSI account, crew or dataset is required. Provenance `MANUAL` is writable; `GAME_LOG` and `COMPANION`
are allowed values only and are not written by any function in this migration. No history: removing
ownership deletes the row.

### Functions

| Function | Caller | Behaviour |
| --- | --- | --- |
| `sync_scmdb_blueprint_catalog(...)` | `service_role` only (`SECURITY INVOKER`) | intended catalog write path; LIVE only; validates everything before writing; idempotent for an identical dataset; one transaction; fails closed on count, classification, duplicate-row, occurrence or unresolved-reference mismatches |
| `mark_blueprint_owned(blueprint_id)` | `authenticated` | acts for `auth.uid()` only, writes `MANUAL`, idempotent |
| `unmark_blueprint_owned(blueprint_id)` | `authenticated` | removes only the caller's own row |
| `get_active_crew_blueprint_status()` | `authenticated` | derived view of the active crew; same error contract as `get_active_group_inventory()`: `AUTH_REQUIRED`, `ACTIVE_GROUP_REQUIRED`, `ACTIVE_GROUP_NOT_ALLOWED`; no self-only fallback; status `SELF` before `CREW`; lists other members' `profiles.nickname` only; blueprints without known ownership are not returned |

The crew never owns blueprints. Own ownership is read directly from `user_blueprint_ownership`
(own rows only), so a later UI can show *Du* and *Nicht bekannt* without a valid crew.

### Access model

- Catalog tables: `SELECT` for `authenticated`; no access for `anon`; no write privilege for `anon` or
  `authenticated`.
- `service_role` is the privileged trusted-server path and technically holds direct write privileges on
  the catalog tables. Its intended application path is `sync_scmdb_blueprint_catalog()`, which enforces
  the LIVE-only, classification and count checks. These checks are not a database boundary against a
  deliberate direct `service_role` write. `service_role` credentials stay server-side only.
- Ownership table: own rows readable by `authenticated`; no direct insert, update or delete for
  application users; other members' ownership only through the crew function.
- Grants and revokes are explicit for every application role, independent of default privileges.
- Functions that need definer rights run with `search_path = ''` and fully qualified names; `EXECUTE`
  is revoked from `PUBLIC` and `anon`.

### Tests

PGlite contract tests (the crew and profile tables are reproduced as a fixture from the recorded
read-only Production prechecks, not as a baseline of the Production schema):

- `tests/blueprint-database-schema.test.mjs` — schema, catalog access, function security, migration hygiene
- `tests/blueprint-ownership-security.test.mjs` — personal ownership and crew view
- `tests/blueprint-catalog-sync.test.mjs` — sync and reward source occurrence with the real LIVE dataset
- `tests/blueprint-reward-source-occurrence.test.mjs` — extractor indices for LIVE and PTU
- shared fixture: `tests/blueprint-db-fixture.mjs`

## 002 — state per player, desktop sync, crew view

`002_player_blueprint_sync_v1.sql` is a repository migration, not applied to any hosted database. It
replaces the ownership source of 001 by a state per player and closes the previous one. Contract, examples and errors: `BLUEPRINT_SYNC_V1.md`. Tests:
`tests/blueprint-sync.test.mjs`, `tests/blueprint-sync-cutover.test.mjs` (PGlite) and `tests/integration/blueprint-sync/` (PostgreSQL, Supabase Auth
and PostgREST with real sign-ins).

Before applying it to a hosted database: compare the columns of the identity and crew tables with the
precondition block, and check that no account has the same active name twice.

### Switch

One rule: nobody may write successfully and then read a different state. So the previous way is closed in the same
transaction that opens the new one. Previous rows are kept but not taken over.

| Web | Database | What the user gets |
| --- | --- | --- |
| previous | without 002 | as before |
| new | without 002 | ownership "could not be loaded", nothing can be changed |
| previous, also a page that was already open | with 002 | ownership "could not be loaded", every change is refused |
| new | with 002 | the new state, empty at first |

Order: 1. apply 002, 2. apply everything else the new web needs (`../PHASE1_ORDER.md`), 3. deploy the new web at once. Between 1 and 3
the ownership part of the page is unavailable; the catalog stays readable. Deploying the web first is also safe, only the
same part is unavailable.

- **Previous write still running:** 002 waits at most 3 seconds for it, then gives up without any change. Run it again.
- **Failed run:** everything is one transaction; the previous state goes on unchanged.
- **Second run:** stops with `BLUEPRINT_SYNC_ALREADY_APPLIED` and changes nothing.

### Way back

`002_player_blueprint_sync_v1.rollback.sql` restores 001 exactly, with all previous rows. It works **only until the
first change** by any user (blueprint, player or crew membership) and only while nothing builds on 002. Otherwise it
refuses with `BLUEPRINT_SYNC_ROLLBACK_REFUSED` and changes nothing. Practical limit: it has to be used before
003 or `../identity/001` is applied and before the new web is open to users.

After the first change there is no way back in the database. The abort is then:

1. Deploy the previous web if the new one is faulty. It shows ownership as unavailable and can change nothing.
2. New entries stay in `player_blueprint_states` and are reachable again with a corrected new web.
3. Faults in the database are corrected by a further migration, never by deleting the new state.

Nothing merges new entries back into `user_blueprint_ownership`: that table knows neither players nor removals.

## 003 — switch for the automatic takeover

`003_blueprint_sync_switch_v1.sql` is a repository migration, not applied to any hosted database. It needs 002 and
adds one function, `set_blueprint_sync_v1`; nothing of 002 is changed. Contract: `BLUEPRINT_SYNC_V1.md`, section
"Switch". Tests: the same files as for 002.

## 004 — change counter and acquisition window

`004_blueprint_sync_window_v1.sql` is a repository migration, not applied to any hosted database. It needs 002 and 003.
It adds the counter, the releases with their operator functions and two triggers, and replaces
`get_blueprint_state_v1`, `prepare_blueprint_sync_v1` and `commit_blueprint_import_v1` with the same signatures.
A later change of these functions in 002 must be repeated here. It enters no release: after it the automatic takeover
stays closed until one is opened on purpose. Contract: `BLUEPRINT_SYNC_V1.md`, section "Counter and window". Tests:
the same files as for 002 and `tests/phase1-way-back.test.mjs`.

### Way back

**Until the first release was entered:** `004_blueprint_sync_window_v1.rollback.sql`. It puts the three functions back
exactly as they were before 004 (kept in `private.blueprint_before_004`) and removes counter, releases, triggers and the
two pin columns. Players, blueprints, the switch of each account and stored answers stay. Without 004 nothing would hold
the automatic takeover back, so prepare and commit stay closed for the application; applying 004 again opens them, still
without a release. The web needs no other version: it shows that nothing is released. The script refuses with
`BLUEPRINT_WINDOW_ROLLBACK_REFUSED`, and changes nothing, once a release was entered or when a later function uses 004.

**After that** there is no way back in the database, because the releases are the record of what was open and the counter
must never repeat a value. Instead:

1. `SELECT private.blueprint_window_close();` ends the takeover at once. Waiting finds are answered with `DISCARD`.
2. If the desktop must be kept out completely: remove its row from `private.blueprint_desktop_client`. Its sessions are
   refused at the next call.
3. Entries that were taken over stay. The user removes a wrong one by hand; `blueprint_events` shows origin and time.
4. Faults are corrected by a further migration.

## 005 — creating players on the hosted table

`005_create_player_generated_handle.sql` is a repository migration, not applied to any hosted database. It needs 002 and
can follow everything of phase 1. On DEVELOP `game_accounts.normalized_handle` is `GENERATED ALWAYS AS
(lower(btrim(handle))) STORED`. `create_player_v1` of 002 wrote a value into it, so every call failed with `428C9` and
left nothing behind. The function now writes `DEFAULT`; the stored value is the same. The table, all rows, rights, owner
and every other function stay.

- **Before:** run `005_create_player_generated_handle.check.sql` (reads only). It must answer `BEFORE_005`, and
  `other_generated` must be empty.
- **It stops**, without a change, when the function is not the one of 002, when the owner, `SECURITY DEFINER` or
  `search_path` differ, or when a column it writes to is not exactly as expected. That includes a plain text
  column: `DEFAULT` would leave it empty there. A second run stops with `CREATE_PLAYER_ALREADY_CORRECTED`.
- **After:** the check answers `AFTER_005`. Then create a player with an ordinary test account over the API.
- **Way back:** `005_create_player_generated_handle.rollback.sql`, at any time. It restores the text of 002; existing
  players stay, creating one fails again on DEVELOP.
- `phase1-develop-status.sql` answers `UNCLEAR` from then on, because this function differs from the package. That is expected.

Tests: `tests/player-creation.test.mjs`, `tests/integration/player-creation/run.mjs` (HTTP) and, on top of the package on
PostgreSQL 17, `tests/integration/develop-package/run.mjs`.

## 006 — automatic publication of the LIVE catalog

`006_live_catalog_publication_v1.sql` is a repository migration, not applied to any hosted database. It needs only 001 and
can follow everything of phase 1. It changes no data. Rules: `docs/frozen/SCMDB_LIVE_PUBLICATION_V1.md`, setup and operation:
`docs/workflows/SCMDB_LIVE_PUBLICATION.md`.

| Function | Caller | Behaviour |
| --- | --- | --- |
| `get_scmdb_live_publication_v1(p_with_content)` | workflow with the token | the active dataset and its last publication, on request the complete stored content |
| `publish_scmdb_live_v1(...)` | workflow with the token | checks one complete LIVE content, activates it through `sync_scmdb_blueprint_catalog` and compares the tables with it, all in one transaction; the same content is not written again; an older or, for the active version, unrelated source revision is refused also with the same content; takes the ancestry of the source revision and the operation ID of the run |
| `restore_scmdb_live_v1(p_publication_id, p_operation_id, p_reason)` | workflow with the token | takes back exactly the newest publication, only for the operation that wrote it and only while the tables still hold what it wrote |
| `private.scmdb_publisher_set(target, sha256)` | database owner | enters, replaces or withdraws (`NULL`) the token |

- The three functions are executable for `anon`, the role of the publishable key. Without the header
  `x-vector-publish-token` whose SHA-256 is stored they refuse before anything else.
- A direct import with `sync_scmdb_blueprint_catalog` stays possible for `service_role`. It makes no publication record; from
  then on the publication fields of the status are null and the way back refuses with `SCMDB_RESTORE_CHANGED`. The same holds
  after a direct edit of a row or a Fabricator document. The next publication keeps the edited content as its predecessor,
  without assigning it to an earlier publication. The status therefore reads the complete content on every call.
- `private.scmdb_source_head` holds the newest accepted source revision with its ancestors; it moves on unchanged content too
  and does not go back with a restore.
- `scmdb_fabricator_sources` holds the two documents the Fabricator reads, for the ACTIVE dataset only; readable when signed in.
- One line of `sync_scmdb_blueprint_catalog` changes: a correction of the ACTIVE dataset keeps its status. Before, it left
  `ACTIVE` for a moment, and that ended an open acquisition release although the version stayed the same.
- **It stops**, without a change, when the import is not the one of 001 or 006 is already there.
- **Way back:** `006_live_catalog_publication_v1.rollback.sql`, at any time. The active catalog stays.

## 007 — LIVE and HOTFIX finds in one state

`007_live_hotfix_sources_v1.sql` is a repository migration, not applied to any hosted database. It needs 004 and is
independent of 006; both orders work. It lets a commit name `GAME_LOG_HOTFIX` as well as `GAME_LOG_LIVE`, stores what was
named, and binds a pin to the content of the catalog. Contract: `BLUEPRINT_SYNC_V1.md`, section "LIVE and HOTFIX". It changes
no stored entry, opens no release and moves no counter.

- **Before:** run `007_live_hotfix_sources_v1.check.sql` (reads only). It must answer `BEFORE_007`.
- **It stops**, without a change, when one of the three replaced functions is not the one of 004, when the rule of the
  origin column differs, or when 007 is already there.
- **After:** the check answers `AFTER_007`. Pins from before are answered with `CATALOG_MISMATCH` / `RELOAD`.
- **Web:** the previous web version works with it, and the web of this commit works without it. The web text names HOTFIX, so
  deploy that web after 007.
- **Catalog rows written directly:** triggers on `scmdb_blueprint_catalog` and on the GUID of `blueprints` give the dataset
  a new revision in the same statement; no right changes. Whoever changes a dataset row and its catalog rows in one
  transaction writes the dataset row first, as the import does.
- **Way back:** `007_live_hotfix_sources_v1.rollback.sql`, at any time and before the way back of 004. HOTFIX finds are
  refused from then on. Finds prepared but not yet sent are refused with `DISCARD`; new ones from LIVE work at once. Entries from HOTFIX stay owned with their origin; none is renamed to LIVE. While one exists the
  column rule keeps allowing both values and the check answers `BACK_WITH_HOTFIX`. 007 can be applied again.
- To stop both sources at once without a way back: `SELECT private.blueprint_window_close();`.

Tests: `tests/live-hotfix.test.mjs` (PGlite) and `tests/integration/live-hotfix/run.mjs` (HTTP); programs as in
`tests/integration/blueprint-sync/README.md`. The desktop is simulated in both.

## 008 — publication with safeupdate

`008_safeupdate_publication_v1.sql` is a repository migration. It needs 004, 006 and 007 and comes after them. Without it the
automatic publication and every direct import that changes the active dataset fail in a hosted project with SQLSTATE 21000: the
API loads `safeupdate`, which refuses `UPDATE` and `DELETE` without `WHERE`, also inside functions. The protection stays;
six functions name their rows instead. No data, right, table of the application or trigger changes, and no answer.

| Function | Rows |
| --- | --- |
| `private.blueprint_count_dataset`, `blueprint_window_open`, `blueprint_window_close` | the one row of the counter |
| `private.scmdb_publisher_set` | the one row of the token |
| `private.scmdb_activate` | the documents of every LIVE dataset, also when the new content has none |
| `private.blueprint_catalog_changed` | after a changed GUID or `TRUNCATE`: the revision of every dataset that exists |

- **Before:** run `008_safeupdate_publication_v1.check.sql` (reads only). It must answer `BEFORE_008`.
- **It stops**, without a change, when one of the six functions is not the one of 004, 006 or 007, or when 008 is already there.
- **After:** the check answers `AFTER_008`; the check of 007 still answers `AFTER_007`.
- **Way back:** `008_safeupdate_publication_v1.rollback.sql`, at any time and before the ways back of 007, 006 and 004. All data
  stays. If 006 or 007 was taken back first, it only cleans up. Whoever applies one of them again afterwards takes 008 back and
  applies it again; until then the check answers `UNCLEAR`.
- New functions: no `UPDATE` or `DELETE` without `WHERE`. `tests/scmdb-safeupdate.test.mjs` finds one in any function.

Tests: `tests/scmdb-safeupdate.test.mjs` (PGlite, without the extension) and `tests/integration/safeupdate/run.mjs` (PostgreSQL 17
with the real one behind PostgREST).

## 009 — index of the active catalog for the desktop

`009_blueprint_index_v1.sql` is a repository migration, not applied to any hosted database. It needs 007. It adds one read
function, `get_blueprint_index_v1`, and changes no data, no other function and no existing right. Contract:
`BLUEPRINT_SYNC_V1.md`, section "Index".

- State, prepare and commit stay as they are: they never compare a version of the client, only the GUID with the active catalog.
- Why a function: the API cuts lists at its row limit without an error, several reads can mix two versions, and
  `catalog_revision` is not in a readable table.
- **Before:** run `009_blueprint_index_v1.check.sql` (reads only). It must answer `BEFORE_009`. **After:** `AFTER_009`.
- **It stops**, without a change, when a function of 007 or 002 it uses is missing or a function of this name exists.
- **Way back:** `009_blueprint_index_v1.rollback.sql`, at any time and before the way back of 007. The desktop then finds the
  function missing. If 007 went first, the function only answers with an error.

Tests: `tests/blueprint-index.test.mjs` (PGlite) and `tests/integration/blueprint-index/run.mjs` (HTTP). The desktop is
simulated in both.

## 010 — session check for the content worker

`010_content_session_v1.sql` is a repository migration, not applied to any hosted database. It needs 002. It adds one read
function, `check_content_session_v1`, and changes no data, no other function and no existing right. Contract with every
answer: `CONTENT_SESSION_V1.md`.

- **Before:** run `010_content_session_v1.check.sql` (reads only). It must answer `BEFORE_010`; it also compares the four
  functions of 002 behind the answer with the reviewed text. **After:** `AFTER_010`.
- **It stops**, without a change, when a function of 002 it uses is missing or a function of this name exists. Production
  has no 002, so it stops there.
- **Way back:** `010_content_session_v1.rollback.sql`, at any time and before that of 002. The worker then gets 404 and
  keeps the account way closed.

Tests: `tests/content-session.test.mjs` (PGlite) and `tests/integration/content-session/run.mjs` (HTTP). Worker and desktop
are simulated in both.

## 013 — reference of the active catalog for the desktop

`013_catalog_reference_v1.sql` is a repository migration, not applied to any hosted database. It needs 006, 007 and 008 and no
later one. Contract: `docs/proposed/CATALOG_REFERENCE_V3.md`. The numbers 011 and 012 are left out on purpose: 011 is reserved for the
content tickets, 012 was an earlier draft that is never applied.

It adds two private tables, seven functions (three of them public, for `anon`) and one trigger on `private.scmdb_publications`. No stored
row, right or function of an earlier migration changes. Alone it only answers that there is no reference; rows come from the first
run with the repository variable `SCMDB_CATALOG_REFERENCES`.

The same three files serve DEVELOP and PRODUCTION; each database needs its own approval, DEVELOP first. On PRODUCTION 013 comes after the
package of release 01 and after its status was `NEW`: with 013 on top that status file answers `UNCLEAR`, because it
knows only its own thirteen files. Its complete way back also needs 013 taken back first, and with stored references or a
publication the steps in `database/packages/release-01-production/README.md`, "After the first catalog reference or publication".

- **Target:** `SELECT target FROM private.scmdb_publisher;` names the database, if the token is entered. Compare it with the approval.
- **Before:** run `013_catalog_reference_v1.check.sql` (reads only). It must answer `BEFORE_013`, or `BACK_WITH_REFERENCES` after a
  way back.
- **It stops**, without a change, when one of the seven functions of 006 to 008 it builds on is missing or differs from the reviewed
  definition (parameters, result, owner, SECURITY mode, settings, volatility, text, callers; the checksums are those of the package of
  release 01), when a function with one of its names exists, when one of its tables has another structure, when anybody but the
  owner reaches its tables, or when a publication holds its table for more than 3 seconds.
- **`UNCLEAR` because of rights:** the last column, `open_to`, names the role and the way: a grant on a table or a column, a membership in a role that
  reaches everything, or a default right. 013 takes none of these away. The database owner decides what it is for and removes it, then the
  check runs again.
- **After:** the check answers `AFTER_013`. `SELECT public.get_catalog_reference_v1();` is null until the first run, and the public address
  answers 503.
- **Way back:** `013_catalog_reference_v1.rollback.sql`, at any time and before the ways back of 008, 007 and 006. Turn the repository
  variable off first. Functions and trigger go; the active catalog, its publications, everything of the players and the stored references
  stay. Empty tables go too, then the check answers `BEFORE_013`. With rows they stay, closed for every role of the application, and it
  answers `BACK_WITH_REFERENCES`.
- **Forward again:** 013 once more. Numbers go on. If the catalog has not changed in between, the same answer is back at once, otherwise with the next run.
  What was taken back in between takes its reference along.
- **`CATALOG_REFERENCE_STALE`:** the line of the second source does not contain the revision accepted last, so the run is older or the source has
  rewritten its history. This counts for a newer build as well, which is stricter than 006 for the first source. Nothing changes until the
  database owner has compared the source and, with a named approval, removes the one row of `private.catalog_source_head`; the next run
  starts a new line.

Tests: `tests/catalog-reference-db.test.mjs` (PGlite), `tests/integration/catalog-reference/migration.mjs` (PostgreSQL 17 with safeupdate, from
the states of DEVELOP and PRODUCTION) and `run.mjs` beside it (HTTP).
