# Local browser test: one player and one crew for all pages

Uses the local stack of `../blueprint-sync` (PostgreSQL, Supabase Auth, PostgREST). Its README explains the three
variables. Synthetic accounts only, 127.0.0.1 only. Not part of `npm test`.

```
export VECTOR_PG_BIN=... VECTOR_POSTGREST_BIN=... VECTOR_AUTH_DIR=...
NODE_PATH=$(npm root -g) node --test tests/integration/player-context/browser.mjs
```

Two accounts, three players (A and B in one account, C in the other), two crews (X: A and C, Y: A and B):

- the choice in the header over overview, inventory, blueprints and Fabricator, reload, new tab, back, links
- a draft of 13 SCU Titanium that waits for its player, saved after the return, then private and in no crew total
- late answers after A, B, A; an answer for A while B is shown
- crew inventory through another own player, blueprints only for the player in the crew ("MONDE-01" is the public
  catalog entry "Monde Legs Delta Camo"), leaving a crew, a removed player, signing out in another tab
- scripts that arrive late, at 1280 and 375 pixels: the choice is locked, then the first one counts exactly once
- the same for the crew, by selection and keyboard, with two crews, one without an active one, one active, and none
- 320, 375 and 1280 pixels, keyboard, touch

It builds and starts the web app and replaces `.next`, so stop a running dev server first. `VECTOR_APP_PORT` (default
3999) and `VECTOR_SCREENSHOTS` as in `../crew-management`.
