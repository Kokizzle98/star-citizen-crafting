# Local browser test: the overview

Uses the local stack of `../blueprint-sync` (PostgreSQL, Supabase Auth, PostgREST). Its README explains the three
variables. Synthetic accounts only, 127.0.0.1 only. Not part of `npm test`.

```
export VECTOR_PG_BIN=... VECTOR_POSTGREST_BIN=... VECTOR_AUTH_DIR=...
NODE_PATH=$(npm root -g) node --test tests/integration/overview/browser.mjs
```

`browser.mjs`: the one recommendation for each situation, a draft of 13 SCU that stays with its player, "MONDE-01"
booked by a real desktop sign-in and opened by its GUID, a removed player, late answers, invitation, tour, keyboard,
320, 375 and 1280 pixels.

It builds and starts the web app and replaces `.next`, so stop a running dev server first. `VECTOR_APP_PORT` (default
3999) and `VECTOR_SCREENSHOTS` as in `../crew-management`.
