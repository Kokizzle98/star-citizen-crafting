# AGENTS.md

Entry point for contributors and coding agents (Claude as engineer, GitHub Copilot as read-only reviewer and governance partner, others). This file only points to the authoritative documents; it does not restate or override them.

## Read first

1. `docs/RULE_INDEX.md` — registry of all rules, their status and the conflict rule.
2. `docs/PROJECT_STATE.md` — compact current state: DONE, ACTIVE, PAUSED, BLOCKED, NEXT, open decisions.
3. `docs/handover/VECTOR_RESTART_HANDOVER.md` — recovery control block, drift procedure and `NEXT STEP`.
4. `docs/governance/AI_OPERATING_MODEL.md` — roles and source-of-truth boundary for owner, Project Lead, engineering and review agents.
5. `docs/handover/SCMDB_LOCATION_HANDOVER.md` — state and FROZEN contracts of the finished SCMDB location work.
6. `docs/frozen/` — binding specifications. Read every one that applies to your change.

Authority order: FROZEN specifications, then the repository and its lifecycle information, then PROPOSED specifications (design input only), then reviews and handovers, then chat history. If two FROZEN rules conflict and no explicit supersession decides it, stop and report `FROZEN_CONFLICT` instead of guessing.

## Project in short

VECTOR is a community tool for Star Citizen (crew inventory, crafting, fleet and loadout planning). Stack: Next.js 14, React 18, TypeScript, Supabase (Auth and Postgres). SCMDB game data is mirrored in `data/scmdb/`.

## Commands

- `npm ci` — install exactly what `package-lock.json` pins
- `npm run typecheck` — TypeScript check
- `npm test` — all tests (`node --test tests/*.test.mjs`)
- `npm run lint` — ESLint
- `npm run dev` — local dev server (needs `.env.local`, see `.env.example`)
- `.\scripts\export-project-lead-evidence.ps1 -OutputRoot <private root>` — optional commit-bound recovery backup from a clean `develop` (not a routine step; agents bootstrap live from `origin/develop`); see `docs/governance/PROJECT_LEAD_EVIDENCE.md`

Run typecheck and tests before proposing a change. Pull requests are expected to keep both green.

## Context and token hygiene

- Never read `data/` (about 84 MB, mostly SCMDB JSON and CSV audit output) into the conversation. Query it with a short script (`jq`, Python) and report only the result.
- Read only the FROZEN specifications that apply to the change, not all of `docs/`. `docs/architecture/legacy/` and `docs/reviews/` are historical evidence, not working material.
- One work package per conversation. The repository, not the chat, is the record: start a new conversation from `AGENTS.md` and the restart handover instead of continuing a long one.
- For larger work, write a short plan first and get it confirmed before building.
- Prefer the smallest sufficient model and effort; escalate only for architecture, data-model or security decisions.

## Working rules

- Work on a dedicated feature branch and open a pull request against `develop`. Never push directly to `develop` or `main`.
- Do not change FROZEN specifications, historical migrations or SCMDB location behavior as a side effect of other work.
- Never commit secrets. `.env.local` stays local; `CITIZEN_ID_ENABLED=false` is the default.
- Private local content (the owner's private archive, its security folder, local environment files, CLI link state, keys, dumps) never reaches GitHub: it stays outside the working tree, agents stage explicit paths only and check the staged list before every commit (`docs/governance/AI_OPERATING_MODEL.md` section 5a).
- This repository is **public** and stays public. Reviewed migration files in `database/migrations/`, technical configuration without secrets and the postcheck results inside a migration pull request (`DB-ENV-05`, `DB-ENV-08`) belong here. Never commit extracts or snapshots of the live database (policy, grant or function listings, dumps), project or account identifiers, private paths, credentials, or findings about unfixed vulnerabilities. The owner keeps such evidence privately (`docs/governance/AI_OPERATING_MODEL.md` section 5). When in doubt, ask first.
- Every pull request goes to the Project Lead for review before the owner merges. The owner decides and merges; nobody else does.
- Do not guess missing or uncertain data (locations, identities, resolver values). Keep it visible as an explicit review state.
- LIVE and PTU datasets are strictly isolated. No cross-channel fallback.
- Database changes go through reviewed migrations in `database/migrations/`. Two Supabase environments exist: Production (it currently holds test data, which does not make it staging) and a separate `DEVELOP` project for development and preview; there is no staging database. Read-only access is allowed, every Production mutation needs a separate explicit owner GO, and migrations follow the gates in `docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md`. The only standing exception is the automatic publication of regular SCMDB LIVE data by its workflow (`docs/frozen/SCMDB_LIVE_PUBLICATION_V1.md`); it covers no manual write.
- Standing GO for the non-production environments (`DB-ENV-12`): inside an assigned work package, engineering agents may write to Supabase `DEVELOP` (migrations, write tests, seeds, resets) and to Vercel Preview and Development (deployments, Preview/Development-only environment variables) without a further owner GO. Verify the target by name before every write, never copy Production data into `DEVELOP`, and name these writes in the pull request. Production (Supabase Production, Vercel Production variables, promote, rollback, domains) stays behind its named owner GO, after all reviews and tests.
- Authorization is enforced in the backend (RLS/RPC). UI state is never the security boundary.
- Keep changes small and explain them in plain language: the project owner is a system administrator, not a developer, and works in German.

## When something does not match

If the repository state differs from the checkpoint in the restart handover, stop, show expected versus actual, and ask. Do not reconcile by assumption.
