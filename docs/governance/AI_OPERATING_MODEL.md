# VECTOR AI Operating Model v1

- **Status:** OPERATIONAL (non-normative)
- **Version:** 1.6 (counted up from 1.5; base commit `d65e445626269e787668b526c0c8d5ce720e03a9`; DB governance references moved to v1.3, standing GO for the non-production environments)
- **Scope:** roles, decision authority and source-of-truth boundaries for the people and AI agents who work on VECTOR
- **Does not override:** any FROZEN specification in `docs/frozen/`, the authority order in `docs/RULE_INDEX.md`, or the Production write gates in `docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md`

## 1. Purpose

VECTOR is built by one owner together with several AI agents. This document is the repository-native, engineering-facing part of that operating model. It contains only the non-private contracts an engineering or review agent needs. The owner's private Project Lead operating contract lives outside the repository and is not repository evidence; nothing here depends on copying it. Microsoft 365 Copilot no longer holds any role in this operating model.

## 2. Roles

| Role | Held by | Primary responsibility |
|---|---|---|
| Owner | the project owner | Final decision authority. Approves work packages, merges, freezes and every Production mutation. |
| VECTOR Project Lead | Claude (Fleet Commander, Claude project VECTOR – 01 Fleet Commander) | Project leadership, architecture, concepts, governance, decision preparation, work-package definition, evidence evaluation, handoffs to engineering and review agents. |
| Primary Engineer | Claude (Claude project Vector Terminal - GitHub / Claude Code) | Code-near implementation of approved work packages: code, tests, migrations as reviewed files, documentation, pull requests. |
| Secondary Engineer / Specialist | GitHub Copilot (optional) | Implements small to medium, clearly bounded, well-testable work packages that the Project Lead explicitly routes to it. Does not replace the Primary Engineer and is not a second Primary Engineer. |
| Independent Reviewer | GitHub Copilot (optional, punctual) | Optional, punctual independent Stability, Maintainability and Security review of pull requests, plus targeted optimization. |

The Project Lead prepares decisions; it does not take them. Every implementing engineer, including the Secondary Engineer, does not approve its own work. The Independent Reviewer reviews and does not merge. The owner decides.

### Engineering routing

- Claude Code is the Primary and default Engineer; when in doubt, work stays with Claude Code.
- The Project Lead routes by complexity, risk, required repository context, production or security relevance, testability, sensible parallelization, GitHub proximity and AI, token and credit efficiency.
- Well suited for GitHub Copilot: bug fixes, regression tests, CI and GitHub Actions, GitHub-native repository tasks, mechanical refactorings, small UI packages, repository and tooling tasks.
- When Copilot is chosen, the work-package handoff states the routing reason briefly.
- Work involving the database, Supabase or Vercel, Production or security stays with the Primary Engineer by default, unless the owner explicitly decides otherwise.
- An implementer is not automatically its own independent reviewer. When an independent review is required, a different instance or harness, and if needed a different model family, can be recommended. Copilot running a Claude model is not automatically an independent model perspective.

## 3. Source-of-truth boundary

1. **GitHub repository.** The shared, versioned technical knowledge base. Authority inside the repository follows `docs/RULE_INDEX.md` and `AGENTS.md`: FROZEN specifications first, then repository and lifecycle information, then PROPOSED specifications, then reviews and handovers, then chat history.
2. **Runtime systems.** Supabase and Vercel are authoritative for directly observed runtime state. Directly observed runtime evidence can invalidate a repository assumption. Such an observation is recorded explicitly (precheck, review or pull request) and never reconciled silently.
3. **OneDrive.** A private supplementary layer for transport, project documents, evidence snapshots, backup, recovery, research and design. It never competes with GitHub as technical truth, is never part of build or deployment, and holds only commit-bound copies of repository state. When the verified current repository state and Evidence/CURRENT disagree, the repository state wins; CURRENT is then STALE and must be reconciled. Directly observed runtime evidence remains authoritative for the runtime state of the respective system.
4. **Chat memory.** Contextual assistance only. It never replaces current Git evidence.

The compact current project state is `docs/PROJECT_STATE.md`. The recovery control block and drift procedure are in `docs/handover/VECTOR_RESTART_HANDOVER.md`. Commit-bound evidence for the Project Lead is produced by the generator described in `docs/governance/PROJECT_LEAD_EVIDENCE.md`.

## 4. Engineering contracts

- **Evidence first.** Verify the repository state (branch, HEAD, remote, working tree) before changing it. Report what was observed, not what was expected.
- **Stop when blocked.** When a precondition fails, a FROZEN rule conflicts with the task, or a critical design contract cannot be derived from the repository or the assignment, stop, report `BLOCKED` with exact evidence and the smallest required decision, and do not improvise around governance.
- **No Production bypass.** Every mutation of the Supabase Production environment needs a separate explicit owner GO and follows `DB-ENV-01` to `DB-ENV-12`; an engineer executes Production SQL only with a One-Time Production GO (`DB-ENV-10`). Vercel Production (Production environment variables, promote, rollback, domains) changes only with a named owner GO. UI state is never the security boundary.
- **Development side is open.** Inside an assigned work package, the Primary Engineer (and the Secondary Engineer in a work package routed to it) holds the standing GO of `DB-ENV-12` for Supabase `DEVELOP` and Vercel Preview and Development: no further owner GO for migrations, write tests, seeds, resets, Preview deployments or Preview/Development-only environment variables. The target is verified by name before every write, no Production data is copied into `DEVELOP`, and the pull request names these writes. The standing GO is never a Production GO.
- **One work package per conversation.** The repository, not the chat, is the record. Work on a feature branch, open a pull request against `develop`, never push to `develop` or `main` directly.
- **Smallest sufficient effort.** Use the smallest model, context and review effort that answers the question; escalate only for architecture, data-model or security decisions (`docs/workflows/AI_ASSISTED_DEVELOPMENT_WORKFLOW.md`).
- **No guessing.** Missing or uncertain data stays visible as an explicit review state. LIVE and PTU datasets stay isolated.
- **Plain language.** Explain changes so that a system administrator who is not a developer can follow them.
- **Review before merge.** Every pull request is handed to the Project Lead (pull request link) before it is merged. The Project Lead checks diff, scope, the exclusions in section 5 and the checkpoint line, and recommends; the owner decides and merges. The Project Lead may prepare documentation-only pull requests from `docs/` branches; code, database and deployment changes stay with the Primary Engineer.
- **Runtime read access.** The Project Lead may read runtime structure (tables, columns, constraints, policies, grants, function definitions, advisors) but never personal data rows, and never mutates Supabase or Vercel; the standing GO of `DB-ENV-12` is for engineering agents only. Findings that are security-relevant are recorded privately by the owner, not in this repository.

## 5. What this document must never contain

This repository is public and stays public. Allowed here: reviewed migration files (including policies, grants and functions as versioned files), technical configuration without secrets, and the read-only postcheck results inside the pull request of a migration (`DB-ENV-05`, `DB-ENV-08`). Not allowed here: extracts or snapshots of the live database, project or account identifiers, credentials, private paths, and findings about unfixed vulnerabilities. Those belong in the owner's private archive.

Private OneDrive paths, personal information, account identifiers, credentials, tokens, secrets, database dumps, or private Security Evidence. The same exclusions apply to every evidence file generated from the repository.

## 6. Related documents

- `AGENTS.md`: entry point for contributors and coding agents.
- `docs/RULE_INDEX.md`: rule registry and conflict rule.
- `docs/PROJECT_STATE.md`: compact current project state.
- `docs/governance/PROJECT_LEAD_EVIDENCE.md`: commit-bound Project Lead evidence generator.
- `docs/workflows/AI_ASSISTED_DEVELOPMENT_WORKFLOW.md`: effort routing, review gates and checkpoint policy.
- `docs/handover/VECTOR_RESTART_HANDOVER.md`: recovery control block and drift procedure.
