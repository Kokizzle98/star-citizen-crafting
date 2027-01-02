# Local integration and browser test: crew management

Uses the local stack of `../blueprint-sync` (PostgreSQL, Supabase Auth, PostgREST). Its README explains the three
variables. Synthetic accounts only, 127.0.0.1 only, no invitation leaves the computer. Not part of `npm test`.

```
export VECTOR_PG_BIN=... VECTOR_POSTGREST_BIN=... VECTOR_AUTH_DIR=...
node --test tests/integration/crew-management/run.mjs
NODE_PATH=$(npm root -g) node --test tests/integration/crew-management/browser.mjs
```

- `run.mjs`: the scenarios of `tests/crew-management-scenarios.mjs` with real sign-ins over HTTP, and requests at
  the same time.
- `browser.mjs`: builds and starts the web app and uses it with Chromium: two people in separate sessions from
  the empty account to leaving (P1 to P7), roles, keyboard only, loading and error states. Then, with the real LIVE
  catalog (`combined.mjs`): guided tour, help, losing the active crew, inventory at 320 and 375 pixels, and the
  switch for the automatic takeover. It replaces `.next`,
  so stop a running dev server first. It needs Playwright with Chromium, which is not a dependency of this
  repository; `NODE_PATH` points to a global installation.
  - `VECTOR_APP_PORT`: port of the app, default 3999.
  - `VECTOR_SCREENSHOTS`: directory for screenshots, default none.

The blueprint find in P3 is written through the sync contract. That does not replace a test with the real desktop
program and LIVE.
