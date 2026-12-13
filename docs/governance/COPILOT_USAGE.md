# GitHub Copilot Usage in VECTOR

- **Status:** OPERATIONAL (non-normative)
- **Version:** 1.0
- **Scope:** how the owner's GitHub Copilot Pro+ subscription is used in VECTOR development: roles, how to address it, model choice, quota discipline, limits
- **Does not override:** any FROZEN specification, `docs/RULE_INDEX.md`, `AGENTS.md`, or `docs/governance/AI_OPERATING_MODEL.md` (which defines the Copilot roles; this file only describes the practice)

Vendor facts (plans, prices, credits, model names) change often. Items marked **verify** were taken from public documentation and third-party summaries on 2026-12-13 and must be checked on the linked GitHub page or in the owner's billing view before anyone relies on them.

## 1. Roles (unchanged)

Claude Code is the Primary and default Engineer. Copilot is an optional Secondary Engineer / Specialist and an optional, punctual Independent Reviewer (`AI_OPERATING_MODEL.md` section 2). Copilot does not approve its own work, does not merge, and is routed to a work package only by the Project Lead with a short routing reason.

## 2. What the subscription offers

| Capability | Use in VECTOR |
|---|---|
| Copilot cloud agent (formerly "coding agent"): an issue or prompt becomes a `copilot/...` branch and a draft pull request | Secondary Engineer for small, well-testable work packages |
| Copilot code review on a pull request | Independent Reviewer, only when the review level asks for it (section 5) |
| Chat and agent mode in IDE, GitHub.com, GitHub Mobile and the CLI | Owner's or an engineer's own working aid; not a role |
| Model picker (several vendors' models, availability depends on plan) | See section 4 |

Billing (**verify**): since 2026-06-01 Copilot plans are on usage-based billing with AI credits (1 credit = USD 0.01), replacing premium requests. Pro+ reportedly includes 7,000 credits per month (base plus a flex portion GitHub may change); unused credits expire at the monthly reset (00:00 UTC on the 1st). Some annual subscribers stay on the older request-based model with per-model multipliers until the plan ends. Overage is only possible with a budget; the default budget is zero, so work is rejected when the allowance is used up. The owner's own billing and usage page is the source of truth for the actual balance and billing model. Sources: [usage-based billing for individuals](https://docs.github.com/copilot/concepts/billing/usage-based-billing-for-individuals), [community FAQ](https://github.com/orgs/community/discussions/197089), [legacy request billing](https://docs.github.com/en/copilot/reference/copilot-billing/request-based-billing-legacy/copilot-requests).

## 3. How to address Copilot

1. **Cloud agent from an issue (default).** The Project Lead or owner writes the work package as a GitHub issue (goal, scope, non-goals, applicable FROZEN rules, files, tests, acceptance criteria, stop conditions) and assigns the issue to Copilot, in the issue sidebar or with `gh issue edit <n> --add-assignee "@copilot"` (**verify** syntax with `gh issue edit --help` on the installed `gh` version). Copilot sees the issue as it was at assignment; later requirements go into a comment on the pull request. It opens a draft pull request from a `copilot/` branch.
2. **Cloud agent from the agents panel or chat.** Same result, with a prompt instead of an issue. Use it for tiny tasks; for anything else write the issue so the work package is on record.
3. **Iterating.** Review comments mentioning `@copilot` on its pull request make it push follow-up commits. Keep this to one or two rounds; more rounds mean the work package was too large or unclear.
4. **Code review.** Requested by the owner or Project Lead on a specific pull request (reviewer picker). Never automatic (section 5).
5. **Workflow approval.** Pull requests opened by the cloud agent may need the owner to approve GitHub Actions runs before checks start. This is a normal gate, not an error.

## 3a. Copilot desktop app (local sessions)

The owner also uses the GitHub Copilot desktop app. Observed on 2026-12-13 (owner screenshots, not vendor documentation):

- The plan page shows plan Copilot Pro+, a usage bar "AI credits" with a reset countdown (2 % used, reset in 18 days) and "Additional usage disabled". Credits are consumed by model and token usage. This page is the quickest quota check.
- A session is started on a local folder (the VECTOR working copy), a branch (`develop` is preselected) and a mode ("Interactive"). A session runs on the owner's computer, with the owner's local files. The owner's private-content rules apply in full (`AI_OPERATING_MODEL.md` section 5a): explicit paths only, `git status` and the staged list checked before every commit, never work directly on `develop`; create a feature branch first.
- Per session: model, effort (low to higher), context window, and a "Copilot Fusion" switch (off in the screenshot; "Standard" when on). Fusion is not documented here; **verify** what it does and what it costs before using it for repository work.
- Models listed at that date: Claude (Opus 5.5, Fable 5.2, Sonnet 5.5), GPT-6.x variants, Gemini 4 variants, Grok 4.7, MAI Code 2 (shown with a discount badge). The list and any discounts change; treat it as a snapshot.
- The sidebar also offers Pull requests, Issues, Automations and Customize (MCP servers, skills, plugins). Do not add MCP servers or automations that reach Supabase, Vercel, secrets or private folders without an owner decision (section 6).

Recommended starting point for a Copilot session: effort Low and a mid-priced model for routine packages; raise model or effort only for a package that needs it (section 4). The session prompt is the work package; it names branch, scope, tests and stop conditions, and points to `AGENTS.md`.

Environment customization of the cloud agent lives in `.github/workflows/copilot-setup-steps.yml` (job name `copilot-setup-steps`; only effective from the default branch) and the agent firewall settings in the repository settings. Neither exists yet. Add them only through a reviewed work package. Dependency setup would be `npm ci`.

Repository custom instructions for Copilot are in `.github/copilot-instructions.md`. It only points to `AGENTS.md` and repeats the hard rules briefly; it must not grow into a second rulebook.

## 4. Model choice

Smallest sufficient model and effort, same as for Claude (`AI_OPERATING_MODEL.md` section 4).

- Default: the model Copilot selects automatically or the cheapest model that is adequate for the task (bug fix, test, CI, mechanical refactoring, small UI).
- A premium or high-capability model (for example the strongest model the owner's plan lists) only for a work package with real reasoning need, and only when the owner has checked the credit balance first. Higher-priced models use credits faster.
- Credits are consumed per model and token usage; higher effort and larger context windows use more. Watch the usage bar (section 3a) during long sessions.
- Which models are available and what they cost is shown in the Copilot model picker and the billing documentation; do not hard-code model names or prices in other repository documents.
- A Claude model inside Copilot is not an independent model perspective relative to Claude Code. When real model independence is needed (migration, RLS, RPC, security), pick a model family different from the implementer's.

## 5. Quota discipline

- Check the remaining credits before starting a larger Copilot task and at the start of the month; the allowance does not carry over.
- Do not enable automatic Copilot code review for the repository or for all pull requests. Request it per pull request and only for review levels that call for it (`docs/workflows/AI_ASSISTED_DEVELOPMENT_WORKFLOW.md`, project review stages): documentation and status changes get no Copilot review; small cosmetic or configuration changes need none or a lite review; rights, data, merge logic and larger multi-file changes get a focused review; migration, RLS, RPC and security get the high level or an independent second instance.
- Code review may cost much more than a chat message (**verify**: on the legacy model it was a fixed multiplier of 13 premium requests per review). Treat it as the expensive action it is.
- Keep a budget of zero (default) unless the owner decides otherwise. Never enable pay-as-you-go on the owner's behalf.
- One work package per Copilot task, small issues, no open-ended prompts.

## 6. Limits (what Copilot must not do without an owner decision)

- No database, Supabase, Vercel, Production, authentication or security work. These stay with the Primary Engineer unless the owner explicitly decides otherwise. The standing GO of `DB-ENV-12` applies to the Secondary Engineer only inside a work package that was explicitly routed to it for such work; the default routing does not do that.
- No edits to `docs/frozen/`, historical migrations or SCMDB location behavior.
- No merge, no approval of its own pull request, no pushing to `develop` or `main`.
- No secrets, `.env*` files, account or project identifiers, private paths, live-database extracts or personal data, in code, issues, pull requests, comments or prompts. The repository is public; issues and pull request text become public too. Private Project Lead content is never pasted into a prompt or an issue.
- Do not paste or reference private archive content, and do not give Copilot access to private repositories or external resources (MCP servers, secrets in the agent environment) without an owner decision.
- No guessing of missing data; LIVE and PTU stay isolated.
- The Project Lead checks every Copilot pull request like any other: diff, scope, public-repo boundary, acceptance criteria. Only then does the owner decide on merge.

## 7. Evaluation

Judge Copilot on work packages that were needed anyway, not on artificial benchmarks. Record per pull request: first-pass correctness, scope discipline, test quality, CI result, number of fix rounds, handling of VECTOR contracts, credits used. Verdict per assessment: PASS, PASS WITH LIMITATIONS or NOT RECOMMENDED. No abstract ranking against Claude Code.

## 8. Related documents

- `AGENTS.md`, `.github/copilot-instructions.md`
- `docs/governance/AI_OPERATING_MODEL.md` (roles, routing)
- `docs/workflows/AI_ASSISTED_DEVELOPMENT_WORKFLOW.md` (effort routing, review gates)
