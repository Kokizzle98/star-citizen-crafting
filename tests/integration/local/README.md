# Local start for a joint look and the first HTTP test with Vector Desktop

Starts the local stack of `../blueprint-sync` with the real LIVE catalog of the repository mirror and the web app.
Everything listens on 127.0.0.1, is created per run and deleted at the end. No hosted project is involved.

The programs are Linux builds; on Windows run it inside WSL. Set the three variables from
`../blueprint-sync/README.md`, run `npm ci` once, then:

```
node tests/integration/local/start.mjs
```

It prints the address of the web app, two new accounts, one account with a crew and an inventory, the password of
this run, and what the desktop client needs: API address, public key, OAuth client id and callbacks. It replaces
`.next`, so stop a running dev server first. Ports: `VECTOR_APP_PORT` (default 3999), `VECTOR_API_PORT` (54321).

```
node tests/integration/local/start.mjs --examples examples.json
```

writes real HTTP answers for state, prepare, commit, errors, the switch, the crew view after invitation and
acceptance, and the desktop sign-out. All values in it are synthetic and invalid after the run.

`synthetic_acquisition_window` in that file is **test data, not an answer of the server**. The contract has no field
yet that says from when new finds count. For the first test the desktop reads the window from this file; a missing or
contradictory one must block the automatic takeover.

| Kind of evidence | Where |
| --- | --- |
| Database functions only, one connection | `npm test` (PGlite) |
| Real HTTP, real sign-ins, simulated desktop client | `../blueprint-sync/run.mjs`, `--examples` |
| Real desktop program against this stack | open |
| Real game log and LIVE | open |

The crew and inventory tables are fixtures, not the hosted schema.
