# VECTOR SCMDB LIVE Publication v1

**Status:** FROZEN\
**Version:** 1.0\
**Base Commit:** `fd16dac` (`develop`)\
**Authority Scope:** SCMDB_LIVE_PUBLICATION (regular publication of SCMDB LIVE data into the two databases)\
**Approved By:** project_owner (owner decisions 2026-12-22T22:02:43Z and 2026-12-22T22:08:29Z; in force with the owner's merge of this change set)\
**Supersedes:** for the operation of section 2 only, the single owner GO per Production write of `DB_ENVIRONMENT_GOVERNANCE_V1_3.md` `DB-ENV-04`, `DB-ENV-09` (condition 3) and `DB-ENV-10`. Everything else in that document stays in force, unchanged

## 1. Decision

Regular SCMDB LIVE data is published automatically, first to `DEVELOP` and then to Production. The owner has given a
standing approval for this. No single approval per dataset, no manual pull request and no code change is needed.

## 2. What the standing approval covers

One data operation, `publish_scmdb_live_v1`, and its way back, `restore_scmdb_live_v1`, with these contents of one SCMDB
LIVE dataset:

- the blueprint catalog with recipes and review marks,
- the reward sources,
- the two SCMDB documents the Fabricator reads (`crafting_blueprints`, `crafting_items`).

It does **not** cover: merges of code, migrations, wipes, changes to branch rules, opening an acquisition release, any
other table, any other data area of the mirror, PTU data, or a manual write by an agent. These keep their own gates.

## 3. Rules

- **SLP-01 One source revision.** A run reads exactly one commit of `KrovaxCode/SCMDB_DATA`. Version, totals and
  checksums come from that revision by program and are bound to the import. No version and no total is fixed in code.
- **SLP-02 DEVELOP first.** Every content is imported and activated on `DEVELOP`, read back completely and compared.
  Only after success does Production receive the same content with the same SHA-256, and is checked the same way. After a
  failure on `DEVELOP` Production stays unchanged.
- **SLP-03 Unchanged data is not written.** Changes are found by comparing the content, not by version or row count. A
  newer source revision with the same content is remembered, the content is not activated again.
- **SLP-04 Never backwards.** Runs are serialized. An older build is refused, and so is every ancestor of the newest source
  revision accepted so far, also one whose content is the active one, was unchanged or was taken back later. The order comes from the Git
  ancestry, never from commit times. A revision that is neither an ancestor nor a descendant (rewritten source history) is
  refused for the active version, also with the same content; only a newer build is accepted from it, and its line counts from then on. For the
  active version the database owner decides.
- **SLP-05 Fail closed.** A missing LIVE, missing or mixed files, an empty dataset, a repeated GUID, an unresolved reference
  or a wrong checksum leaves the last consistent state in place. A content with fewer than half of the active blueprints
  or rewards is treated as a cut-off source. A single known review case is stored with its mark and holds nothing.
- **SLP-06 Unclear answer.** The actual state is read before anything is sent again.
- **SLP-07 Way back.** If the check after activation finds a difference or cannot read the content, and the own publication
  is still the active one, the previous content is restored and the run fails with the cause. A restoration counts only when
  the previous content was read back completely and is equal. Without that proof the run ends as UNKNOWN. A state of
  another run, or data this run has not written, is never taken back. Each run has its own operation ID, stored with its
  publication: the same content alone proves no authorship. Under the lock of the import the database also checks that the
  dataset is unchanged since that publication; after a direct import or an edit it refuses the way back. Content that was
  edited since belongs to no publication, neither in the status nor as the predecessor of the next one. Production never follows any of these ends. The same
  content is not published again until someone asks for it.
- **SLP-08 Identity.** A blueprint is identified by source and GUID, never by name. A GUID that vanishes leaves the current
  offer; its internal ID, ownership and history stay. If it returns, it has the same internal ID.
- **SLP-09 No wipe.** A publication changes no ownership, no consent and no user data. An acquisition release ends when the
  game version changes and is never opened by a publication. A correction of the same version leaves it open.
- **SLP-10 PTU.** PTU is assessed separately. If it is missing upstream, the last known PTU state is marked as stale and LIVE
  continues. PTU is never published as LIVE.
- **SLP-11 Least privilege.** The run may call three database functions and nothing else. Its token is stored in the
  database only as a hash, differs per target and is bound to the name of the target. No key with general write access is
  used. The job that reads foreign data has no secret; imported data is never executed.
- **SLP-12 Stop.** The owner can stop at any time: the repository variable `SCMDB_LIVE_PUBLISH_TARGETS`, or the token in the
  database.
- **SLP-13 Record.** Each run states revision, version, checksum, totals and result per target in its job summary. The
  database records each publication. This replaces the postcheck evidence per write for this operation.
- **SLP-14 Nothing readable in public.** The repository is public, and with it logs, summaries, artifacts and caches. They hold
  revision, version, totals and checksums, never the data. Between the jobs the content travels only encrypted for the
  configured targets, bound to one checksum for all of them; without a target it does not leave the job. Before the first
  request with a token the address of the target is compared with an independently stored expected origin.

## 4. Source

`https://github.com/KrovaxCode/SCMDB_DATA`, without a stated licence upstream (checked at `6b826f33e36c65ed7a3f1a2cc22d4e8ae176b97b`), internal owner approval
as a source of 2026-12-22. That approval settles no redistribution rights. Its role as a source is
defined in `VECTOR_SOURCE_AUTHORITY_V1.md`.

## 5. Implementation

`.github/workflows/scmdb-live-publish.yml`, `scripts/scmdb-publish/`,
`database/migrations/blueprints/006_live_catalog_publication_v1.sql`. Setup and operation:
`docs/workflows/SCMDB_LIVE_PUBLICATION.md`. `scripts/sync-scmdb-blueprint-catalog.mjs` stays as a diagnosis tool; a
manual `--apply` against Production keeps its single owner GO.
