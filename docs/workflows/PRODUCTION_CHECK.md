# Production check: `develop` to `main`

How the release pull request is checked. It changes no flag and no approval rule; `RELEASE_METADATA.md` explains the flags.

Three things are separate, and none of them replaces another:

| | What | Where |
| --- | --- | --- |
| 1 | Is exactly this merge candidate sound? | `vector-production-check.yml`, on every pull request to `main` |
| 2 | Is the intended LIVE catalog the one checked on `DEVELOP`? | `scripts/release/catalog-check.mjs`, privately and by hand |
| 3 | May it go to Production? | decision of the owner |

## 1. The check on GitHub

Check name to require for `main`: **`VECTOR Production candidate`**. Until it is required, GitHub merges without it.

It runs at every new head and without a path filter. It has no secret and read permission only, and it starts nothing. The
existing workflows release preflight, SCMDB preflight and scaffold check (type check, lint, tests, build) run unchanged on the
merge commit of the pull request; earlier green checks of `develop` do not count. Then `scripts/release/production-check.mjs`
stops when

- the pull request is not `develop` to `main` of this repository,
- `main` or `develop` has moved on, or the merge commit does not belong to both,
- the merge tree is not exactly the tree of `develop`,
- one of the three jobs is not green,
- `productionAllowed` is not `false`, the phase is not `RC`, or the versions differ,
- the merge would start any workflow besides `vector-pages-redirect.yml` and `vector-calculation-tests.yml`. The item audit,
  for example, starts as soon as `data/scmdb/` differs from `main`, and it commits to `main`. Then the owner decides first.

The report names base, head, merge tree, database tree, version, job results and the open conditions. It is the artifact
`vector-production-check`; nothing of it is committed, so no commit has to contain its own SHA.

If the pull request has a merge conflict, GitHub starts no run at all. The required check then stays missing, which also holds the merge.

Directly before the merge, on a clone with both branches fetched and with the downloaded report:

    node scripts/release/production-check.mjs --base <main> --head <develop> --evidence production-check.json

`CHECKED` means the report still belongs to the present state of both branches. Merge with a **merge commit**, as before. Afterwards
`git rev-parse origin/main^{tree}` must be the merge tree of the report.

## 2. The catalog

`scmdb` in `RELEASE.json` names the mirror files the source state was checked with. It is **not** the target catalog:

| Part of the site | Reads |
| --- | --- |
| blueprint catalog, rewards, search, blueprint index | the ACTIVE LIVE dataset in the database |
| Fabricator | the two documents published together with that dataset; only without them the mirror in `data/scmdb/`, and only if version and total equal the active dataset |

So the database can have a newer version than `RELEASE.json`. A newer catalog without its two documents would make the Fabricator
unavailable. GitHub sees only public files and reports this part as open. The comparison runs privately (rule SLP-14):

    node scripts/release/catalog-check.mjs --package <folder> --expect-version <LIVE version> --state <file>

- `--package`: folder written by `scripts/scmdb-publish/prepare.mjs` from one source revision (`content.json`, `manifest.json`).
- `--state`: saved answer of `get_scmdb_live_publication_v1` with content, read from `DEVELOP`. If only the checksum was recorded,
  use `--expect-sha256 <checksum>` instead; the output then says `checksum only`.
- After the publication the same command with `--target PRODUCTION` and the answer of Production shows that both are equal.

It recounts blueprints, review marks and rewards, resolves every reward, lets the code of the Fabricator read both documents, and
compares version and checksum. PTU is refused and never needed. `EQUAL` publishes nothing: the publication stays with
`SCMDB_LIVE_PUBLICATION.md`. Keep package and state outside the repository.

## Limits

The checks run the files of the pull request itself, so a change of the check is reviewed like any other. Whether the hosting deploys
after a merge, the state of the Production database and its migrations cannot be seen from here. The report lists them as open.
