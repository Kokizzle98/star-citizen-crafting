# Blueprint sync v1

Contract of `002_player_blueprint_sync_v1.sql`. Status: repository migration, **not applied to any hosted
database**. The shared draft it implements (`AUTH_BLUEPRINT_SYNC` v0.6 with G1, G2 and G3) is PROPOSED;
this file does not freeze it. The web pages and the migration belong together; order and way back: `README.md`.

## Rules

- One state per account, player and blueprint: `OWNED` or `REMOVED_BY_USER`. No entry means *not known*.
- The new state starts empty. The rows of `user_blueprint_ownership` are neither migrated, changed nor deleted, and
  after the switch no application role can read or write them.
- Players are rows of `game_accounts`. A name typed by the user never confirms anything, and nothing here
  asks for a confirmation (see `../identity/README.md`).
- A crew sees every owned blueprint of each player that joined it. Joining is decided per player by its
  owner and needs the user's membership of the crew. Leaving, or revoking a player, ends it at once.
- An entry without a player stays the user's own and reachable for as long as it exists. Only the user moves it, on
  purpose, to one own active player. No crew sees it before that.
- Known owners always count. *Missing* is only stated when the crew view says `complete: true` for the catalog shown;
  otherwise the blueprint is *unknown*.
- A removed blueprint never comes back by itself; only the web user can add it again on purpose.
- All tables are closed to application roles. The caller always comes from the session, never from a parameter.

## Functions

| Function | Desktop | Web | Purpose |
| --- | --- | --- | --- |
| `get_blueprint_state_v1` | yes | yes | read players and state; no pin, no write |
| `prepare_blueprint_sync_v1` | yes | no | the same answer plus a read pin |
| `commit_blueprint_import_v1` | yes | no | one automatic acquisition from LIVE, with migration 007 also from HOTFIX |
| `get_blueprint_index_v1` (migration 009) | yes | no | the active LIVE catalog as a list to recognise finds by |
| `get_crew_blueprint_view_v1` | yes | yes | holders in one crew, seen as one own player |
| `end_desktop_session_v1` | yes | no | sign-out of the desktop client |
| `set_blueprint_sync_v1` (migration 003) | no | yes | switch for the automatic takeover |
| `set_blueprint_state_v1`, `set_player_crew_membership_v1`, `create_player_v1`, `revoke_player_v1`, `move_blueprint_state_v1` | no | yes | explicit changes by the user |

`mark_blueprint_owned`, `unmark_blueprint_owned` and `get_active_crew_blueprint_status` keep their signature and
always answer `CLIENT_UPGRADE_REQUIRED`. A web version from before the switch reads the previous table directly, so
it would confirm changes that it can never show.

Call: `POST /rest/v1/rpc/<name>` with the publishable key as `apikey` and the user's access token as bearer.

### Read

Request `{"p_contract_version": 1}`. Response:

```json
{
  "contract_version": 1,
  "server_time": "2026-12-22T02:25:32.787Z",
  "account_revision": 3,
  "catalog": { "channel": "LIVE", "dataset": "9.9.9-live.1" },
  "target_rules": { "unassigned_allowed_as_new_target": false },
  "sync_areas": { "BLUEPRINTS": true },
  "players": [{ "game_account_id": "a7053f50-956b-4b52-8f4e-300a90c1d63c", "handle": "Pilot_One",
    "verification_status": "UNVERIFIED", "link_status": "ACTIVE" }],
  "entries": [{ "blueprint_id": "989d4eac-81af-4992-9414-fd0e1415cc42",
    "source_guid": "abcdef01-0000-4000-8000-000000000001",
    "game_account_id": "a7053f50-956b-4b52-8f4e-300a90c1d63c", "state": "OWNED",
    "crew_visibility": "PLAYER_CREW", "state_changed_at": "2026-12-22T02:25:32.776Z",
    "recording_provenance": "WATCHER", "technical_source": "GAME_LOG_LIVE", "acquisition_provenance": "UNKNOWN" }]
}
```

Revoked players and their entries stay in the list with `link_status: "REVOKED"`. `game_account_id: null`
marks an entry without a player. `verification_status` is `VERIFIED` or `UNVERIFIED`, nothing else.

### Prepare

Request `{"p_contract_version": 1}`. The answer of *Read* plus:

```json
{ "read_pin": "bp1_136b9ef80db4a42c8ede309d9d62b584",
  "pin_issued_at": "2026-12-22T02:25:32.761Z", "pin_expires_at": "2027-01-21T02:25:32.761Z" }
```

Call it for one new, clearly assigned LIVE acquisition (or an explicit import), never for display, rescan or
archive. At most 120 per hour and account. A pin works once, for this account, this revision and this catalog.

### Commit

```json
{
  "p_contract_version": 1,
  "p_operation_id": "01a29b91-7c62-7de2-98ea-978bc11ce309",
  "p_read_pin": "bp1_136b9ef80db4a42c8ede309d9d62b584",
  "p_target_game_account_id": "a7053f50-956b-4b52-8f4e-300a90c1d63c",
  "p_entries": [{ "source_guid": "abcdef01-0000-4000-8000-000000000001", "recording_provenance": "WATCHER",
    "technical_source": "GAME_LOG_LIVE", "acquisition_provenance": "UNKNOWN", "observed_at_client": null }],
  "p_readd_refs": []
}
```

```json
{
  "status": "COMMITTED",
  "operation_id": "01a29b91-7c62-7de2-98ea-978bc11ce309",
  "new_revision": 3,
  "counts": { "accepted": 1, "no_change": 0, "rejected": 0 },
  "results": [{ "ref": { "source_guid": "abcdef01-0000-4000-8000-000000000001" },
    "blueprint_id": "989d4eac-81af-4992-9414-fd0e1415cc42", "result": "ACCEPTED", "effect": "ADDED" }]
}
```

- Phase 1 takes exactly one entry for one own active player. Unknown keys are refused, so no log line, local
  id or name can be sent.
- `result` is `ACCEPTED`, `NO_CHANGE` (already owned) or `REJECTED` with `reason` `UNKNOWN_BLUEPRINT`,
  `READD_CONFIRMATION_REQUIRED` or `PROVENANCE_NOT_ALLOWED`. All three are final for this operation.
- State, history, revision, used pin and stored answer are written in one transaction or not at all.

**Repetition.** After a lost response send the identical request again, also with a pin that has expired
since. The stored answer comes back unchanged. The same `p_operation_id` with other content is
`IDEMPOTENCY_CONFLICT`. Create the operation id (UUIDv7) once per acquisition and store it before sending.

**`REVISION_CONFLICT` and the other `RELOAD` errors.** Nothing was written. Prepare again and send a new operation.

### Switch

`set_blueprint_sync_v1` takes `p_contract_version`, `p_operation_id` (UUIDv7) and `p_enabled` (boolean) and answers
`{ status, operation_id, result: ACCEPTED | NO_CHANGE, enabled, new_revision }`. Only a web session may call it.
The desktop reads the value from `sync_areas.BLUEPRINTS` in the answers of state and prepare.

- Off: a commit is refused with `SYNC_AREA_DISABLED`, also one that was prepared before. Existing entries and
  changes by hand are not affected.
- On again: every pin from before or during the pause ends in `SYNC_GENERATION_CHANGED`.
- The server cannot know when a find was made. The desktop must therefore drop every find it could not send
  because of `SYNC_AREA_DISABLED`, and every find made while the value was `false`. It must not prepare again for them.
  The counter below shows a pause that lies between two reads.

### Counter and window

Migration 004. The answers of *Read* and *Prepare* both carry, from the same transaction as `sync_areas` and `read_pin`:

```json
{ "sync_generation": 7,
  "acquisition_window": { "area": "BLUEPRINTS", "channel": "LIVE", "dataset": "9.9.9-live.1",
    "opened_at": "2026-01-01T00:00:00.000Z", "valid_until": "2026-01-02T00:00:00.000Z",
    "source": "synthetic-test", "status": "OPEN" } }
```

- `sync_generation` starts at 0, only rises and is compared for equality only. It rises when the switch goes off or
  on, when a release is opened, replaced or withdrawn, and when the active LIVE dataset changes, also there and back.
  A call without effect and a pure extension of `valid_until` do not change it. A release running out does not change
  it either; `valid_until` and `status` show that.
- `acquisition_window` is `null` without a release for the active LIVE dataset. `status` is `OPEN`, `PENDING`,
  `EXPIRED` or `REVOKED`. Only `OPEN` allows the takeover; missing fields and unknown values block.
- A find belongs to the release when `opened_at` <= event < `valid_until`. The server does not learn the time of the
  event, so the desktop checks this against the time in the answers. What the server proves is the time of the booking;
  the time and origin of a find stay a claim of the client.
- A release never begins before it is entered. A dataset that stops being active loses its release, and a catalog
  change never opens one, not even when the same dataset comes back.
- A pin is bound to the counter and the open release. Commit answers in this order: stored answer, unknown or used
  pin, `SYNC_AREA_DISABLED`, `ACQUISITION_WINDOW_CLOSED`, `SYNC_GENERATION_CHANGED`, then `PIN_EXPIRED`,
  `OPERATION_ID_STALE`, `REVISION_CONFLICT` and the rest.
- A release begins at the next full millisecond, so it can answer `PENDING` for a moment right after it was entered.
  The change to `OPEN` does not raise the counter, and a pin issued before it never becomes valid. Prepare only after
  an answer with `OPEN`, and check `status` in the answer of prepare as well.
- `DISCARD` means: read the state again, drop the old find, never prepare it again. This differs from `RELOAD`.

A release is entered by the database owner, never by the app; no application role may call these functions:

```sql
SELECT private.blueprint_window_open('<active LIVE dataset>', '<end, UTC>', '<source>' [, '<begin, now or later>']);
SELECT private.blueprint_window_extend('<later end, UTC>');
SELECT private.blueprint_window_close();
```

### LIVE and HOTFIX

Migration 007. HOTFIX is a second place a find may come from. Catalog, release, counter, revision and the entry per player
are the same as for LIVE; there is no list of HOTFIX builds. The answers of *Read* and *Prepare* carry two more fields:

```json
{ "supported_watcher_sources": ["GAME_LOG_LIVE", "GAME_LOG_HOTFIX"],
  "catalog_revision": "cat1_d393e6fe6ed89e738e02c9f88ac3f50f" }
```

- `supported_watcher_sources` lists what a commit accepts as `technical_source` of a `WATCHER` entry. Without the field
  only `GAME_LOG_LIVE` is accepted. A HOTFIX find is never sent again as LIVE. The list opens nothing: the switch and the
  release decide, and `acquisition_window.channel` stays `LIVE`.
- Every other source, PTU included, is `INVALID_INPUT` / `NONE`, and nothing is stored.
- The entry and its history keep the origin of the find that added it. The same blueprint from the other channel is
  `NO_CHANGE` and does not touch the origin. A removed blueprint stays removed for both.
- `catalog_revision` is opaque and changes with every change of the catalog rows of the active dataset, also under the same
  version and also when somebody writes them directly instead of through the import. It changes in the same write, and no
  value comes back. An import or update that changes nothing keeps it. The desktop may use it to read its index again. A pin
  is bound to it: after a change commit answers `CATALOG_MISMATCH` / `RELOAD`, so a find is never booked by an assignment to
  a previous content. A pin from before 007 is answered the same way.
- After the way back of 007 a find that was prepared but not yet sent is refused with `SYNC_GENERATION_CHANGED` / `DISCARD`,
  one from HOTFIX with `INVALID_INPUT` / `NONE`. Stored answers can still be fetched.
- That the release stays open during such a correction needs migration 006. Without it the import ends the release and an
  old pin is refused with `DISCARD`.
- An automatic find is only booked when the catalog holds its GUID as `VALID`. An entry marked `REVIEW_REQUIRED` answers
  `UNKNOWN_BLUEPRINT`, now for LIVE as well.
- A blueprint that leaves the catalog keeps its entry and history, but the crew view, which reads the active catalog, no
  longer shows it. When the GUID comes back, the entry counts again without a new event. This is no removal by the user.

### Index

Migration 009. Different versions of the catalog on the disk of the desktop and on the server do not prevent a takeover: the
server looks up the `source_guid` in the active LIVE catalog and nothing else. So that the desktop recognises finds by the same
catalog, it can fetch the index of it. Request `{"p_contract_version": 1, "p_known_revision": "cat1_…"}`, the second value `null`
or absent without a copy:

```json
{ "schema_version": 1, "channel": "LIVE", "dataset": "9.9.9-live.1",
  "catalog_revision": "cat1_d393e6fe6ed89e738e02c9f88ac3f50f", "count": 1, "sha256": "…", "unchanged": false,
  "entries": [{ "source_guid": "abcdef01-0000-4000-8000-000000000001", "source_tag": "…", "product_entity_class": "…",
    "product_name": "…", "review_state": "VALID" }] }
```

- One answer is one state of the catalog, complete, with the same `catalog_revision` as *Read* and *Prepare* at that moment.
  With `unchanged: true` the known revision is still the current one, and `entries` is absent.
- `entries` holds every blueprint, also `REVIEW_REQUIRED`: never booked, but it can make a name ambiguous. `product_name` is
  English and may be `null`. The source has no localisation keys; the desktop connects its own by GUID.
- `sha256` is over UTF-8 lines, fields separated by a tab, each line ended by a line feed: first `vector-blueprint-index-v1`,
  `channel`, `dataset`, `catalog_revision`, `count`; then per entry in the given order (by GUID) `source_guid`, `source_tag`,
  `product_entity_class`, `product_name` (empty for `null`), `review_state`.
- A find goes on only when *Prepare* names the `catalog_revision` of the index it was recognised by. Otherwise the find ends and
  is never prepared again; new finds work with the new index. A version that becomes active again has a new revision.
- Only a running session of the desktop client may call it. The release and the switch do not matter for reading, and the index
  allows nothing. Without an active catalog, or when rows of it are missing, it answers `CATALOG_MISMATCH` / `RELOAD`; the
  desktop keeps its last checked copy. A server without 009 answers 404 with `PGRST202`; then the comparison of versions stays.

### Crew view

Request `{"p_contract_version": 1, "p_group_id": "…", "p_game_account_id": "…"}`. The player is named because
one user can have several players in different crews. This is an addition to G2 §7.1. Per blueprint:

```json
{ "blueprint_id": "…", "source_guid": "…", "self_owned": false,
  "holders": [{ "nickname": "Pilot", "handle": "Pilot_One", "confirmed": false }] }
```

`confirmed` is derived from the current check of the RSI profile. It is a label: it never adds or removes a
holder. Unknown, archived and foreign crews and foreign players all answer `CREW_ACCESS_DENIED`.

`complete` is always `false` in this version. Nothing records whether a player has entered everything, so an empty
list of holders means *no known holder*, not *nobody has it*. An active catalog says nothing about that. The field
stays in the contract; a later version may set it once there is a reliable source.

### Assign entries without a player (web only)

```json
{ "p_contract_version": 1, "p_operation_id": "01a29b91-7c62-7de2-98ea-978bc11ce309", "p_expected_revision": 3,
  "p_from_game_account_id": "UNASSIGNED", "p_to_game_account_id": "a7053f50-956b-4b52-8f4e-300a90c1d63c",
  "p_blueprint_ids": ["989d4eac-81af-4992-9414-fd0e1415cc42"] }
```

The answer has the form of *Commit*, with one result per blueprint: `ACCEPTED` / `MOVED`, or `REJECTED` with
`TARGET_STATE_EXISTS` (the player has an entry already, also a removed one; both stay as they are) or `NOT_FOUND` (no
owned entry without a player). An accepted entry is moved, not copied, and keeps its origin. At most 2000 per call. Any
other source than `UNASSIGNED` is `TARGET_NOT_ALLOWED`; a foreign or revoked player is `LINK_NOT_ALLOWED` or
`LINK_REVOKED`. Repetition works as in *Commit*. There is no way back to `UNASSIGNED` and no move between players.

## Errors

HTTP 400, or 403 for `AUTH_REQUIRED` (401 without any token), with `message` = code, `hint` = action and
`details` = JSON text.

| Action (`hint`) | Codes |
| --- | --- |
| `RELOGIN` | `AUTH_REQUIRED` |
| `RELOAD` | `PIN_INVALID`, `PIN_EXPIRED`, `REVISION_CONFLICT`, `CATALOG_MISMATCH`, `OPERATION_ID_STALE`, `IDEMPOTENCY_CONFLICT`, `LINK_NOT_ALLOWED`, `LINK_REVOKED`, `TARGET_NOT_ALLOWED` |
| `DISCARD` | `SYNC_GENERATION_CHANGED`, `ACQUISITION_WINDOW_CLOSED` |
| `RETRY_LATER` | `RATE_LIMITED` (`details.retry_after_s`) |
| `ENABLE_SYNC` | `SYNC_AREA_DISABLED` |
| `UPGRADE` | `CLIENT_UPGRADE_REQUIRED`, `OPERATION_ID_INVALID` |
| `NONE` | `INVALID_INPUT`, `TOO_MANY_ITEMS`, `CHANNEL_NOT_SUPPORTED`, `CREW_ACCESS_DENIED` |

No answer at all: repeat the identical request.

## Sessions

Every function checks the session in `auth.sessions`: it exists, belongs to the user, is at most 90 days old
and was used within 30 days, and the user is not banned. Sign-out and withdrawn consent therefore count at the
next call, not when the access token expires. A session from an OAuth client counts only for the client named in
`private.blueprint_desktop_client`. That table starts empty, so no desktop session works before it is filled.
Prepare and commit accept only a session of that desktop client. A web session, another OAuth client and an ended
session get `AUTH_REQUIRED` / `RELOGIN` in both, before a pin is issued and before a stored answer is repeated. The
origin `WATCHER` therefore follows from the way the entry came in. The two fields in the request are only checked and
prove nothing: whether a find came from LIVE or HOTFIX is the statement of the desktop. The web adds blueprints with `set_blueprint_state_v1` (`MANUAL` / `WEB_UI`).
The device link for assets is no Supabase session and never reaches these functions.

An access token remains an ordinary user token for everything outside this contract, under the existing row
policies, until it expires (one hour by default), also after sign-out. What ends what:

| Action | Ends |
| --- | --- |
| "Abmelden" | this browser session |
| "Auf allen Geräten abmelden" | every browser and every desktop session of the account |
| "Vector Desktop abmelden" on the security page | the consent, and with it the desktop on **every** device; browsers stay |
| `end_desktop_session_v1` | the one desktop session that calls it |
| Withdrawing a device link | asset access of that device only |

The web shows a sign-out as done only after Supabase Auth confirmed it. Without an answer the browser keeps its session
and offers a repetition. If this session had already ended, "all devices" is reported as not done. The desktop client must sign out with `end_desktop_session_v1` and then delete its
tokens.

## Alignment with draft v0.6

| Rule | Here |
| --- | --- |
| BS-PIN-02 | extended: a new, clearly assigned LIVE acquisition may prepare too; reading still never does |
| BS-CLI-02 (§16) | the client prepares per acquisition, not per display or rescan |
| AS-38 | commit without a pin of an own prepare call stays refused |
| Payload | no fields of the dropped transition for old data; one entry; `p_readd_refs` empty |
| BS-OPID-09, AS-53, BS-CLI-07 | narrower: a find that was refused or made while the sync was off is never taken over automatically later; only an entry by hand remains |
| G2 §7.1 | request with player, holders with `confirmed`, `complete` (always `false` for now) and `catalog` added |
| §7.6 | `move_blueprint_state_v1` with source `UNASSIGNED` only |
| BS-CUT-01 | **deviates**: no previous row is taken over and the previous functions refuse instead of using the new state, because the previous web also reads the table directly |

## Not included

Used pins and stored operations have no cleanup job. Accounts
without a player keep personal entries but show nothing to a crew.
