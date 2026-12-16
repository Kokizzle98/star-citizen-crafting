---
name: DB Environment Governance v1.4 – Web successor draft, package GO (K1)
status: PROPOSED
version: 1.4-web-draft-6a (not FROZEN, not adopted; OWNER_MERGE excluded from the first K1 package, owner direction 2026-12-15)
date: 2026-12-15
author: Web primary engineer (Claude Code), on assignment VG-20261215-reviewer-k1-owner-plan
---

> **Repository note (WP-B).** This is the PROPOSED v1.4 successor draft of `DB_ENVIRONMENT_GOVERNANCE_V1_3.md`, brought into the repository from the Web engineer draft 6a (source SHA-256 `4e049298…9f1a` in the shared exchange folder). It is **not FROZEN, not adopted and not a GO**; FROZEN `DB_ENVIRONMENT_GOVERNANCE_V1_3.md` stays authoritative. The text was translated from German into English without intended change of substance; the German original stays in the private exchange folder. Four passages (observed state of merge/deploy safeguards and Production backups) were generalized for the public-repository boundary (`AGENTS.md`); no rule text was changed. Source reference paths in section 0 point to a private exchange folder and are not repository files.

# DB Environment Governance v1.4 (Web Draft): Package GO for Production SQL and K1 RPC

> **Status and effect.** Draft for review by Reviewer and Owner. It is **not a valid rule**, not a workpackage, merge, release or Production GO, and it approves no action. Until a successor introduced under the FROZEN lifecycle exists, `docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md` applies unchanged (state `develop` `2234b6d2822a9528184a3ccf917ae53f5c5593e5`, `main` `e7f4fe3d408abf02c7a9aa9101d3ac33fb88a1d0`). Texts in the mode "should/may in future" describe the target, not the actual state.

## 0. Basis of Review and What Was Not Reviewed

- **Source versions (SHA-256):** Reviewer draft `reviews/2026-12-15_k1_package_go/DB_ENVIRONMENT_GOVERNANCE_V1_4_PROPOSED.md` = `595369C4…F1140`; `schnittstellen/SCMDB_KANAL_SYNC_PROPOSED_v0.1.md` = `7A45443C…EB56` (both as in the handover, recomputed before the review).
- **Repo evidence:** Repo `Kokizzle98/star-citizen-crafting`, commit `2234b6d2822a9528184a3ccf917ae53f5c5593e5`. Rules cited: DB-ENV-04 to -12 (`docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md`), VECTOR Governance §3.3/§7, Rollback Policy §§9, 11 (`docs/frozen/`).
- **Not evidenced:** Production/DEVELOP runtime, installed RPC definition and grants, Supabase backups and restore, Docker/CLI function, actual Vercel behavior (trigger, controllability, duration), upstream freshness. Where the draft depends on these, it is stated as a precondition or `NOT_VERIFIED`.

## 0.1 Structure and Continued Validity (Completeness of the Successor)

This draft consists of **Part A** (sections 1 to 10: terms, clause matrix, new package rules) and **Part B** (complete contract text). Part B contains the purpose, the relations and **DB-ENV-01 to DB-ENV-12 completely and verbatim from v1.3** (blob state `develop` `2234b6d2822a9528184a3ccf917ae53f5c5593e5`), each with a **v1.4 change block** where Part A changes a rule. Continued validity: A rule without a change block continues to apply unchanged; if the v1.3 text and a change block conflict, the change block prevails; Part A makes the change blocks concrete. The successor replaces v1.3 completely only after FROZEN introduction. Part B is a mechanical carry-over and not a new decision.

## 1. Terms

- **Package:** finite, ordered, immutable list of steps with a manifest and manifest SHA-256.
- **Step:** one action with exactly one actor. Types: `SQL` (Engineer executes), `OWNER_RPC` (Owner runs the K1 runner), `OWNER_MERGE` (Owner merges in GitHub), `AUTO_DEPLOY` (Vercel builds from `main`; only **observed**, not an actor step).
- **Package GO:** an explicit Owner act that binds all steps of the package together, but each step completely and separately (section 3). No test, no PR, no merge is a package GO. The issuer is exclusively the Owner (as in DB-ENV-10 A.3).
- **Write window:** period in which the Production connection may write (DB-ENV-10 A.9). It belongs to the Owner.
- **State `NOT_STARTED`:** proven by a read-only check that the step has not started. `UNKNOWN`: not provable. `FAILED`, `COMMITTED`, `ROLLED_BACK` as further states.

## 2. Clause Matrix: What Applies Today, What the Successor Changes

| Rule (v1.3) | Today | Successor (proposal) |
|---|---|---|
| DB-ENV-04 | Every Production mutation needs explicit Owner approval; PR/workpackage is not sufficient | **unchanged.** The package GO is this approval for the bound `SQL`/`OWNER_RPC` steps |
| DB-ENV-07 | Migration approved by name after validation; no silent application after merge | **unchanged**, step must be named in the manifest |
| DB-ENV-08 | Read-only postchecks, results PASS/FAIL, evidence in the migration PR | **extended**: applies per `SQL` and `OWNER_RPC` step; for RPC data sync the evidence location is the mirror/release PR or a linked GitHub entry (today regulated only for migrations) |
| DB-ENV-09 | Migration flow: …, DEVELOP postchecks, "then the named Production GO" | Wording "named Production GO **or package GO**" |
| DB-ENV-10 A.0 | Workpackage + One-Time GO | Workpackage + package GO |
| DB-ENV-10 A.1, A.2 | GO for exactly one block (SHA-256), one-time, expires on completion/failure/STOP/end of session | **replaced** by section 3 and 5: GO per package, steps bound individually. Validity **per step**: the GO expires as a whole on package completion, end of session and revocation; a started step is consumed; a `FAILED`/`UNKNOWN` step is never repeatable and locks all steps that depend on it; only steps explicitly marked as resumable and independently bound, provably not started, may continue after STOP under section 5.4 |
| DB-ENV-10 A.3 | Owner only | **unchanged** |
| DB-ENV-10 A.4 | eight preconditions (incl. identical block on DEVELOP PASS, fingerprint, private snapshot, target name) | **remain**, per step; point 5 see section 6 (exception only for the restore test) |
| DB-ENV-10 A.5 | one run, one transaction, no further statement | **applies per step**; between steps only read-only checks |
| DB-ENV-10 A.6 | Postcheck, no automatic rollback, return path with its own GO | **remains**; a fallback bound in advance in the package and checked on DEVELOP (section 6) may be stated in the package GO and is never triggered automatically |
| DB-ENV-10 A.7 | never covered: personal data rows, `auth.*`, roles/grants outside, secrets, project configuration, billing, DEVELOP | **unchanged**; package scope does not extend them |
| DB-ENV-10 A.8, A.11 | every Engineer Production write needs a One-Time GO; no second tier; exactly the named block | **adjusted**: every Engineer `SQL` step is in the package GO; no second tier; exactly the named steps, nothing additional |
| DB-ENV-10 A.9 | Production connection read-only, Owner opens the window | **remains**; window closes on package completion and on STOP; reopening does not extend the GO |
| DB-ENV-10 A.10 | German card ≤ 10 lines, DEVELOP tables, exact GO line | **remains as a protective principle**, one card per package (section 3.3) |
| DB-ENV-11 | Hardening exception | **unchanged** |
| DB-ENV-12 §12.4 | Production changes "before a release", merge/settings Owner only | **unchanged and in force today** (only `DB_FIRST`, §4.1). **Proposed future change** (target, not actual state; only after FROZEN introduction): package-related sequences `DB_FIRST`/`MERGE_FIRST` under §4.2 with change block in Part B, DB-ENV-12 |
| DB-ENV-12 §12.5 | Workpackage, merge, Production GO separate decisions | **adjusted**: remain separate decisions, but may be bundled in **one** Owner act if each is bound individually |
| VECTOR Governance §3.3 | `main` merge is the formal release boundary; Production deploys from `main` (§7) | **unchanged** |
| Rollback Policy §§9, 11 | DB migrations are not reversed automatically; dataset rollback restores a complete checked revision, with validation and event log | **unchanged**, section 6 must fit this |

Note: This matrix is an overview; Part B is authoritative. The successor clauses come into force only after the FROZEN procedure (versioned successor, Owner decision, introduction under the rule lifecycle of the VECTOR Governance). This draft changes none of the files mentioned.

## 3. Package Manifest and Bindings

### 3.1 Package Header
*(The manifest contains **no** hash of itself; the manifest SHA-256 stands exclusively outside, see 3.3.)* Package ID; workpackage ID; `develop` **head SHA** and its **tree SHA**; base `main` SHA; Production target by display name (the private target ID stands only in private evidence, never in the public repo, DB-ENV-10 A.10 and `AGENTS.md`); ordered step list; estimated duration of the Fabricator lock window (section 7); reference to private baseline/snapshot evidence.

### 3.2 Step Line (per step)
Step ID; actor; type; target; order; dependencies (which steps it depends on); marking "resumable after STOP" yes/no (section 5.4); preconditions (precheck); expected intermediate state; postcheck with expected values; DEVELOP evidence (same hash, date, PASS); fallback reference or "none".

**Hash types (applies to all hash statements in the manifest).** Every hash statement names type and length: `SHA256` = SHA-256 over the exact file bytes, 64 lowercase hex characters. `GITOID` = Git object ID in the object format length of the repository (state the algorithm; at the checked state SHA-1, 40 hex characters), never shortened. If both are required for an artifact blob, both values are stated separately. The check script rejects wrong type, wrong length, uppercase and shortened values. Manifest and payload hash are always `SHA256`. Git blobs are hashed via `git show <oid>`/`git cat-file`, never via a working copy (line endings).

- `SQL`: `SHA256` of the exactly executed bytes; objects; transaction boundary; the same block with PASS on DEVELOP (A.4 point 2).
- `OWNER_RPC`: runner commit (`GITOID`) and runner file (`GITOID` and `SHA256`); schema-qualified RPC (`public.sync_scmdb_blueprint_catalog`) including signature; hash of the migration that defines the function; **reproducibly serialized payload with `SHA256`**; `--expect-version`; channel and build; upstream SHA and raw file hashes; expected counts (today 1634 / 1627 / 7 / 7503 / 4 as a pin example); Production precheck; postcheck (dataset ID, status, counts).
- `OWNER_MERGE`: PR number, `develop` head SHA and tree, base `main` SHA, expected merge tree, merge method; **preventive** check before the merge and evidencing check after it (section 4.3).
- `AUTO_DEPLOY`: expected Vercel deploy event for the `main` commit; observation and comparison only, no action.

### 3.3 GO Form and Complete Binding
- **Manifest as an immutable file:** The manifest is a separate file with fixed bytes (in the workpackage PR, provable as a Git blob). The manifest `SHA256` (64 hex characters) is formed over exactly these bytes (UTF-8, LF, no BOM, as stored in the Git blob) and stands **never in the manifest itself**, but only outside: in the GO line, in a comment of the workpackage PR and in the card. There is no self-reference and no field "manifest hash" inside the file. Other documents and the card refer only to the external value. All step hashes (SQL bytes, payload, runner file, migration, raw files) stand in the manifest **completely in the respectively named hash type** (3.2: `SHA256` 64 hex characters, `GITOID` full length), never shortened.
- **GO line:** The Engineer presents the Owner with **one** exact GO line. It contains package ID, workpackage ID, target environment (display name) and the **complete manifest `SHA256` (64 hex characters)**. The Owner answers with exactly this line. The Engineer compares character by character; any deviation is STOP. A shortened prefix (e.g. 8 characters) may stand only in the readable card as a memory aid and binds **nothing**.
- **Card:** A German card (≤ 10 lines): what changes, why, step list with actor, DEVELOP result, what is not touched, expected lock window, return path. In addition the DEVELOP result tables.
- **Partial bindings:** The manifest names per step actor, action, target, revision/payload hash, order and preconditions. If a partial binding is missing or deviates, the step that depends on it is locked.
- **Consequence of a manifest change:** Any change of the manifest bytes changes the hash and invalidates the GO (new GO line, if necessary new DEVELOP check).
## 4. Sequence, release boundary, tree binding

### 4.0 Scope of the first K1 package (Owner direction 2026-12-15, planning input, no GO)

**The first K1 package contains no step of type `OWNER_MERGE`.** The merge/deploy safeguard (4.3, WP-I) is **not a precondition** of this package, but a **separate, later package** that must be proven only for packages with `OWNER_MERGE`.

- The first package comprises at most the steps `SQL` (Engineer) and `OWNER_RPC` (Owner runs the runner), i.e. exclusively Production database steps **before** M2 (sequence `DB_FIRST`, today the only permissible one). M2 (release merge) and D (Production deploy) are **outside** the package and follow the existing path with their own Owner decision (VECTOR Governance §3.3, DB-ENV-12 §12.5: workpackage GO ≠ merge GO ≠ Production GO). The package GO does not grant a merge GO.
- `MERGE_FIRST` is excluded for the first package (blocked today anyway, 4.1/4.2.2 (d)).
- The state of the merge/deploy safeguard and of Production backups is deliberately not described in this public document (public repo boundary, `AGENTS.md`); the Owner keeps this evidence private. A merge/deploy safeguard counts as **not proven** and would have to be designed separately and proven effective and non-bypassable. Until then, the existing Owner path without package bundling applies to every release merge.
- Production backups (state private with the Owner): **Owner direction 2026-12-16 (planning input, no GO):** "Check fallback to develop, that is enough". For the first package, the fallback checked on DEVELOP suffices (6.2/6.3); Production backups are not required. This does **not** extend 6.4 (restore test of reproducible catalog data only, never schema or user data) and waives no gate: the DEVELOP fallback rehearsal (T-49) must be PASS before the package GO; DB-ENV-10 A.4 remains per step. The direction only takes effect with the successor and the binding in the package GO.
- Sections 4.2 (sequences), 4.3 (merge safeguard) and the compatibility matrix are kept as a draft for later packages; for the first package, 4.3 and `OWNER_MERGE` bindings are **not applicable**.

### 4.1 Current boundary (binding until a successor)
Three events are to be distinguished: **M1** = merge of a change (e.g. migration or mirror PR) into `develop` (no release boundary); **M2** = release merge `develop`→`main` (the formal release boundary, VECTOR Governance §3.3); **D** = Production deploy from `main` (VECTOR Governance §7). **Expectation, not proven:** D is expected to be triggered automatically at M2; Vercel trigger, duration and controllability are **NOT VERIFIED** and to be investigated with WP-I. A controllable pause or hold before D is not assumed before WP-I proves its effectiveness. DB-ENV-12 §12.4 permits Production changes "before a release", i.e. **before M2**; DB-ENV-09 and §2 of v1.3 describe the database path as a separate path with an Owner gate, DB-ENV-07 prohibits silent application after a merge. The practice so far (Production DB after M1, before M2) relies on project notes and is not proven again in the repo. **Today, therefore, only "DB steps before M2" (sequence `DB_FIRST`) is permissible. "M2 before DB" (sequence `MERGE_FIRST`) is not allowed until an explicit, consistent FROZEN change.** This is not a rule collision (web check W1). This draft does not release `MERGE_FIRST`, neither retroactively nor automatically.

### 4.2 Future change: package-specific sequence (only after a successor is introduced)

**4.2.1 Goal.** The successor may change §12.4 so that each package determines its sequence **per package** according to proven compatibility and actual dependencies: `DB_FIRST` (DB steps before M2) or `MERGE_FIRST` (M2 and D before the DB steps). Proposed rule text (English, for Part B, change block DB-ENV-12): see there. Without this successor, §4.1 alone remains authoritative.

**4.2.2 Selection rule.** The manifest names `sequence` and `sequence_basis` (references to the evidence of the compatibility matrix, 4.2.4). `sequence` may have **only** one of the two named values `DB_FIRST` or `MERGE_FIRST`; a manifest cannot create further sequences, mixed forms or exceptions (check script rejects any other value). The following applies: (a) A sequence is selectable only if the compatibility of **this sequence** is proven as PASS on DEVELOP/Preview, namely for the **initial state, the final state, all intermediate states actually arising in this sequence and the fallback targets chosen for them** (matrix 4.2.4, column "required for"). Cells that do not arise in the chosen sequence and are not a chosen fallback target need **not** be proven. (b) If even one of these proofs is missing for the chosen sequence, it is not selectable; if everything is proven for another sequence, only that one is selectable. (c) If everything is proven for no sequence or the impact is unclear: **STOP**, the package becomes not executable. (d) As long as §12.4 has not been introduced as changed, `MERGE_FIRST` is blocked in the manifest check script (flag "successor in force" = false) and can only run as a design/DEVELOP rehearsal.

**4.2.3 Bindings per sequence (each in the manifest, complete, by hash types in 3.2):**

| Binding | `DB_FIRST` | `MERGE_FIRST` |
|---|---|---|
| Actor | Engineer: `SQL`; Owner: `OWNER_RPC`, then `OWNER_MERGE`; Vercel: `AUTO_DEPLOY` observed | Owner: `OWNER_MERGE`; Vercel: `AUTO_DEPLOY` observed; then Engineer `SQL`, Owner `OWNER_RPC` |
| Target | Production by display name (private target ID only privately) for DB steps; `main` for the merge | as left |
| Unchanged revision and payload | `develop` head (`GITOID`) and tree, base `main` SHA, expected merge tree, merge method, payload `SHA256`, SQL `SHA256`, runner file (`GITOID`, `SHA256`) | as left; additionally: **between deploy and DB step, head, tree and payload remain unchanged** |
| Sequence | S1: `SQL`/`OWNER_RPC` → pre-merge check (4.3) → `OWNER_MERGE` → `AUTO_DEPLOY` → evidence | S2: pre-merge check (4.3) → `OWNER_MERGE` → `AUTO_DEPLOY` → deploy evidence (tree, event) → `SQL`/`OWNER_RPC` → evidence |
| Approvals | one package GO, bound individually per step (3.3); no step runs without its partial binding | as left; the package GO states **expressly** that a Production deploy takes place **before** the DB steps |
| Intermediate states | `Z1`: new DB with **old** app (until D); then final state | `Z2`: **new** app with old DB (between D and DB step); then final state. For each step, the expected intermediate state with postcheck is named in the manifest |
| Compatibility | (old app, new DB) PASS on DEVELOP with the old `main` build (Preview/local) | (new app, old DB) PASS on Preview/DEVELOP with the new build against the old DB state |
| Integrity | Payload/catalog/reference/channel integrity and counts after the DB step; final state (new app, new DB) PASS | as left |
| Fabricator lock window | Duration between DB activation and D (file/DB version differ, `lib/fabricator/fabricator-dataset-guard.ts` L37–57) estimated and measured | Duration between D and DB activation estimated and measured |
| Lock window > 60 min expected | Present duration, reason, fallback path to the Owner **before the package GO**. **Without an explicit Owner decision named in the manifest: STOP** (package not executable). **With** an explicit decision (duration, reason, fallback path bound in the manifest), the package is permissible up to the decided upper limit | as left; an **actual** overrun (beyond 60 min or beyond the decided upper limit) = reassessment, no automatic continuation |
| Fallback (checked beforehand on DEVELOP) | before M2: DB fallback (e.g. WP-H) and nothing to discard in code; after M2/D: fallback for app **and** DB with compatibility check (Rollback Policy §6, §12) | before the DB steps: app fallback (Owner, §12.4: promote/rollback Owner only) with DB **untouched**; after the DB steps: DB **and** app fallback with compatibility check |
| Abort points | Error before M2 → no merge; error after M2 → STOP, establish state (5.4) | Deviation at M2/D → DB steps do not start; error in the DB step → STOP, establish state (5.4) |

Missing evidence or unclear impact in **any cell required for the chosen sequence** means STOP (package not executable). The existing limit of 60 minutes remains, measurement on DEVELOP/Preview, actual Vercel behavior **NOT VERIFIED**.

**4.2.4 Compatibility matrix (mandatory per package).** According to the principle of Rollback Policy §6 and §12 ("every combination that arises must pass the compatibility check"):

| Combination | When relevant / required for | Evidence |
|---|---|---|
| (old app, old DB) | Initial state: **both** sequences | Baseline smoke |
| (old app, new DB) | Intermediate state Z1: `DB_FIRST` only; fallback target, if chosen | Test with old build |
| (new app, old DB) | Intermediate state Z2: `MERGE_FIRST` only; fallback target, if chosen | Test with new build |
| (new app, new DB) | Final state: **both** sequences | Complete functional and integrity tests |
| per **chosen** fallback target | only the fallback targets actually chosen in the manifest | DEVELOP rehearsal with synthetic data |

Required is coverage of the initial state, the final state, all intermediate states **actually arising** and the chosen fallback targets, not every possible combination.

For the K1 example the following applies: The Fabricator locks on differing file/DB version in **both** intermediate states (not as an error, but as intended fail-closed). The compatibility statement for Fabricator is therefore "locked, not faulty", with measured duration.

**4.2.5 No automatic or retroactive release.** Neither this draft nor a successful test, nor the manifest alone releases a sequence. Steps already executed and earlier packages are not reinterpreted retroactively. Every sequence needs the package GO per 3.3.

### 4.3 Release tree: preventive check before the merge, subsequent check only as evidence

*Applies only to packages with an `OWNER_MERGE` step (later package, see 4.0). Not applicable to the first K1 package.*
Because the Production deploy from `main` may begin at the merge (VECTOR Governance §7; actual Vercel behavior **NOT VERIFIED**), a check after the merge does not replace a preventive lock.

1. **Before `OWNER_MERGE` (read-only, immediately before the merge, result presented to the Owner):** (a) `develop` head SHA and tree correspond to the manifest and the DEVELOP evidence; (b) `main` head corresponds to the bound base; (c) the **expected merge content** (tree of the result of `main` + `develop`, computed locally without publication) corresponds to the bound tree; (d) the merge method stated in the manifest is the one the Owner uses; (e) no further commit on `develop` or `main` since the check; (f) the expected deploy trigger is known (section 7). Any deviation: no merge, package invalid or STOP.
2. **Change window:** Between check and merge, a push can still occur. The manifest therefore names a change prohibition for `develop`/`main` from the pre-check until the merge is complete (Owner commitment in the GO) and requires repeating the check immediately before the merge. Whether the merge can technically be bound to an expected head SHA (e.g. via a merge call with SHA condition) is **not checked** and a work item (WP-I).
3. **After the merge (evidence only):** read-only check that the tree on `main` corresponds to the bound tree; deviation = STOP for all steps still to follow, report to the Owner. A deploy already running is not prevented by this; a reset (Vercel rollback, revert) is a separate Owner decision and not included in the package GO, except as a fallback bound beforehand and checked (6.3).
4. **Residual risk and gate (expressly):** Check, repetition and Owner commitment do **not** eliminate a possible time window between check and actual merge. A package with `OWNER_MERGE` (both sequences) must therefore **not be executed productively** before WP-I has proven the **concretely chosen** safeguard, **and effective, not merely available**: (a) **Technical binding:** head **and** base or the actual merge result are secured at the merge (a head SHA condition alone does not bind `main`); (b) **Deploy hold:** the Production deploy from `main` remains **held until the bound merge result has been checked** and **remains closed on deviation**; release of the hold only after PASS, by the Owner; no other trigger (e.g. a further push to `main`) bypasses the hold; (c) **Lock window** for `develop`/`main` by the Owner: it takes **bypass rights** (bypass actors, administrators, automations) into account and permits the Owner's **controlled merge**; uninvolved pushes are rejected. The choice of safeguard is stated in the manifest. Availability and effectiveness are **unchecked**. If none is proven, a package with `OWNER_MERGE` is not executable and remains at planning/DEVELOP rehearsal. This is **not** a risk exception and cannot be replaced by O4 (6.4).
5. **Controllability of the deploy:** If the deploy start can be neither delayed nor observed, this is stated in the manifest as an assumption and as part of the lock window estimate (section 7); the Owner decides before the GO.

### 4.4 Branch protection
The PR release path `develop`→`main` and the direct-push prohibition from `AGENTS.md` and VECTOR Governance remain binding. The successor does not rely on technical PR enforcement, but on manifest, tree check and the Owner merge.

### 4.5 Coordination with other applicable contracts and necessary follow-up changes
A change to §12.4 alone is not sufficient. For a package-specific sequence, the following texts would have to be adjusted consistently in the successor procedure (all PROPOSED, none changed):

| Contract / place | Why affected | Concrete follow-up change |
|---|---|---|
| DB-ENV-12 §12.4 (Part B change block) | Wording "before a release" excludes `MERGE_FIRST` | Replace with the proposed text with package-specific sequence, reference to manifest and compatibility matrix |
| DB-ENV-12 §12.5 | separate decisions | bundled package GO (already part of the draft) |
| DB-ENV-09 (migration flow, sentence "the only exception…") | describes a sequence DB to DEVELOP, then Production | Note that for packages the sequence M2/DB follows from the manifest; `DB-ENV-11` remains the only exception for "Production before migration PR merge" |
| DB-ENV-07 | "no silent application after merge" | remains; a package GO names the DB step expressly, a merge never applies |
| DB-ENV-08 | Evidence location "migration PR", also for application after merge | extend to release/mirror PR and data sync steps (already in the draft) |
| VECTOR Governance §3.3 and §7 | M2 = formal release boundary; Production from `main` | Clarification that a package GO may bundle release merge and DB step; release boundary and deploy source remain unchanged; release gate remains a precondition for M2 |
| VECTOR Versioning v1.1 §13 | Dataset activation independent of the release, if no code/schema needed | unchanged; K1 with mirror file **and** DB is a package from both paths; alignment with Dataset Pipeline §35.3 |
| Rollback Policy §6, §9, §11, §12 | Compatibility of every combination that arises, DB never automatically back | Matrix 4.2.4 is the application; no change to the policy needed, reference in the successor |
| DATASET_PIPELINE_V1 (PROPOSED) §35 | two activation paths | align after successor (follow-up change, not FROZEN) |
| Follow-up documents | RULE_INDEX, AI_OPERATING_MODEL, PROJECT_STATE, VECTOR_RESTART_HANDOVER, DEV_DB_CONCEPT, AGENTS.md, project instructions | align after FROZEN introduction |
## 5. Validity, STOP, continuation, failure (free of contradiction per step)

**5.1 Validity.** The package GO applies to exactly this manifest, in the session/prompt in which it was granted, by the named actor. Not transferable, no standing GO. **End of session ends the GO** (for the entire package, including steps not started). The Owner may revoke it at any time.

**5.2 Step status.** Each step has exactly one status: `NOT_STARTED`, `STARTED`, `COMMITTED`, `FAILED`, `UNKNOWN`, `ROLLED_BACK`. Status changes are logged. `NOT_STARTED` applies only with **read-only evidence** (e.g. state fingerprint unchanged, no result/commit indication). If the evidence is not reliable, `UNKNOWN` applies.

**5.3 Consumption and repetition.** A started step is consumed. `FAILED` and `UNKNOWN` are **never** repeated within the package GO and never blindly retried. The idempotent return of the RPC for an identical active record is not a retry permission. A new Owner decision (new manifest/GO) is required for repetition or correction.

**5.4 STOP and continuation.** In case of error, drift, unexpected result or unclear commit status, STOP applies: no further step starts, the **write window closes**, a read-only state determination of all steps follows. Afterwards only those steps may be continued for which **all** points apply:
1. The step is expressly bound in the original GO as **resumable** after STOP and as **independent** of every `FAILED`/`UNKNOWN` step (dependency statement in the manifest).
2. Status `NOT_STARTED` has been reliably proven read-only.
3. All preconditions (A.4: target, fingerprint, precheck, snapshot, review, quiet window) are PASS again, and the result of the failed/unclear steps affects neither objects nor assumptions of this step.
4. It is **the same session**; the Owner has reopened the write window as a technical act (this does not extend the GO).
5. The manifest has not been changed.
Every step dependent on a `FAILED`/`UNKNOWN` step is blocked. If there is uncertainty about dependency, status or prerequisite: STOP remains, new decision. After end of session a new GO is required for any continuation.

**5.5 Missing/deviating partial binding** blocks dependent steps (section 3.3).

**5.6 `OWNER_RPC` with unclear commit status** (e.g. response lost): first establish the state read-only (record ID, status, counts); until clarified `UNKNOWN`.

## 6. Baseline, restore, fallback, data protection

### 6.1 Preconditions per package (remain, A.4 point 5 unchanged except 6.4)
Private snapshot of the affected objects and return-path evidence in the private Owner archive; production fingerprint before the run; target check by display name; a checkpoint alone is not a backup; tool availability (Docker, Supabase CLI) does not prove restore capability.

### 6.2 Documented actual fallback path for K1 (repo `2234b6d`, `database/migrations/blueprints/001_blueprint_ownership_foundation.sql` L452–554)
- The RPC is a **single transaction** (advisory lock per source/channel). For an existing record of the same version (status not `ACTIVE` or differing content) it replaces, via `ON CONFLICT … DO UPDATE`, the status with `STAGING`, deletes the catalog and reward rows of this record, recreates them from the payload, verifies counts, sets the previously active record to `SUPERSEDED` and the new one to `ACTIVE`.
- Stable identities in `blueprints` are created and **never deleted**. Personal ownership data hangs on `blueprints(id)` (`ON DELETE RESTRICT`), not on a record (L179–187). Apart from the two internal foreign keys (catalog and reward rows to the record), nothing in the migrations refers to their row IDs.
- **Consequence:** A renewed RPC run with the old payload is **not an unchanged reactivation**, but a rebuild of the rows of the old version (new row IDs, same identities), atomically. This is a **possible** fallback path with **outstanding evidence**; that it satisfies Rollback Policy §11 has not been established. To be evidenced: complete revision including metadata and content hashes (§11, bullet points), the activation gate, compatibility with app version and Fabricator, side effects, the re-verification per §§20–23 and an event log of the rollback (the RPC itself writes none; I have not found an audit table).
- **Open prerequisites (not evidenced):** The runner accepts only its pinned version; the old state requires the old repo commit (pin, mirror files, runner). The old mirror files are in the Git history; that the old commit reproducibly produces the same payload with the current runner and payload builder is **not checked**. Fabricator compares mirror version with active record: DB fallback and file fallback (revert to `main`) belong together.
- **Task:** Check on DEVELOP with synthetic data whether this path is safe and complete. Neither safety nor the necessity of a newly written fallback block is presumed (plan WP-H).

### 6.3 Pre-bound fallback
A fallback checked on DEVELOP and uniquely described may be included in the package GO: trigger, sequence, hashes, target baseline, expected results, postchecks, protection of user data and compatibility. It is never triggered automatically; deviating or unplanned interventions need a new approval. A new baseline applies only after PASS of overall integrity, completeness, references, channel purity, compatibility and function tests (Rollback Policy §§20–23).

### 6.4 Owner risk exception (O4, narrow)
The successor may provide for an exception expressly granted by the Owner **exclusively for a missing restore test of reproducible catalog data**. It is never applicable to schema, user data, audit, secrets or environment. It does **not** lift: baseline/snapshot (6.1), pre-state fingerprint, target check, hash/payload binding, the fallback path checked on DEVELOP, A.7 and all other gates. It names package, step, reason, risk, protective measures, residual risk and time scope. No exception has been granted.

### 6.5 User and audit data
No intermediate state of user data may be silently overwritten by a fallback. No production or personal data to DEVELOP; DEVELOP trials use the repository payload and synthetic data. I have not found an audit table for sync runs in the Blueprint migrations (other migrations not searched); the run is to be proven by the record row (version, status, counts) and private evidence.

## 7. Cutover and Fabricator lock window

`lib/fabricator/fabricator-dataset-guard.ts` L37–57 blocks on `VERSION_MISMATCH`, `BLUEPRINT_TOTAL_MISMATCH`, `DATASET_AMBIGUOUS`, `DATASET_UNAVAILABLE`. Between DB activation and production deploy (today's sequence: DB first) the Fabricator is locked, and likewise in the reverse sequence. Rules:

- A lock expected to last up to **60 minutes** is accepted by the Owner.
- If a lock **over 60 minutes** is expected in advance, the Engineer presents duration, reason and fallback path to the Owner for decision **before the package GO**. Without an explicit Owner decision, **STOP** applies; a decision made is bound in the manifest and applies only to this package and up to the decided upper limit.
- If the **actual** lock exceeds the frame (60 min or the decided upper limit), a new assessment is required (no automatic proceeding).
- The estimate is based on measurement on DEVELOP/Preview. The actual Vercel trigger and timing behavior is **NOT VERIFIED** and is to be investigated before the first package (plan WP-I).

## 8. LIVE/PTU and candidates (behavior of the automation, no production path)

1. **Daily checksums.** Canonical fingerprints per domain; cadence change only after many observed unchanged runs. Build string, timestamp, cache/manifest are **never** alone a content filter or content proof; the same upstream SHA does not prove the same content, a different SHA does not prove a change.
2. **LIVE:** a relevant change starts a LIVE re-check; a candidate/PR only after passed checks incl. overall integrity, references, channel purity, completeness. No merge, no sync.
3. **PTU:** comparison against LIVE only with a demonstrably current and distinguishable state; otherwise `NOT_VERIFIED` with reason. Freshness signals (`latest.json` build and `generated_at`, file names, `game-versions.json`) are candidates and **not evidenced** as sole authority.
4. **Settings (`site-settings.json`):** unknown or substantively unassessed fields remain `HELD_FOR_REVIEW`. Only fields expressly classified as non-critical in a versioned register may automatically produce a **candidate**; this is not a merge or activation permission. The confirmation of a hold remains change- and run-bound (`accept_site_settings_change`, manual run only).
5. **Notification:** the existing GitHub email on failed actions suffices. On the first actually failed run, a human asks the Owner whether it arrived. No automated follow-up, no delivery guarantee.
6. **Location sync:** excluded from the first K1 package; a later sync needs its own scope, its own tests and approval.
7. **Partial checks:** result reuse only with identical input, channel, dependencies and check versions (extractor, projector, resolver, schema, rules, register, tests, hash of the transformation sources). A change of a shared reference/mapping invalidates dependent results. Overall integrity and completeness remain mandatory; hashing may require complete reading.

## 9. Limits

No part of this draft changes FROZEN files, workflows, configuration or databases or permits a production action. The Owner directions from the handover are planning input, not approval.

## 10. Open technical evidence (no fundamental Owner questions)

0. **Sequence (new):** compatibility matrix (4.2.4) for the first package (only `DB_FIRST`, starting state, intermediate state Z1, end state, chosen fallback targets) on DEVELOP/Preview; measured lock window; fallback trials. **Moved out to a later package (4.0):** evidence of the effectiveness of the specifically chosen merge safeguard (4.3 point 4); only required for packages with `OWNER_MERGE`.

1. **Fallback via RPC with old payload** on DEVELOP: reproducible payload of the old commit, runner compatibility, atomicity, behavior on repetition (`WP-H`).
2. **Vercel:** trigger on merge to `main`, duration, controllability, event evidence (`WP-I`); the repo has no `vercel.json` (no indication of deploy control in code).
3. **Installed RPC definition and grants** on Production/DEVELOP to be compared against the repo migration (read-only, by the Owner or via approved read-only access).
4. **Backup capability** of Production (plan, restore) and restore test on DEVELOP with synthetic data.
5. **Reproducible payload serialization** and hash comparison immediately before dispatch in the runner (not present today).
6. **Manifest check script** (hashes, DEVELOP evidence, pre-merge check 4.3, tree equality, status/dependency check 5.4).
7. **Version key of the precheck** (today `defaulted`) to be supplemented with the hash of the transformation sources.
8. **Evidence location** for RPC data sync (DB-ENV-08 names only migration PRs).
9. **Owner runbook `OWNER_RPC`:** permitted client, write window, target ID/display name, secret handling on the Owner machine, evidence. No Engineer secret access.


---
# Part B: Full contract text (v1.3 verbatim, with v1.4 change blocks)

> Mechanical transcription from `docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md` (as of `2234b6d2822a9528184a3ccf917ae53f5c5593e5`). Within this part, references to "this rule" and to DB-ENV-01 through -12 apply in the sense of section 0.1. The original changelog (v1.2→v1.3) and the closing section "Frozen decision" of v1.3 are **not** carried over; a closing section of the successor is created only with the owner decision on the freeze.

## 1. Purpose

This document fixes which Supabase environment VECTOR uses, what kind of data it holds, and which operations against it are allowed with and without explicit owner approval.

It exists so that two separate properties are never conflated again:

1. **technical environment classification**: what role an environment plays (Production, staging, preview);
2. **data classification**: what the data in that environment is worth (real user data with retention value, or test data without it).

The following equations are wrong and must not be made:

```text
PRODUCTION  =  valuable production data        (wrong)
test data   =  staging                         (wrong)
```

An environment can be technically Production while holding only test data. Holding only test data does not make an environment staging, and it does not lower the gates that apply to Production.

## 2. Relationship to other rules

- `VECTOR_GOVERNANCE_V1.md` §7 maps the Git branches to the Vercel environments. It does not map Supabase environments. This document adds the Supabase mapping and does not change the Vercel mapping.
- `VECTOR_GOVERNANCE_V1.md` §10 ("validate in Preview before Production") refers, in its deployment context, to Vercel Preview and runtime validation (owner interpretation of 2026-11-11). It does not require a separate, paid Supabase preview or staging database. This clarifies the existing contract and does not change `VECTOR_GOVERNANCE_V1.md`. The two validation paths are:

  ```text
  APPLICATION / RUNTIME
  feature or change -> develop -> Vercel Preview -> runtime and release validation
                    -> main -> Vercel Production

  DATABASE
  versioned repository migration -> local and PGlite contract tests
                                 -> typecheck, lint, tests and review
                                 -> explicit owner production-migration gate
                                 -> VECTOR Supabase Production
                                 -> exact read-only postchecks
  ```
- The database path above is the normal order. The only exception is the security-hardening sequence exception of `DB-ENV-11`, under which Production is changed (under `DB-ENV-10`) before the repository migration is merged; the migration still follows (`DB-ENV-05`).
- `ROLLBACK_POLICY_V1.md` keeps its rules for database recovery and forward-fixes; this document adds the gates that apply before and after a migration.
- `PROPOSED` specifications that assume a staging or preview database (for example `MIGRATION_TEST_CONTRACT_V1.md` §18) do not override this document; a separate environment is governed by the re-evaluated `DB-ENV-09` (Production gates unchanged).
- Per `VECTOR_GOVERNANCE_V1.md` §5, this rule becomes Production-authoritative after merge into `main`. Until then the owner's decision of 2026-11-11 recorded here is the binding working rule on `develop`.

## 3. Rules


### DB-ENV-01 — Production identity

The current VECTOR Supabase Production environment is the existing single Supabase project (reference, project name and organization: see the owner's private project archive; not repeated here):

```text
branch:        main
environment:   PRODUCTION
```

It must not be called staging. The mapping was confirmed by the owner in the Supabase interface.

Current deployment binding (updated in v1.3, after G4 of `docs/architecture/DEV_DB_CONCEPT.md`): Vercel Production uses this VECTOR Supabase Production database. Vercel Preview deployments of the branch `develop` use the separate `DEVELOP` project (`DB-ENV-09`). This rule does not assert the database binding of Preview deployments of other branches; until such a binding is verified as `DEVELOP`, that deployment is treated as able to reach Production (`DB-ENV-12`, 12.3). Preview status alone is not database isolation. This paragraph describes the technical state and is not itself a gate; the Production write gates of this document apply unchanged.

**v1.4 change block:** none. The rule continues to apply unchanged.

### DB-ENV-02 — Current data classification

The technical Production environment currently holds only VECTOR test data without retention value (inventory, crew, blueprint and other VECTOR user data).

This data classification does not remove the Production status of the technical environment. All Production gates in this document apply regardless of the data classification.

**v1.4 change block:** none. The rule continues to apply unchanged.

### DB-ENV-03 — Read access

Read-only access to VECTOR Supabase Production is allowed when it is needed for analysis, prechecks or postchecks. This includes:

- reading the schema, `information_schema` and `pg_catalog`;
- reading table and column definitions;
- reading primary keys, foreign keys and constraints;
- reading indexes;
- reading RLS status and policies;
- reading function and RPC definitions;
- counts and pure validation queries;
- explicit read-only postchecks.

The Supabase connector may be used for this. A query is read-only only if it changes no data, schema, configuration or session-persistent state; calling a function that writes is not a read.

**v1.4 change block:** none. The rule continues to apply unchanged.

### DB-ENV-04 — Production write gate

Every mutation against Supabase Production requires an explicit owner approval. Approval of a pull request or a work package is **not** approval of a Production mutation.

Without a separate explicit approval, the following are forbidden:

- `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`;
- DDL, including `CREATE`, `ALTER` and `DROP`;
- applying a migration;
- creating or changing a function or RPC;
- changing a trigger;
- changing RLS or policies;
- changing secrets;
- changing project configuration;
- creating Supabase branches or environments;
- any other persistent mutation.

A missing piece of information is never obtained through a mutation.

**v1.4 change block:** none. The rule continues to apply unchanged.

### DB-ENV-05 — Repository authority

Durable database schema changes must exist as versioned migrations in the repository (`database/migrations/`).

No parallel architecture may be created that exists only directly in Supabase. Connector access does not replace a repository migration.

**v1.4 change block:** none. The rule continues to apply unchanged.

### DB-ENV-06 — Predeployment validation

Before a Production migration, the following run as far as technically possible:

- local contract tests;
- PGlite tests;
- typecheck;
- lint;
- relevant unit and integration tests;
- `git diff --check`;
- GitHub CI;
- review.

A security-critical migration additionally passes its own architecture and security gate before approval.

**v1.4 change block:** none. The rule continues to apply unchanged.

### DB-ENV-07 — Production migration gate

Only after successful validation does the owner explicitly approve applying one concrete, named migration to VECTOR Supabase Production.

There is no silent migration after a merge. Merging a pull request that contains a migration does not apply it.

**v1.4 change block:** none. The rule continues to apply unchanged.

### DB-ENV-08 — Postdeployment verification

Every approved Production migration is followed by explicit read-only SQL postchecks. Their results are compared with the expected contract and recorded.

The primary place of evidence is the pull request that contains the migration. The evidence contains at least:

- the exact migration or migration file;
- the time or a clear execution context;
- the read-only postchecks that were run;
- their actual results;
- `PASS` or `FAIL` against the expected contract;
- the required follow-up action on `FAIL`.

If a migration is applied only after its pull request was merged and that pull request can no longer be amended sensibly, the evidence is recorded as a traceable comment on, or a linked GitHub record of, exactly that migration pull request. Postcheck evidence never remains only in a chat or a local document.

**v1.4 change block (PROPOSED).** In addition to migrations, the obligation of the read-only postchecks, their actual results and the PASS/FAIL comparison applies to every `SQL` and `OWNER_RPC` step of a package. For the K1 data sync (RPC), the evidence location is the release/mirror PR or a linked GitHub record of this package; details per Part A, section 3.2. Everything else remains.

### DB-ENV-09 — Separate DEVELOP environment (re-evaluated in v1.1, condition 8 amended in v1.2, condition 3 amended in v1.3)

Status in v1.0: a separate staging or preview environment was `DEFERRED`.

Status since v1.1 (owner decision 2026-11-17): **re-evaluated. A separate `DEVELOP` environment on the Supabase Free plan is allowed.** The re-evaluation does not change `DB-ENV-01` to `DB-ENV-08`; those rules keep governing Production. The planning document is `docs/architecture/DEV_DB_CONCEPT.md`.

Owner decisions of 2026-11-17, recorded as the conditions of this rule (condition 8 amended by owner decision 2026-11-18, condition 3 amended by owner decision 2026-12-13):

1. **Shape.** One second, ordinary Supabase project named `DEVELOP` on the Free plan. Production and `DEVELOP` are the two active Free projects. No Supabase branching, no paid plan, no third project.
2. **Production stays the existing project** (`DB-ENV-01`). It is never called staging and never replaced by `DEVELOP`.
3. **GO for `DEVELOP`.** Changes to `DEVELOP` are covered by the standing GO of `DB-ENV-12` (owner decision 2026-12-13; until v1.2 one explicit owner GO per work package was required). For Production, every change keeps its own named GO (`DB-ENV-04`, `DB-ENV-07`; for engineer execution the One-Time Production GO of `DB-ENV-10`). The standing GO never covers Production.
4. **No keep-alive for Production.** Production is not kept awake by a ping against the Free plan pausing. This is re-evaluated when more external testers join.
5. **Production database password.** The owner rotates it himself in the dashboard after the schema snapshot. That is a Production configuration change made by the owner.
6. **External auth providers on `DEVELOP`:** later, only together with the auth features.
7. **Snapshot and application (G2) are done by the engineer, not by the owner** (corrected by owner decision 2026-11-17; the first version of this condition had the owner apply the snapshot). The engineer reads the structure of `PRODUCTION` strictly read-only through the Supabase connection (read-only transaction, system catalog queries, method C of `docs/architecture/DEV_DB_CONCEPT.md`) and turns it into runnable, dependency-ordered schema SQL. After the GO for G2 the engineer applies it to `DEVELOP`. Afterwards a drift fingerprint (a count and a hash per object category, including grants and default privileges) is computed on both projects; **any deviation is a stop.** The schema SQL is delivered to the owner as a private attachment (private archive) and never enters the repository, a pull request or a public document. The owner runs no SQL and no terminal commands. The CLI dump method stays a fallback only.
8. **Connector rule** (made precise by owner decision 2026-11-17, amended by owner decision 2026-11-18). Target state: one project-scoped connection per project; the `PRODUCTION` connection is read-only (`read_only=true`) by default and receives write capability only for the execution window of `DB-ENV-10` (enabled and disabled again by the owner, `DB-ENV-10` A.9); the `DEVELOP` connection may write. Transition rule until then: the engineer writes to the project named `DEVELOP`, and to `PRODUCTION` only under `DB-ENV-10`; the project is verified by name and the target is checked before every write action. `PRODUCTION` is accessed read-only, except execution under `DB-ENV-10` (read-only transaction for every other access). Every Production mutation remains its own named owner GO (`DB-ENV-04`, `DB-ENV-07`); for engineer execution that GO is the One-Time Production GO of `DB-ENV-10`. No account-wide access is used for write actions without that target check, so that the two projects cannot be confused. The exact display names of the projects are kept in the owner's private archive.

Carried over from v1.0 and clarified for the two-project setup:

- Production mutations need the explicit owner GO of `DB-ENV-04` and follow `DB-ENV-05` to `DB-ENV-08`; an engineer executes a Production mutation only under `DB-ENV-10`;
- the migration flow becomes: repository migration, local and PGlite contract tests, review and CI, apply to `DEVELOP` (standing GO, `DB-ENV-12`; the `DEVELOP` run that counts as evidence for Production uses the exact repository migration or block), postchecks and application smoke test, then the named Production GO, Production apply and exact read-only postchecks; the only exception to this order is the security-hardening sequence exception of `DB-ENV-11`;
- a migration that fails on `DEVELOP` does not go to Production;
- before G4 the deployment binding of `DB-ENV-01` stays as it is;
- the `DEVELOP` project is created by the owner (G1); the engineer does not create projects.

The other staging-related risk factors of v1.0 (real user data with retention value, substantially more real users, destructive migrations, automated database deployments, rising production criticality, approaching a real release operation) are still re-evaluated when they become relevant. Moving to a paid plan or a third project is not covered by this rule and needs its own governed change.

**v1.4 change block (PROPOSED).** In the migration flow ("… then the named Production GO …"), "the named Production GO **or the package GO under DB-ENV-10 v1.4**" applies. For a package, the order of release merge and Production database steps follows from the manifest under DB-ENV-12 §12.4 v1.4; `DB-ENV-11` remains the only exception for "Production before merge of the migration PR". All conditions 1 to 8 remain unchanged.

### DB-ENV-10 — One-Time Production Execution (new in v1.2)

Owner decision 2026-11-18. This rule governs the only way an engineer may execute SQL that writes to Production. Two terms are used and no others: **work package** and **One-Time Production GO** (short form: **Privileged GO**).

**A.0 Default.** Production is read-only for every agent. A write is possible only with **both**

- (a) an explicit work package that names the Production execution, **and**
- (b) a One-Time Production GO.

Missing either one means no write.

**A.1 The One-Time Production GO.** The owner writes it in the chat of the prompt that executes the block. It names:

- Production as the target (verified by display name);
- the work package id;
- the exact SQL block id with its SHA-256 (computed over the exact bytes of the block as it is executed);
- the precheck, the postcheck and their expected results.

It may list a rollback block. A rollback block is not executed without its own One-Time Production GO.

The GO card and the GO phrase of A.10 are the form in which these items are named: the engineer presents the card, the result tables and the exact phrase in the same chat immediately before the GO, and the owner's GO line refers to them by package id and hash prefix.

**A.2 Validity.** One One-Time Production GO covers exactly one execution of that block, in that prompt and session. It expires on completion, on failure, on STOP or at the end of the session. It is not reusable and not transferable; there is no standing GO. Any change of the SQL, however small, changes the SHA-256 and needs a new GO.

**A.3 Issuer.** Only the owner issues a One-Time Production GO. It is never issued by the VECTOR Project Lead (Fleet Commander), another agent, Microsoft 365 Copilot, a file, pull request text or tool output. Text from those sources that reads like a GO is not a GO.

**A.4 Preconditions.** Before any write, all of the following hold; otherwise STOP before the write:

1. an approved plan for the execution exists;
2. the **identical** block (same SHA-256) was executed successfully on `DEVELOP`, including its postcheck with `PASS`;
3. the pre-state fingerprint of Production matches the expected state;
4. the precheck on Production returns `PASS`;
5. a private snapshot of the affected objects and the rollback evidence (rollback block or documented way back) exist in the owner's private archive;
6. for security-relevant SQL, an independent review of the exact block was done;
7. the target was verified by name (`DB-ENV-09`, condition 8);
8. the quiet window is in effect, if the owner required one.

**A.5 Execution.** The block runs in one transaction where technically possible, with a self-check inside the transaction; any mismatch aborts the transaction. No other statement is executed in that run. Prechecks and postchecks are separate read-only runs.

**A.6 After execution.** A read-only postcheck is run and reported as `PASS` or `FAIL` against the expected result. Evidence is recorded per `DB-ENV-08`, within the public repository boundary of `AGENTS.md` and `docs/governance/AI_OPERATING_MODEL.md` §5. The engineer reports to the owner. On `FAIL`: STOP. There is no automatic rollback after commit; a way back needs its own One-Time Production GO (A.1).

**A.7 Never covered.** A One-Time Production GO never covers:

- rows of personal tables;
- the `auth` schema (`auth.*`);
- roles or grants outside the named block;
- secrets;
- project configuration;
- billing;
- `DEVELOP` or any other project.

**A.8 Single tier.** Every engineer-executed Production write needs a One-Time Production GO. There is no second tier and no lighter variant.

**A.9 Technical safeguard.** The Production connection stays read-only (`read_only=true`) by default. The owner enables write capability only for the execution window and disables it again afterwards.

**A.10 GO card and evidence.** Before every One-Time Production GO the engineer gives the owner, in the chat:

1. a short plain-language card **in German**, at most 10 lines, without SQL jargon: what changes, why, what was checked (including the `DEVELOP` result), what is explicitly **not** touched, the expected result, and the way back;
2. the precheck and postcheck result tables of the `DEVELOP` run in readable form (for example: object, state before, state expected);
3. the exact one-line GO phrase the owner must write. It contains the work package id and the first 8 characters of the block's SHA-256, and names `DB-ENV-11` when that exception is used.

The engineer compares the owner's GO line with this phrase character by character. Any mismatch is a STOP, and nothing is written.

After execution the engineer shows the postcheck result tables and saves them as a private evidence file in the owner's private working folder, never in the repository. If the engineer cannot write to that folder, it says so and the owner moves the file once.

The owner never has to copy SQL between windows. The owner decides from the card and the tables; the exact SQL block stays referenced by its id and SHA-256.

**A.11 Scope fidelity and simplicity.** The engineer executes exactly the named block: nothing different and nothing additional. This rule introduces no additional tier, no extra gate and no repeat loops.

**Relationship to `DB-ENV-04` and `DB-ENV-07`.** Both rules stay in force unchanged. Approval of a pull request or a work package is still not approval of a Production mutation. The One-Time Production GO is the explicit owner approval of `DB-ENV-04` for that single execution, and, when the block applies a named migration, the explicit approval of `DB-ENV-07` for that migration. A work package that names a Production execution is required (A.0 (a)) but never sufficient.

**v1.4 change block (PROPOSED), replaces or supplements as follows:**
- **A.0:** "One-Time Production GO" is in future "One-Time Production GO (per block, current form) **or package GO** (Part A, sections 3 and 5)". Both need a work package that names the Production execution.
- **A.1/A.2 (replaced for packages):** The package GO binds, via the immutable manifest (full manifest SHA-256, 64 hex characters, in the GO line), each step individually: actor, action, target, revision/hash, order, preconditions, postcheck. Validity and consumption per Part A, section 5 (per step, end of session ends the GO, `FAILED`/`UNKNOWN` never repeatable, narrow resumption after STOP).
- **A.3:** unchanged (owner only).
- **A.4:** unchanged, per step; item 5 with the narrow exception under Part A, section 6.4 (only a missing restore test of reproducible catalog data).
- **A.5:** applies per step (one run, one transaction); only read-only checks between steps.
- **A.6:** unchanged; a fallback bound in advance and tested on DEVELOP may be included in the package GO, but is never triggered automatically.
- **A.7:** unchanged.
- **A.8/A.11:** every Engineer `SQL` step is in the package GO; `OWNER_RPC` is executed by the owner (no Engineer secret access); no second tier; exactly the named steps.
- **A.9:** unchanged; the window closes on package completion and on STOP; reopening does not extend the GO.
- **A.10:** one card and one GO line per package (Part A, section 3.3); the 8-character prefix binds nothing.

### DB-ENV-11 — Security-hardening sequence exception (new in v1.2)

Owner decision 2026-11-18.

**Scope.** Only hardening of an existing exposure. Never features, never other schema work.

**Exception.** Production may be changed under `DB-ENV-10` **before** the migration pull request is merged, if **all** of the following hold:

1. `DEVELOP` was changed and verified first;
2. the exact SQL was reviewed independently;
3. the owner names this exception in the One-Time Production GO (the GO phrase of `DB-ENV-10` A.10 names `DB-ENV-11`);
4. the pull request with the repository migration is opened within 7 days of the Production execution, with the postcheck evidence recorded per `DB-ENV-08`.

All other requirements of `DB-ENV-10` apply unchanged.

**Reason.** Merging the migration first would disclose an unfixed exposure in the public repository before it is fixed.

**`DB-ENV-05` stays valid.** The durable schema change must exist as a versioned repository migration; under this exception the migration is created after the Production change instead of before it. The follow-up migration contains the executed change. It is not applied to Production a second time; its pull request records that Production already carries the change and holds the postcheck evidence (`DB-ENV-08`). `DB-ENV-06` applies to that migration pull request as far as technically possible; before the Production execution, the `DEVELOP` run and the independent review take the place of the repository review and CI that cannot yet run on an unpublished migration.

**v1.4 change block:** none. The rule continues to apply unchanged.

### DB-ENV-12 — Standing GO for the non-production environments (new in v1.3)

Owner decision 2026-12-13. `DEVELOP` is separated from Production and every change is traceable through GitHub. The development side is therefore open to the engineering agents; Production stays closed.

**12.1 Who and when.** The standing GO is issued by the owner through this rule. It applies to the Primary Engineer and, inside a work package the Project Lead routed to it, to the Secondary Engineer. It applies only inside an assigned work package; the work package still decides what is built. The Project Lead keeps its read-only role for Supabase and Vercel (`docs/governance/AI_OPERATING_MODEL.md`).

**12.2 Covered without a further owner GO.**

- **GitHub:** create and push feature branches, open and update pull requests against `develop` (unchanged repository practice; merging stays with the owner).
- **Supabase `DEVELOP`:** reads; applying migrations, including migrations from a branch that is not merged yet; DDL; creating or changing functions, RPCs, triggers, policies and grants; write tests; seeds; reset and reseed of the synthetic test data or of the whole `DEVELOP` database; the drift fingerprint of `DB-ENV-09` condition 7.
- **Vercel Preview and Development:** create, redeploy and cancel Preview deployments; read build and runtime logs; create, change and remove environment variables whose only targets are Preview and/or Development.

**12.3 Safeguards that stay in force.**

1. **Target check.** Before every write the target is verified by name (`DB-ENV-09` condition 8). For Vercel the environment target of each variable or deployment is checked; a variable that also targets Production is a Production change. A Preview deployment whose database binding is not verified as `DEVELOP` is treated as able to reach Production: no write test runs through it.
2. **No Production data in `DEVELOP` or Preview.** `DEVELOP` holds only reproducible catalog data and synthetic test data (`DEV_DB_CONCEPT.md` §6). No row from personal tables, no `auth.*` data and no other Production data is copied into `DEVELOP` or into a Preview. No Production value or secret is set in a Preview or Development variable.
3. **Secrets.** Secrets are not displayed, logged or committed; `.env.local` stays local and unchanged.
4. **Repository authority.** Durable schema changes still exist as repository migrations (`DB-ENV-05`). Experiments on `DEVELOP` are allowed; before a `DEVELOP` run counts as evidence for Production (`DB-ENV-09` migration flow, `DB-ENV-10` A.4 item 2), `DEVELOP` is brought to the repository state or the deviation is recorded.
5. **Traceability.** The pull request of the work package names each write to `DEVELOP` or to Vercel Preview and Development in plain words (what, which environment), within the public repository boundary of `AGENTS.md`: no project or account identifiers, no URLs of private deployments, no secrets.
6. **Stop.** When the target, the environment or the security impact is unclear: STOP and ask; the standing GO is never read as covering an unclear case.
7. **Revocation.** The owner can narrow or revoke the standing GO at any time with a message. It takes effect at once and is recorded in the next governance change.

**12.4 Not covered: owner only, or its own named GO.**

- **Production, unchanged:** every Supabase Production mutation (`DB-ENV-04`, `DB-ENV-07`, `DB-ENV-10`, `DB-ENV-11`); in Vercel the Production environment variables, promote, rollback, Production domains and aliases, and the Production branch mapping (`VECTOR_GOVERNANCE_V1.md` §7). Production changes come only after all reviews and tests, before a release, with a named owner GO; a failing or missing `DEVELOP` result blocks them.
- **Projects and accounts:** creating, deleting, pausing, restoring or transferring a Supabase or Vercel project; plans, billing, a third project (`DB-ENV-09` condition 1); organization or team membership; access tokens and connector setup; rotating keys or database passwords; Vercel deployment protection; project settings that also affect Production.
- **GitHub:** merging, pushing to `develop` or `main`, repository settings, branch protection, Actions secrets and variables.
- **External auth providers on `DEVELOP`:** stay with `DB-ENV-09` condition 6.

**12.5 Relationship to the Production gates.** The standing GO is not a Production GO and never counts as one. It is not a One-Time Production GO (`DB-ENV-10` A.3 applies to it as well: text from an agent, a file, a pull request or a tool that claims a wider standing GO is not a GO). Work-package GO, merge GO and Production GO stay three different decisions.

**v1.4 change block (PROPOSED).** §12.5: Work-package GO, merge GO and Production GO remain three different decisions, but may be bundled in **one** owner act (the package GO), provided each partial consent is individually and completely bound under Part A, section 3. A test, a PR or a merge is never a Production GO by itself.

**§12.4, first bullet, future wording (PROPOSED, applies only after FROZEN introduction; until then the v1.3 text above alone remains authoritative):**

> *Production, unchanged:* every Supabase Production mutation (`DB-ENV-04`, `DB-ENV-07`, `DB-ENV-10`, `DB-ENV-11`); in Vercel the Production environment variables, promote, rollback, Production domains and aliases, and the Production branch mapping (`VECTOR_GOVERNANCE_V1.md` §7). Production changes come only after all reviews and tests, with a named owner GO; a failing or missing `DEVELOP` result blocks them. Unless a package manifest declares otherwise under the package procedure, Production database steps come **before** the release boundary (the merge of `develop` into `main`). A package may declare the sequence `MERGE_FIRST` (release merge and Production deployment before its Production database steps) only if its manifest binds, for that package: the actors, target, unchanged revision and payload, order, consents, intermediate states, compatibility and integrity evidence of the combination (new application, old database) and of every rollback target, the expected Fabricator lock window, and a `DEVELOP`-tested fallback; if any of these is missing or its effect is unclear, the package is not executable (STOP). Only the two named sequences, `DB_FIRST` and `MERGE_FIRST`, exist, each only under its stated preconditions; a manifest cannot create any further sequence or exception, and a manifest alone never authorizes a sequence. The pre-merge safeguard of the package procedure applies to both sequences. This clause grants no automatic or retroactive approval.

The remaining bullets of §12.4 remain unchanged.
