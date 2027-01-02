# What `build/release/RELEASE.json` says, and what it does not

Explanation only. It changes no flag and no approval rule.

| Field | Meaning | Read by |
| --- | --- | --- |
| `releasePhase: RC`, `nextPhase: PRODUCTION_REVIEW` | The sources on `develop` are a candidate; the next step is a review, not a deployment | release preflight, RC smoke |
| `promotion.productionAllowed: false` | No automatic step may treat the candidate as approved. Both checks demand `false`, so `true` would turn them red | release preflight, RC smoke |
| `scmdb.version: 4.10.3-live.13220821` | The mirror files in `data/scmdb/` this source state was checked with | release preflight |

- **Approval.** The file neither grants nor technically blocks a deployment: Vercel and the database do not read it.
  The approval is the decision of the owner on the reviewed commit, recorded with the pull request from `develop` to
  `main`. The flag stays `false` before, during and after it.
- **Release pull request.** `PRODUCTION_CHECK.md` describes its own check. It also demands `false`.
- **Game data 5.0.** The catalog the web app and the desktop use is published to the database by
  `SCMDB_LIVE_PUBLICATION.md`. It reads the source itself and has its own versions, so the database may have 5.0 while
  this file names 4.10.3. That is no contradiction and no reason to hold either of them.
- **When the mirror moves.** A mirror pull request that replaces the named files needs the three `scmdb` paths changed
  with it, otherwise the release preflight reports the missing files. That is a change of the source state, not an
  approval.
- **Merging to `main`** also starts `vector-pages-redirect.yml`, which publishes the redirect of GitHub Pages.
