# SCMDB LIVE publication: setup and operation

Rules: `docs/frozen/SCMDB_LIVE_PUBLICATION_V1.md`. This page approves nothing.

## What happens every day

1. `prepare` clones one revision of SCMDB_DATA, builds one content (catalog, rewards, Fabricator documents) and checks it
   with the same code the web uses.
2. `develop` publishes it, reads it back completely and compares the SHA-256.
3. `production` does the same with the same file, only after `develop` was successful.

The web reads the active dataset at every request. The Fabricator keeps one prepared model per published content and reads
again when the content changes. No deployment is needed.

## Setup, once

The order matters. The switch comes last.

1. Merge the change to `develop`.
2. Apply `blueprints/006_live_catalog_publication_v1.sql` to `DEVELOP`, later to Production (its own owner approval). It needs only
   `001` and changes no data.
3. For each target create a random token of at least 32 bytes. Enter its SHA-256 as the database owner:
   `SELECT private.scmdb_publisher_set('DEVELOP', '<64 hex>');` and on the other database `'PRODUCTION'` with another token.
4. In GitHub create the environments `scmdb-develop` and `scmdb-production`, each limited to the branch `develop` and without
   required reviewers. Store the tokens there as `SCMDB_PUBLISH_TOKEN_DEVELOP` and `SCMDB_PUBLISH_TOKEN_PRODUCTION`. The
   address and the publishable key of both databases exist already as repository secrets.
5. Set the repository variable `SCMDB_LIVE_PUBLISH_TARGETS` to `develop` and start the workflow by hand. Check the web.
6. Release the web to Production first. A web version from before this change compares the Fabricator with the mirror in the
   code and shows it as unavailable as soon as the database is newer.
7. Set the variable to `develop,production`.

Production needs 006 only; the other migrations of phase 1 are not a condition for the data.

## If a run fails

The job summary names the cause. The last consistent state stays active.

| Message | Meaning | Action |
| --- | --- | --- |
| `Source refused` | the source is incomplete or contradictory | none; the next run tries again |
| `SCMDB_PUBLISH_STALE` | the source is older than the active data | none |
| `SCMDB_PUBLISH_INCOMPLETE` | more than half of the blueprints or rewards are missing | look at the source |
| `SCMDB_PUBLISH_CHECK_FAILED` | the check found a difference; the last state was restored | find the cause |
| `SCMDB_PUBLISH_RESTORED_BEFORE` | exactly this content was taken back earlier | after the cause is clear, start by hand with `retry_restored` |
| `SCMDB_PUBLISH_NO_ANSWER` | no clear answer after several attempts; the message names the active version | the next run clears it |
| `SCMDB_PUBLISH_NOT_ALLOWED`, `_NOT_CONFIGURED`, `_WRONG_TARGET` | token, secrets or targets do not fit | check steps 3 and 4 |

**Stop:** delete the variable, or `SELECT private.scmdb_publisher_set('DEVELOP', NULL);` in the database.

**Way back of the migration:** `006_live_catalog_publication_v1.rollback.sql`. The active catalog stays, the Fabricator reads the
mirror again. If the mirror is older than the active catalog, the Fabricator is unavailable until both match.

## Diagnosis without writing

`node scripts/scmdb-publish/prepare.mjs --source-dir <data> --revision <sha> --committed-at <time> --out-dir <folder>` or
`node scripts/sync-scmdb-blueprint-catalog.mjs --source-dir <data>`.

## The mirror in the repository

`sync-scmdb-data.yml` stays as it is for locations, the legacy front end and tests: pull request, reviewed by the owner. If PTU
is missing upstream it keeps the last known PTU files and notes `channelStatus.ptu.state = STALE` in
`local-mirror-manifest.json`; LIVE is no longer held by that. A missing LIVE is held as before.

## Tests

`npm test` (`tests/scmdb-live-publication.test.mjs`, `tests/scmdb-publish-workflow.test.mjs`) and
`tests/integration/scmdb-publish/run.mjs` on PostgreSQL and PostgREST; programs as in
`tests/integration/blueprint-sync/README.md`, plus `SCMDB_NEXT_DIR` with the `data` folder of a newer SCMDB_DATA checkout.
