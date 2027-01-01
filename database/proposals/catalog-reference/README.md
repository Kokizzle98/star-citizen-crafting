# Proposal: reference for the desktop catalog (KATALOG-01 R3)

Not a migration. Applied nowhere, without a number, in no package. Contract: `docs/proposed/CATALOG_REFERENCE_V3.md`.

| File | Use |
|---|---|
| `catalog_reference_v1.sql` | The objects. Refuses a second run and a database without `blueprints/006` to `008` |
| `catalog_reference_v1.check.sql` | Reads only: `BEFORE`, `AFTER` or `UNCLEAR` |
| `catalog_reference_v1.rollback.sql` | Way back. The active catalog, its publications and everything of the players stay |

With `006` to `008` in place it can come before or after `009` to `011`. Its way back has to run before those of `006` to `008`.
It holds source revisions and checksums, no game data. Before a use: independent review, a number below `database/migrations/`, and the
approval of `docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md` for each database.
