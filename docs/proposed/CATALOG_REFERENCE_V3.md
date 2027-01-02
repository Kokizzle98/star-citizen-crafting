# CATALOG_REFERENCE_V3

Status: `PROPOSED` (KATALOG-01 R3). Not frozen, applied nowhere, switched off.

One catalog state for Web and Desktop without handing out game data. Web says which LIVE state its environment has activated, from
which public sources it comes and which check values belong to it. The desktop loads those sources itself and builds the same catalog
on the machine of the player.

It replaces the earlier, never published draft with catalog packages (`schema_version` 1). There is no package, no store and no host
for catalog files: not in the installer, not in a GitHub release, not in object storage, not behind the address below.

Unchanged: `docs/frozen/SCMDB_LIVE_PUBLICATION_V1.md`, the way Web gets and serves its own catalog, installer updates, 3D assets,
ownership, acquisition windows and every redistribution right.

## 1. The address

| Environment | The only address of the catalog |
|---|---|
| DEVELOP | `https://catalog-dev.vectorverse.app/api/catalog/v1` |
| PRODUCTION | `https://vectorverse.app/api/catalog/v1` |

Decided by the owner on 2027-01-02 and permanent. Only `GET`, public, no sign-in, no parameter, no redirect; cookies and tokens are
neither needed nor read nor set. The address is fixed per environment: it is never derived from the address of the web app, and
neither environment is a fallback for the other.

Web, sign-in, players and crews of DEVELOP stay at `https://develop.vectorverse.app`, behind the full protection of the preview. That
is no address of the catalog and does not redirect to one. In front of DEVELOP stands a small read-only worker that is operated
outside this repository. It asks the same database function as the route of Web, `get_catalog_reference_v1`, holds no data and
publishes nothing. PRODUCTION is answered by the route `/api/catalog/v1` of Web, which also serves local checks. Both give the same
bytes and the same `ETag` for the same reference.

| Answer | Meaning |
|---|---|
| `200`, `application/json` | The active reference, with a strong `ETag` |
| `304` | `If-None-Match` names the active one. Another `activation_seq` alone is already another `ETag` |
| `503` `{"error":"CATALOG_NOT_AVAILABLE"}`, `Retry-After: 900`, `Cache-Control: no-store` | The active catalog of Web has no reference, or the token of the publication is withdrawn. No older one is shown in its place |
| anything else, also a `200` that is not JSON | Not an answer. Example: a sign-in page in front of the address |

## 2. Fields

All are required, no other field is allowed.

| Field | Value |
|---|---|
| `schema_version` | `3` |
| `environment` | `DEVELOP` or `PRODUCTION`, set by the database that answers |
| `channel` | `LIVE`. HOTFIX uses the same catalog; PTU and EPTU are never a part |
| `game_version` | For example `5.0.0-live.13486822` |
| `catalog_revision` | `cat1_` and 32 hex digits, the same value as in the blueprint interface. It can differ between the environments |
| `activation_seq` | Whole number, grows with every change of this answer in one environment, also on a way back |
| `release_id` | `rel1_` and 64 hex digits. Names the data, not their origin |
| `content_sha256` | The content that Web has activated |
| `generator_version` | `catalog-local-v1`. Names the generator that the app brings along |
| `sources.scunpacked`, `sources.scmdb` | `repo` and `revision` (40 hex digits) |
| `inputs` | The eleven files of section 3, in that order: `source`, `path`, `bytes`, `sha256` |
| `outputs` | `blueprints`, `catalog`, `location_names`: check value of the built data, section 5 |

## 3. The only files

| `source` | `repo` | `path` |
|---|---|---|
| `scunpacked` | `StarCitizenWiki/scunpacked-data` | `ships.json`, `items.json`, `blueprints.json`, `labels.json`, `resources/commodities.json`, `resources/resources.json`, `resources/locations.json`, `resources/commodity_trade_locations.json` |
| `scmdb` | `KrovaxCode/SCMDB_DATA` | `data/latest.json`, `data/crafting_blueprints-<game_version>.json`, `data/merged-<game_version>.json` |

Repositories and paths are fixed in the client. The answer confirms them and can never add one. A file is loaded from
`https://raw.githubusercontent.com/<repo>/<revision>/<path>`, message and time of the commit from
`https://api.github.com/repos/<repo>/commits/<revision>`, because both are part of the built result. HTTPS, no credentials, no
branch name, no other address as a fallback. One file has at most 128 MiB; for 5.0 they have about 190 MB together.

## 4. What a client does

1. Ask with the last `ETag`. `304`, or the same answer again: nothing to do.
2. Refuse the answer when a field is missing, unknown or invalid at any level, `sources` and `inputs` included, when `inputs` are not
   in the order of section 2, when `catalog_revision` has another form, when `environment` is not its own, or when it does not know
   `schema_version` or `generator_version`. The generator comes only with the app.
3. Refuse a lower `activation_seq`, and the known one with another content. Content means the whole answer, `inputs` and
   `content_sha256` included, and it is kept on the disk so that the rule also holds after a new start of the app.
4. Load what is missing into a new folder. Check size and SHA-256 of every file, that the commit has exactly the named revision,
   that the message of the `scunpacked` commit names `game_version`, and that `latest.json` names it as LIVE. A file whose SHA-256 is
   on the disk already need not be loaded again.
5. Build without network, compare `outputs`, check the minimum below, then switch all three files and the stored answer in one step.
6. After any failure keep everything as it was and try again later. An empty start stays empty; nothing old is shown as current.

Minimum of a catalog, checked by the client before the switch and by Web before it names a reference: the three files name
`game_version`; at least 100 blueprints, each with its own id; at least 1 ship, 20 items, 1 commodity and 100 location names;
`mined_at` points into `places`, `sold_at` holds no empty name, and every part of a deposit is a known commodity.

A client may drop built catalogs that are neither active nor the one before. A way back to a catalog still on the disk loads
nothing; a way back to a dropped one loads what is missing and has to end in the same `outputs`.

State is kept per environment. Built files may be shared between environments, but only under the whole identity: `game_version`,
`generator_version`, `content_sha256`, `sources`, `inputs` and `outputs`. `release_id` alone is not enough: it stays the same when only
a source revision or the format of the generator changes. Nothing of this wipes, moves or books anything a player owns.

## 5. Check values

`outputs` are the values `nutzdaten_sha256` of `BUILD_NACHWEIS.json`, as the generator writes them for `catalog-local-v1`: SHA-256 of the
document without `generated_at` and `herkunft.abgerufen_utc`, as JSON with sorted keys, `,` and `:` without spaces, UTF-8 without
escapes, numbers as Python writes them.

So they also cover the origin block: both revisions, message and time of the commits (committer time in UTC, `YYYY-MM-DDTHH:MM:SSZ`),
the addresses above, the fixed notes and the layout of the input folder. Any change there changes the value and needs a new
`generator_version`, even if no game value changes. Web names a new one only after an app that knows it is out; older apps keep their
catalog until they are updated.

## 6. What Web does

One run of the existing SCMDB publication, with the switch of section 8:

1. `prepare.mjs` builds the content of Web as before.
2. `catalog-generator.mjs` picks the revisions. `scmdb`: the last commit that changed one of the three files, so daily commits without
   a change for this build cause no activation. `scunpacked`: the newest commit whose message names exactly this LIVE build; the newest
   commit of all can be a PTU build. It then builds the catalog once, privately, with the pinned generator.
3. `catalog-reference.mjs` reads all eleven files again, compares the two SCMDB files with those of the content, checks the proof of
   the generator, compares blueprints, tags, recipes and rewards with the content of Web, and checks the minimum of section 4. It writes the reference; the built files
   are deleted with the machine.
4. Each target gets content and reference in one transaction and is read back. The same reference goes to DEVELOP and PRODUCTION.

| Case | Result |
|---|---|
| No `scunpacked` commit for the new build yet, or a file is missing | `CATALOG_SOURCE_NOT_READY`. Neither Web nor Desktop changes; the next daily run tries again |
| Generator missing, changed or failed, or its result differs from Web | `CATALOG_GENERATOR_…` or `CATALOG_REFERENCE_DIFFERS_FROM_WEB`. Neither side changes |
| The built catalog is below the minimum of section 4 | `CATALOG_REFERENCE_CONTENTS_INVALID`. Neither side changes |
| Other sources or another `generator_version`, same game build | New activation of the reference. The rows of Web stay untouched |
| The same reference again | Nothing is written |
| The history of `scunpacked` is incomplete, or does not contain the revision accepted last | `CATALOG_REFERENCE_INVALID` or `CATALOG_REFERENCE_STALE`, also for a newer build. Neither side changes; after a rewritten history the database owner decides |
| Check after the write fails | Content and reference go back together; a correction of the reference alone goes back alone. Both get a higher `activation_seq` |
| A catalog that came without a reference | `503`. Its way back brings the earlier reference again |

PRODUCTION on 4.10.3 has no reference and answers `503` until a run publishes 5.0 there together with its reference. 4.10.3 gets none
afterwards: its second source was never bound. If 5.0 is active already, the next run with the switch adds the reference and leaves the
rows of Web as they are.

## 7. Database

`database/migrations/blueprints/013_catalog_reference_v1.sql` with check and way back, the same files for DEVELOP and PRODUCTION; order and
instructions in the README there. Applied nowhere and in no package. It adds two private tables and three public functions: read for everybody, write only with the token of the publication. Every field
is checked again there, so that the public answer can never carry anything but section 2. Nothing of `blueprints/006` changes.

Without it the address answers `503`. What is active and its `catalog_revision` are decided only in the database, and no public
function shows them today.

## 8. Switch and open points

Repository variable `SCMDB_CATALOG_REFERENCES`, unset: everything as before. `on` needs, in this order:

1. Independent review of `blueprints/013`, and the approval per database.
2. The owner's release of the four generator files for this public repository. They are the unchanged files of the installer, in
   `scripts/scmdb-publish/generators/catalog-local-v1`, pinned by SHA-256 in `catalog-generator.json`; the run takes them from its own
   checkout, loads no code and needs no further token. A missing file stops it with `CATALOG_GENERATOR_NOT_CONNECTED`, any other
   content with `CATALOG_GENERATOR_CHANGED`, both before the generator starts. The pinned values are never renewed by a run.
3. The worker of section 1 at the address of DEVELOP, released and checked on its own. The protection of the preview stays as it is.
   It answers only for the `generator_version` it knows, so a new one needs the worker before the first run with it.

The frozen publication contract stays untouched: a reference holds revisions, totals and checksums, as SLP-14 allows for public places.
