# SCMDB LIVE publication: setup and operation

Rules: `docs/frozen/SCMDB_LIVE_PUBLICATION_V1.md`. This page approves nothing.

## What happens every day

1. `prepare` clones one revision of SCMDB_DATA, builds one content (catalog, rewards, Fabricator documents) and checks it
   with the same code the web uses. Without a target the run ends here with a short report. Otherwise it encrypts the content
   for the targets; only this file is handed on.
2. `develop` decrypts it, compares its checksum with that of `prepare` and the address with the expected one, publishes it, reads it back completely and compares the SHA-256.
3. `production` does the same with the same encrypted file, only after `develop` was successful.

The web reads the active dataset at every request. The Fabricator keeps one prepared model per published content and reads
again when the content changes. No deployment is needed.

## Setup, once

The order matters. The switch comes last.

1. Merge the change to `develop`.
2. Apply `blueprints/006_live_catalog_publication_v1.sql` to `DEVELOP`, later to Production (its own owner approval), then
   `004` and `007` if they are missing, and `008_safeupdate_publication_v1.sql`. Without 008 the publication fails with `21000`.
   None of them changes data.
3. For each target create a random token of at least 32 bytes. Enter its SHA-256 as the database owner:
   `SELECT private.scmdb_publisher_set('DEVELOP', '<64 hex>');` and on the other database `'PRODUCTION'` with another token.
4. In GitHub create the environments `scmdb-develop` and `scmdb-production`, each limited to the branch `develop` and without
   required reviewers. Store the tokens there as `SCMDB_PUBLISH_TOKEN_DEVELOP` and `SCMDB_PUBLISH_TOKEN_PRODUCTION`. The
   address and the publishable key of both databases exist already as repository secrets.
5. In the same two environments store the expected address as the secret `SCMDB_TARGET_ORIGIN_DEVELOP` and
   `SCMDB_TARGET_ORIGIN_PRODUCTION`, for example `https://<project>.supabase.co`. Copy it from the settings of the project, not from
   the existing secret: it exists to notice a mistake there. It is a secret only so that the public log does not show it.
6. Create one key pair per target, outside the repository, and keep no copy of the private key after storing it:
   `openssl req -x509 -newkey rsa:4096 -sha256 -nodes -days 3650 -subj "/CN=scmdb-develop" -keyout develop.key -out develop.crt`
   (in Git Bash on Windows with `MSYS_NO_PATHCONV=1` in front). The content of `develop.key` becomes the secret `SCMDB_PACKAGE_KEY_DEVELOP`
   of `scmdb-develop`, the content of `develop.crt` the repository **variable** `SCMDB_PACKAGE_CERT_DEVELOP`; the certificate is
   public. The same for `production`, with its own pair. DEVELOP alone works without the pair of Production.
7. Set the repository variable `SCMDB_LIVE_PUBLISH_TARGETS` to `develop` and start the workflow by hand. Check the web.
8. Release the web to Production first. A web version from before this change compares the Fabricator with the mirror in the
   code and shows it as unavailable as soon as the database is newer.
9. Set the variable to `develop,production`.

No step repeats per update: afterwards every run works without anybody. To replace a key pair, store both parts, then start a
new run; a run in between fails without a change.

Production needs 006 and 008, and 008 builds on 004 and 007 with what they need (`database/migrations/PHASE1_ORDER.md`).

## Reference for the desktop (proposed, off)

With the repository variable `SCMDB_CATALOG_REFERENCES` set to `on`, a run also builds the reference of
`docs/proposed/CATALOG_REFERENCE_V3.md` and activates it together with the catalog. It is not usable yet; section 8 there lists what is
open. Unset, nothing changes. Codes with `CATALOG_` belong to it. Each of them means that neither Web nor Desktop has changed, except
when the run ends as `UNKNOWN`.

## If a run fails

The job summary names the cause. The last consistent state stays active. Texts of a database, a gateway or a parser are
never shown, because they can quote the data and the log is public. What remains is the name of the called function, the
SQLSTATE or `PGRST` code and, if the message is exactly one of the codes of migration 006, that code. Anything else reads
`unknown code` or `details withheld`; the full text is then only in the logs of the database. `PGRST202` means that the
function is missing: 006 is not applied, or the API has not reloaded its schema.

| Message | Meaning | Action |
| --- | --- | --- |
| `Source refused` | the source is incomplete or contradictory | none; the next run tries again |
| `SCMDB_PUBLISH_STALE` | the source is older than the active data or than the newest revision seen, also with the same content, for example an old run started again | none |
| `SCMDB_PUBLISH_DIVERGED` | the history of the source was rewritten and the version is the same, also with the same content | "Rewritten source history" below |
| `SCMDB_PUBLISH_INCOMPLETE` | more than half of the blueprints or rewards are missing | look at the source |
| `SCMDB_PUBLISH_CHECK_FAILED` | the check found a difference or could not read the content; the last state is restored and was read back | find the cause, then as in the next line |
| `SCMDB_PUBLISH_RESTORED_BEFORE` | exactly this content was taken back earlier | after the cause is clear, start by hand with `retry_restored` |
| `SCMDB_PUBLISH_OVERTAKEN` | another run or a direct import has changed the active state; nothing was taken back | none |
| `SCMDB_PUBLISH_UNKNOWN`, `_NO_ANSWER` | the end state is not confirmed (exit code 3) | "Unknown state" below |
| `SCMDB_PUBLISH_NOT_ALLOWED`, `_NOT_CONFIGURED`, `_WRONG_TARGET` | token, secrets or targets do not fit | check steps 3 to 6 |
| `SCMDB_PUBLISH_WRONG_ORIGIN` | the address is not the expected one; no request was sent | check step 5 and the secret with the address |
| `SCMDB_PACKAGE_...` | certificate, key or checksum do not fit, or the package is older than one day; no request was sent | check step 6, then start a new run instead of repeating one job |

### Unknown state

The database is consistent, because every step is one transaction. What is not proven is which content is active and
whether it is the right one. Production has not been touched by a failure on `DEVELOP`.

1. Wait until the database answers again, then start the workflow by hand without `retry_restored`. It reads the actual
   state first.
2. `UNCHANGED` or `PUBLISHED`: the content is active and was read back completely. Nothing else to do.
3. `SCMDB_PUBLISH_RESTORED_BEFORE`: the way back had worked, the previous content is active. Continue as in the table.
4. Again unknown: set the variable `SCMDB_LIVE_PUBLISH_TARGETS` to nothing and look at the database first.

If the log says `SCMDB_RESTORE_CHANGED`, the active dataset was changed after the publication by something else. It was left
as it is; whoever changed it decides.

### Rewritten source history

`private.scmdb_source_head` holds the newest accepted source revision and its ancestors. If SCMDB_DATA rewrites its history, a
new revision is no longer a descendant. The active data stays, every run for the active version fails, also with
unchanged content, and the next newer game build is accepted without help. To accept the new line earlier, compare the new revision with the
active data and then, as the database owner: `DELETE FROM private.scmdb_source_head;`. The next run sets it again. Until then only
an older build is refused, so do not start an old run again.

**Stop:** delete the variable, or `SELECT private.scmdb_publisher_set('DEVELOP', NULL);` in the database.

**Way back of the migration:** `006_live_catalog_publication_v1.rollback.sql`. The active catalog stays, the Fabricator reads the
mirror again. If the mirror is older than the active catalog, the Fabricator is unavailable until both match.

## Encrypted package

`scripts/scmdb-publish/package.mjs` calls the `openssl` of the runner: CMS (RFC 5652), AES-256-GCM, key wrapped with RSA-OAEP-SHA-256.
The artifact `scmdb-live-encrypted` stays for one day. Whoever downloads it without a private key sees only its size.

## Diagnosis without writing

`node scripts/scmdb-publish/prepare.mjs --source-dir <data> --revision <sha> --history-file <file> --committed-at <time> --out-dir <folder>`
(the file is the output of `git rev-list <sha>` of a complete, not shallow, clone) or
`node scripts/sync-scmdb-blueprint-catalog.mjs --source-dir <data>`.

## The mirror in the repository

`sync-scmdb-data.yml` stays as it is for locations, the legacy front end and tests: pull request, reviewed by the owner. If PTU
is missing or switched off upstream it keeps the last known PTU files and notes `channelStatus.ptu.state = STALE` in
`local-mirror-manifest.json`; LIVE is no longer held by that. A missing LIVE is held as before.

## Tests

`npm test` (`tests/scmdb-live-publication.test.mjs`, `tests/scmdb-publish-workflow.test.mjs`, `tests/scmdb-publish-transport.test.mjs`, which runs the
steps of the workflow file with a synthetic source and keys made for the test) and
`tests/integration/scmdb-publish/run.mjs` and `tests/integration/safeupdate/run.mjs` on PostgreSQL and PostgREST; programs as in
`tests/integration/blueprint-sync/README.md`, plus `SCMDB_NEXT_DIR` with the `data` folder of a newer SCMDB_DATA checkout.
