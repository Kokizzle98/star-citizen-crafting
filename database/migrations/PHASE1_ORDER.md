# Phase 1: order of the migrations and what DEVELOP needs first

Blueprints per player, crew management and inventory per player form one release with one web version. Steps 1
to 7g are applied to DEVELOP and to no other hosted database (2026-12-31). For Production all thirteen files are prepared as one
transaction in `database/packages/release-01-production`, with the order of the release and the way back. Every environment needs its own approval
(`docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md`); this page approves nothing.

## Order

Already required: `blueprints/001`, `inventory/001` to `004`, `security/002`.

| Step | File | Needs | Way back |
| --- | --- | --- | --- |
| 1 | `blueprints/002_player_blueprint_sync_v1.sql` | the above | its rollback script, only before the first change and before step 2 |
| 2 | `blueprints/003_blueprint_sync_switch_v1.sql` | 1 | a further migration |
| 3 | `blueprints/004_blueprint_sync_window_v1.sql` | 2 | `004_blueprint_sync_window_v1.rollback.sql`, only before the first release; it keeps the takeover closed |
| 4 | `identity/001_rsi_profile_verification.sql` | 1 | none; it stays switched off |
| 5 | `crews/001_crew_management_v1.sql` | 1 | a further migration |
| 6 | `crews/002_archived_crew_leave_v1.sql` | 5 | `002_archived_crew_leave_v1.rollback.sql`, at any time; who has left stays out |
| 7 | `inventory/005_player_lots_and_private.sql` | 1, 5 | `005_rollback.sql`, only while no lot belongs to a player |
| 7b | `blueprints/005_create_player_generated_handle.sql` | 1 | `005_create_player_generated_handle.rollback.sql`, at any time; creating players fails again |
| 7c | `blueprints/006_live_catalog_publication_v1.sql` | `blueprints/001` | `006_live_catalog_publication_v1.rollback.sql`, at any time; not part of phase 1, needed only for the automatic LIVE data |
| 7d | `blueprints/007_live_hotfix_sources_v1.sql` | 3 | `007_live_hotfix_sources_v1.rollback.sql`, at any time and before that of step 3; not part of phase 1, needed only for finds from HOTFIX |
| 7e | `blueprints/008_safeupdate_publication_v1.sql` | 3, 7c, 7d | `008_safeupdate_publication_v1.rollback.sql`, at any time and before those of 7d, 7c and step 3; not part of phase 1, without it the automatic LIVE data fails on a hosted database |
| 7f | `blueprints/009_blueprint_index_v1.sql` | 7d | `009_blueprint_index_v1.rollback.sql`, at any time and before that of 7d; not part of phase 1, needed only for a desktop that fetches the current catalog itself |
| 7g | `blueprints/010_content_session_v1.sql` | 1 | `010_content_session_v1.rollback.sql`, at any time; not part of phase 1, needed only for the content worker (CONTENT-02) |
| 7h | `blueprints/013_catalog_reference_v1.sql` | 7c, 7d, 7e | `013_catalog_reference_v1.rollback.sql`, at any time and before those of 008, 007 and 006; not part of phase 1 or release 01, needed only for the catalog reference (KATALOG-01) |
| 8 | web version of the same commit | 1 to 7 | the previous web shows ownership as unavailable and changes nothing |

The local test stack applies the files in exactly this order. Every file is one transaction, checks what it needs first
and stops without a change on a difference. Each one tells the API to read the changed functions again.

For DEVELOP the owner decided to run steps 1 to 7 together in one transaction. The file for that is generated from
exactly these files and described in `database/packages/phase1-develop/README.md`. It ran on DEVELOP and does not run
again. Step 7b is a correction on top of it and comes on its own; without it no player can be created on the hosted table.

Going back runs in reverse order: 7, 6, 3. `tests/phase1-way-back.test.mjs` does this with stored data and then goes
forward again. Steps 1, 2, 4 and 5 stay in place; faults there are corrected by a further migration. Details and what to do when a script refuses: README of each folder.
The scripts are not migrations and need their own approval on a hosted database.

From step 1 to step 8 the previous web cannot show or change blueprint ownership, and from step 7 on it cannot maintain
the inventory. So the steps belong together in one maintenance window, with the web right after step 7.

## Before DEVELOP

1. Independent review of all files above and approval of the owner for DEVELOP.
2. Compare the target, read-only: columns, policies, grants and functions of `game_accounts`, `groups`, `group_members`,
   `group_invites`, `crew_audit_log`, `inventory` and `get_active_group_inventory()`. They are not repository migrations;
   the tests use fixtures, so a passed test does not prove that the hosted tables are the same.
3. PostgreSQL 15 or newer, read access of the migration role to `auth.users`, read and delete on `auth.sessions`.
4. No account with the same active player name twice.
5. An ACTIVE LIVE dataset in `scmdb_blueprint_datasets`. Without it no material can be entered.
6. The Auth version on DEVELOP supports the OAuth server with PKCE; the desktop client is registered with its four
   loopback addresses and entered in `private.blueprint_desktop_client`. Without it only the desktop sign-in and the
   automatic takeover are missing; a test of the web alone leaves it out on purpose.
7. A backup or a documented way to restore the environment, taken before step 1 and tried once, because there is no
   complete way back after the first change.

## Right after it

- The automatic takeover is closed: 004 enters no release. An operator opens it on purpose for one LIVE dataset with
  `private.blueprint_window_open`. Whenever the active dataset changes, the release ends, also if the dataset comes back.
- The RSI check stays off in the database and in the web environment.
- Previous rows of `user_blueprint_ownership` are kept but not taken over; previous lots are private and without a player.
- Checks: two test accounts, two players, two crews; sign-in and sign-out; blueprint and private lot; crew switch;
  previous functions answer `CLIENT_UPGRADE_REQUIRED`.
