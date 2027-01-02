# Production check: `develop` to `main`

How the release pull request is checked. It changes no flag and no approval rule; `RELEASE_METADATA.md` explains the flags.

Four things are separate, and none of them replaces another:

| | What | Where |
| --- | --- | --- |
| 1 | Precheck: is this merge candidate sound, and is it the reviewed content? | `vector-production-check.yml`, on every pull request to `main` |
| 2 | Is the intended LIVE catalog the one checked on `DEVELOP`? | `scripts/release/catalog-check.mjs`, privately and by hand |
| 3 | Final comparison: does all of it still hold right now? | `scripts/release/production-check.mjs`, by hand directly before the merge |
| 4 | May it go to Production? | decision of the owner |

## 1. The precheck on GitHub

Check name to require for `main`: **`VECTOR Production candidate`**. Until it is required, GitHub merges without it.

It runs at every new head and without a path filter. It has no secret and read permission only, and it starts nothing. The
existing workflows release preflight, SCMDB preflight and scaffold check (type check, lint, tests, build) run unchanged on the
merge commit of the pull request; earlier green checks of `develop` do not count. Then `scripts/release/production-check.mjs`
stops when

- the pull request is not `develop` to `main` of this repository,
- `main` or `develop` is not at the expected commit, at the start or at the end; both are read in one answer,
- the merge commit does not belong to both, or its tree is not exactly the tree of `develop`,
- that tree is not the **reviewed tree**, or none was named,
- one of the three jobs failed, was skipped, cancelled or is missing,
- `productionAllowed` is not `false`, the phase is not `RC`, or the versions differ,
- the merge could start any workflow besides `vector-pages-redirect.yml` and `vector-calculation-tests.yml`. The item audit,
  for example, starts as soon as `data/scmdb/` differs from `main`, and it commits to `main`. Then the owner decides first.

**Which workflows start.** The script does not copy the patterns of GitHub. A branch or path filter counts as an exclusion only if
the plain text before its first special character already rules the name out: `develop` and `release/**` are exclusions,
`mai+n`, `ma[i]n` and `!main` are not. YAML in a form the repository does not use, and every other filter, count as a start.

**The reviewed tree.** A file name proves nothing about what the two allowed workflows do. They run scripts of the repository,
`npm ci` and all tests, so their content is the whole tree: workflows, permissions, scripts, `package.json`, lock file, tests. The
check therefore compares the merge tree with one value from outside the pull request, the repository variable
`VECTOR_REVIEWED_TREE`. Whoever has reviewed the exact `develop` commit reads it there:

    git rev-parse <reviewed develop commit>^{tree}

Without the variable, or after any change of the content, the check is red until that content was reviewed. The value never comes
from the report of the candidate. The variable is no approval and no secret; who can change it decides what counts as reviewed.

`PRECHECKED` is the green result. The report names base, head, merge tree, reviewed tree, workflows tree, database tree, version,
job results, repository, pull request, run, attempt and the open conditions. It is the artifact `vector-production-check`; nothing
of it is committed, so no commit has to contain its own SHA.

If the pull request has a merge conflict, GitHub starts no run at all. The required check then stays missing, which also holds the merge.

## Setting it up, once, by the owner

1. Settings, Secrets and variables, Actions, Variables: `VECTOR_REVIEWED_TREE` with the value above.
2. Open the pull request `develop` to `main` and wait for the run. GitHub offers the check name only after the first run.
   After a change of the variable use **Re-run all jobs**; if the run still shows the old value, close and reopen the pull request.
3. Before requiring it, see it red once: with a wrong value in the variable the check must fail.
4. Settings, Rules, a rule for `main`: pull request required, status check `VECTOR Production candidate` required with the source
   **GitHub Actions**, nobody on the bypass list. Leave "require branches to be up to date" off: `main` has merge commits that
   `develop` does not have, and the check compares the heads itself. Do not turn on a merge queue: the workflow has no
   `merge_group` trigger.

## The final comparison

Nobody writes to `main` or `develop` from here until the merge. Use a complete clone of this repository from GitHub and the script of
the reviewed commit. Take each value from the named place, **not from the report**:

| Option | From |
| --- | --- |
| `--base`, `--head`, `--tree` | the record of the review |
| `--repository`, `--pull` | the address of the pull request |
| `--run`, `--attempt` | the page of the latest green run of that pull request; its workflow is `VECTOR Production Check`, its commit is the head |
| `--evidence` | artifact `vector-production-check`, downloaded from exactly that page. Compare the SHA-256 of the downloaded ZIP with the digest shown there |

    git fetch origin
    node scripts/release/production-check.mjs --base <main> --head <develop> --tree <reviewed tree> --repository <owner/name> --pull <number> --run <id> --attempt <n> --evidence production-check.json

`CHECKED` means: both branches stood at these commits when the script read them at the start and at the end, the content is the
reviewed one, and the report belongs to this run. Anything missing or different is `STOPPED`, and the whole way starts again. Merge
at once, with a **merge commit**, not squash or rebase. Afterwards `git rev-parse origin/main^{tree}` must be the reviewed tree.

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

- No lock. Between the last look and the merge a branch can move. Only the pause in writing and the comparison afterwards cover that.
- A JSON file proves no origin. Run, attempt and digest are compared by a person on GitHub.
- The precheck runs the files of the pull request itself, so a changed check could say anything. That is why the final comparison
  uses the script of the reviewed commit and values from outside.
- The started workflows use actions of GitHub by version tag (`actions/checkout@v4` and others; the report lists them). Their owner can
  move a tag, so their content is not bound by the tree.
- Whether the hosting deploys after a merge, the state of the Production database and its migrations cannot be seen from here. The
  report lists them as open.
