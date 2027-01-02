# Local browser test: two accounts in one browser, and the desktop consent

Uses the local stack of `../blueprint-sync` (PostgreSQL, Supabase Auth, PostgREST). Its README explains the three
variables. Synthetic accounts only, 127.0.0.1 only. Not part of `npm test`.

```
export VECTOR_PG_BIN=... VECTOR_POSTGREST_BIN=... VECTOR_AUTH_DIR=...
NODE_PATH=$(npm root -g) node --test tests/integration/account-switch/browser.mjs
```

`browser.mjs`: accounts A and B with two players each and different crews use the same browser one after the other.
A leaves a find, a chosen player, a private lot and an unsaved draft; nothing of it may reach B, and B's own things
appear. Afterwards A returns. Then the consent page of Vector Desktop: signing in first keeps the request, a refused
and an accepted request, a used one, a change of the account. The web app runs without a service key, as in the other
suites. The desktop is simulated.

It builds and starts the web app and replaces `.next`, so stop a running dev server first. `VECTOR_APP_PORT` (default
3999) and `VECTOR_SCREENSHOTS` as in `../crew-management`.
