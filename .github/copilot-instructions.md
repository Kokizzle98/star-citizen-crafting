# Copilot instructions for VECTOR

This file is a pointer. It does not restate or override the authoritative documents.

Read first: `AGENTS.md`, then `docs/RULE_INDEX.md`, `docs/PROJECT_STATE.md` and `docs/governance/AI_OPERATING_MODEL.md`. How Copilot is used in this project: `docs/governance/COPILOT_USAGE.md`.

## Hard rules

- Work on a feature branch and open a pull request against `develop`. Never push to `develop` or `main`. Never merge; the owner merges.
- Do not edit anything in `docs/frozen/`, historical migrations in `database/migrations/`, or SCMDB location behavior as a side effect.
- Do not read `data/` into context (about 84 MB). Query it with a short script and report only the result.
- Do not touch Supabase Production, Vercel Production, secrets, `.env*` files, authentication or RLS/RPC security logic. Stop and report instead.
- This repository is public. Never add secrets, account or project identifiers, private paths, database extracts or personal data.
- Do not guess missing data. LIVE and PTU datasets stay isolated, with no cross-channel fallback.
- Keep the change small and in scope. Before opening the PR, run `npm run typecheck`, `npm test` and `npm run lint`; they must pass.
- Technical documentation is English. Application UI text may be German. Pull request descriptions: short, plain language, state what was run.
