# VECTOR AI Operating Model v1

- **Status:** OPERATIONAL (non-normative)
- **Version:** 1.9 (counted up from 1.8; GOV-6, owner decision 2026-12-14: GitHub Copilot becomes the platform-wide Reviewer and Governance Partner and no longer implements; 1.8: 5a: security and privacy named as two separate categories; 1.7: base commit `1e2107149255e2982f05d2451388f4b94ec10674`; GOV-5: live Git bootstrap replaces the routine evidence export, local synchronization check, private local content boundary)
- **Scope:** roles, decision authority and source-of-truth boundaries for the people and AI agents who work on VECTOR
- **Does not override:** any FROZEN specification in `docs/frozen/`, the authority order in `docs/RULE_INDEX.md`, or the Production write gates in `docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md`

## 1. Purpose

VECTOR is built by one owner together with several AI agents. This document is the repository-native, engineering-facing part of that operating model. It contains only the non-private contracts an engineering or review agent needs. The owner's private Project Lead operating contract lives outside the repository and is not repository evidence; nothing here depends on copying it. Microsoft 365 Copilot no longer holds any role in this operating model.

## 2. Roles

| Role | Held by | Primary responsibility |
|---|---|---|
| Owner | the project owner | Final decision authority. Approves work packages, merges, freezes and every Production mutation. |
| VECTOR Project Lead | Claude (Fleet Commander, Claude project VECTOR – 01 Fleet Commander) | Project leadership, architecture, concepts, governance, decision preparation, work-package definition, evidence evaluation, handoffs to engineering and review agents. |
| Primary Engineer | Claude (Claude Code engineering threads in the Project Lead's Claude project) | Code-near implementation of approved work packages: code, tests, migrations as reviewed files, documentation, pull requests. Sole implementing engineer. |
| Reviewer and Governance Partner | GitHub Copilot | Platform-wide (VECTOR web platform and the separate Vector Desktop project), independent review on a concrete assignment: architecture, quality, maintainability, security, governance, evidence and the alignment between modules. Documents findings and recommendations traceably. Does not implement. |

The Project Lead prepares decisions; it does not take them. The implementing engineer does not approve its own work. The owner decides.

### Reviewer and Governance Partner

- **Read only.** The Reviewer changes no application code, database, deployment, release or configuration of the development projects, and uses their working folders and this repository read-only. It does not push commits, apply suggested changes or open implementation pull requests. Its working documents live in a shared exchange folder outside this repository.
- **On assignment.** Reviews run on a concrete assignment from the owner, the Project Lead or an engineering thread, not automatically on every pull request. Agents do not request Copilot reviews on their own.
- **No GO.** A review result is a recommendation. It is never a work-package GO, merge GO, Production GO, release GO or risk acceptance (see also `A.3` of `docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md`: a GO is issued only by the owner). Review before merge by the Project Lead (section 4) stays unchanged.
- **Authority.** Review reports and handovers rank as reviews and handovers in the authority order (`AGENTS.md`); they never override FROZEN specifications or the verified repository state. Findings that apply to the repository are implemented by the Primary Engineer in a normal work package; implementation and an independent re-check are recorded separately.
- **Public boundary.** Findings about unfixed vulnerabilities and other private evidence are kept privately (section 5), not in public pull request comments or repository files.

### Engineering routing

- Claude Code implements every work package. GitHub Copilot is not routed implementation work.
- The Project Lead sizes each work package by complexity, risk, required repository context, production or security relevance and testability, and decides whether a Copilot review is useful for it.
- An implementer is not automatically its own independent reviewer. When an independent review is required, a different instance or harness, and if needed a different model family, can be recommended. Copilot running a Claude model is not automatically an independent model perspective.

## 3. Source-of-truth boundary

1. **GitHub repository.** The shared, versioned technical knowledge base. Authority inside the repository follows `docs/RULE_INDEX.md` and `AGENTS.md`: FROZEN specifications first, then repository and lifecycle information, then PROPOSED specifications, then reviews and handovers, then chat history.
2. **Runtime systems.** Supabase and Vercel are authoritative for directly observed runtime state. Directly observed runtime evidence can invalidate a repository assumption. Such an observation is recorded explicitly (precheck, review or pull request) and never reconciled silently.
3. **OneDrive.** A private supplementary layer for project documents, backup, recovery, research and design. It never competes with GitHub as technical truth, is never part of build or deployment, and holds only commit-bound copies of repository state. The Evidence/CURRENT set is a recovery backup only (section 3a), not the routine bootstrap. When the verified current repository state and Evidence/CURRENT disagree, the repository state wins; CURRENT is then STALE and must be reconciled. Directly observed runtime evidence remains authoritative for the runtime state of the respective system.
4. **Chat memory.** Contextual assistance only. It never replaces current Git evidence.

The compact current project state is `docs/PROJECT_STATE.md`. The recovery control block and drift procedure are in `docs/handover/VECTOR_RESTART_HANDOVER.md`. The optional commit-bound recovery backup is produced by the generator described in `docs/governance/PROJECT_LEAD_EVIDENCE.md`.

## 3a. Bootstrap and local synchronization

Every agent that can read GitHub (Project Lead and engineering threads) bootstraps **live from the repository**, not from an exported snapshot:

1. Resolve the current `origin/develop` head (for example `git fetch origin develop` and `git rev-parse origin/develop`, or the GitHub API).
2. Read `AGENTS.md`, `docs/PROJECT_STATE.md` and `docs/handover/VECTOR_RESTART_HANDOVER.md` at that head.
3. Compare the head with the checkpoint in the restart handover. Drift is reported, never reconciled silently.

The owner's local working tree is checked by an agent, not by the owner, whenever local work depends on it (for example through Remote Control on the owner's computer). The check is read-only:

- `git fetch origin develop`, then compare `git rev-parse develop` with `git rev-parse origin/develop` and report `IN_SYNC`, `BEHIND`, `AHEAD` or `DIVERGED`;
- `git status --porcelain` must be empty (`CLEAN`); untracked files are listed by name only, never by content;
- the agent only fast-forwards a clean local `develop` (`git pull --ff-only`) when the owner asked for it; it never resets, discards or commits local changes on its own.

The Evidence/CURRENT export (`docs/governance/PROJECT_LEAD_EVIDENCE.md`) is no longer a routine owner step. It remains an optional recovery backup for the case that GitHub is unreachable; an agent may run it on the owner's computer after a relevant merge. When CURRENT and the live repository disagree, the live repository wins.

## 4. Engineering contracts

- **Evidence first.** Verify the repository state (branch, HEAD, remote, working tree) before changing it. Report what was observed, not what was expected.
- **Stop when blocked.** When a precondition fails, a FROZEN rule conflicts with the task, or a critical design contract cannot be derived from the repository or the assignment, stop, report `BLOCKED` with exact evidence and the smallest required decision, and do not improvise around governance.
- **No Production bypass.** Every mutation of the Supabase Production environment needs a separate explicit owner GO and follows `DB-ENV-01` to `DB-ENV-12`; an engineer executes Production SQL only with a One-Time Production GO (`DB-ENV-10`). Vercel Production (Production environment variables, promote, rollback, domains) changes only with a named owner GO. UI state is never the security boundary.
- **Development side is open.** Inside an assigned work package, the Primary Engineer holds the standing GO of `DB-ENV-12` for Supabase `DEVELOP` and Vercel Preview and Development: no further owner GO for migrations, write tests, seeds, resets, Preview deployments or Preview/Development-only environment variables. The target is verified by name before every write, no Production data is copied into `DEVELOP`, and the pull request names these writes. The standing GO is never a Production GO.
- **One work package per conversation.** The repository, not the chat, is the record. Work on a feature branch, open a pull request against `develop`, never push to `develop` or `main` directly.
- **Smallest sufficient effort.** Use the smallest model, context and review effort that answers the question; escalate only for architecture, data-model or security decisions (`docs/workflows/AI_ASSISTED_DEVELOPMENT_WORKFLOW.md`).
- **No guessing.** Missing or uncertain data stays visible as an explicit review state. LIVE and PTU datasets stay isolated.
- **Plain language.** Explain changes so that a system administrator who is not a developer can follow them.
- **Review before merge.** Every pull request is handed to the Project Lead (pull request link) before it is merged. The Project Lead checks diff, scope, the exclusions in section 5 and the checkpoint line, and recommends; the owner decides and merges. The Project Lead may prepare documentation-only pull requests from `docs/` branches; code, database and deployment changes stay with the Primary Engineer.
- **Runtime read access.** The Project Lead may read runtime structure (tables, columns, constraints, policies, grants, function definitions, advisors) but never personal data rows, and never mutates Supabase or Vercel; the standing GO of `DB-ENV-12` is for engineering agents only. Findings that are security-relevant are recorded privately by the owner, not in this repository.

## 5. What this document must never contain

This repository is public and stays public. Allowed here: reviewed migration files (including policies, grants and functions as versioned files), technical configuration without secrets, and the read-only postcheck results inside the pull request of a migration (`DB-ENV-05`, `DB-ENV-08`). Not allowed here: extracts or snapshots of the live database, project or account identifiers, credentials, private paths, and findings about unfixed vulnerabilities. Those belong in the owner's private archive.

Private OneDrive paths, personal information, account identifiers, credentials, tokens, secrets, database dumps, or private Security Evidence. The same exclusions apply to every evidence file generated from the repository.

### 5a. Private local content never reaches GitHub

Agents now work on the owner's computer as well as in the cloud. The owner's private local content stays local in every case:

- **What is private.** The owner's private Project Lead archive (including its security folder), local environment files such as `.env.local`, Supabase and Vercel CLI link state, keys, tokens, database dumps, personal data (see "Two categories"), and any file the owner marks as private.
- **Two categories.** *Security* content is anything that grants access or shows how to attack: secrets, keys, tokens, credentials, and findings about unfixed vulnerabilities. *Privacy* content is personal data of people: email addresses, `auth.*` data, player inventories, crew members, game identities, and any other personal rows from Production. Both stay out of the repository. They differ in handling: security content is rotated or fixed by the owner; personal data is never copied into `DEVELOP`, Preview, fixtures or evidence (`DB-ENV` rule "No Production data in DEVELOP or Preview"), and the Project Lead reads personal runtime data only with an explicit owner approval for the single case (section 4, runtime read access).
- **Location.** Private content lives outside the repository working tree. An agent never copies, moves or writes private content into the working tree, and never writes repository-generated evidence into the working tree (the evidence generator refuses an output root inside the repository).
- **Reading.** An agent reads private content only when the assignment needs it, and never quotes credentials or secrets in a commit, pull request, issue, comment, log or chat message.
- **Committing.** Agents stage explicit paths that belong to the work package; no blind `git add -A` or `git add .` on the owner's computer. Before every commit the agent checks `git status` and the staged file list against the scope.
- **Guards.** `.gitignore` excludes local environment files, key files and CLI link state; `tests/repository-public-boundary.test.mjs` fails when a tracked file contains a private local path or a high-confidence secret pattern; GitHub secret scanning and push protection stay enabled (owner setting). These guards back the rule up; they do not replace the agent's own check.
- **Incident.** If private content was committed or pushed anyway, the agent stops, tells the owner at once, and does not try to hide it with a history rewrite of its own. Rotating an exposed secret and cleaning history are owner decisions.

## 6. Related documents

- `AGENTS.md`: entry point for contributors and coding agents.
- `docs/RULE_INDEX.md`: rule registry and conflict rule.
- `docs/PROJECT_STATE.md`: compact current project state.
- `docs/governance/PROJECT_LEAD_EVIDENCE.md`: optional commit-bound recovery backup (evidence generator).
- `docs/workflows/AI_ASSISTED_DEVELOPMENT_WORKFLOW.md`: effort routing, review gates and checkpoint policy.
- `docs/handover/VECTOR_RESTART_HANDOVER.md`: recovery control block and drift procedure.
- The shared exchange folder's own rules (outside this repository) define the handover protocol between the Reviewer and the development projects; they supplement this document and do not replace owner GOs or repository contracts.
