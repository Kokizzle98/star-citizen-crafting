# Local integration and browser test: inventory per player

Uses the local stack of `../blueprint-sync` (PostgreSQL, Supabase Auth, PostgREST). Its README explains the three
variables. Synthetic accounts only, 127.0.0.1 only. Not part of `npm test`.

```
export VECTOR_PG_BIN=... VECTOR_POSTGREST_BIN=... VECTOR_AUTH_DIR=...
node --test tests/integration/inventory/run.mjs
NODE_PATH=$(npm root -g) node --test tests/integration/inventory/browser.mjs
```

- `run.mjs`: the scenarios of `tests/inventory-player-scenarios.mjs` with real sign-ins over HTTP, and requests at the
  same time.
- `browser.mjs`: builds and starts the web app and uses it with Chromium: the acceptance matrix with three accounts,
  two players and two crews; failed, lost and doubled saving; a change in a second session; a late answer after the player
  was changed; keyboard only; lots from before; 320 and 375 pixels. It replaces `.next`, so stop a running dev server
  first. Playwright, `VECTOR_APP_PORT` and `VECTOR_SCREENSHOTS` as in `../crew-management/README.md`.

`../crew-management/browser.mjs` covers the guided tour, which must not write anything.
