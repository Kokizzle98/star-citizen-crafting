# Inventory: stock per player and private lots

`005_player_lots_and_private.sql` needs `inventory/001` to `004`, `blueprints/001` and `002` and `crews/001`. Not applied anywhere
by being here; see `docs/frozen/DB_ENVIRONMENT_GOVERNANCE_V1_3.md`. The web version of the same change needs it, and the
previous web version cannot write after it: deploy both together.

## Data

- `game_account_id`: the player a lot belongs to. The foreign key includes the account, so a lot can never point to a
  player of another account. `NULL` only for lots from before.
- `is_private`: seen by its owner only. Without a player a lot is always private (`CHECK`).
- `revision`: goes up with every change of a lot.
- `id` stays the stable reference of a lot. An edit or a change of visibility keeps it. If an edit makes a lot equal to
  another one, both are joined into the existing lot and the edited id ends.

Lots from before are kept unchanged, private and without a player. The migration assigns nothing, also not by a matching
name. The owner assigns them in the app.

There is one inventory per player, for LIVE. No column names a channel, and nothing here reads PTU data.

## Functions

For signed-in web sessions only (`authenticated`). Desktop sessions and `anon` are refused. Signed-in users have no direct
access to the table any more; `add_or_merge_inventory_lot` and `update_or_merge_inventory_lot` are closed because they
know no player.

| Function | Result |
| --- | --- |
| `get_my_inventory_v1(version, player)` | own players, lots of the chosen or only player, lots without a player |
| `get_crew_inventory_v1(version)` | name of the active crew and its shared lots, without visibility. `player_id` is the internal, stable id of the player (opaque, visible to the crew), `player_name` its name; the id of the sign-in account is not returned |
| `get_inventory_materials_v1(version)` | the materials that can be booked, each `count` or `volume`, and the LIVE dataset they come from |
| `add_inventory_lot_v1` | `CREATED` or `MERGED` |
| `update_inventory_lot_v1` | `UPDATED` or `MERGED` |
| `set_inventory_lot_private_v1` | `PRIVATE` or `SHARED`; changes nothing else |
| `delete_inventory_lot_v1` | `DELETED` |
| `assign_inventory_lots_v1` | `ASSIGNED`; up to 1000 lots, all or none, they stay private |
| `get_active_group_inventory()` | as before, shared lots only |

- Every change takes an operation id (UUIDv7). The same id with the same content returns the first result and books
  nothing again; other content is `IDEMPOTENCY_CONFLICT`.
- Every change of an existing lot takes the revision it is based on. If the lot has another one: `LOT_CHANGED`.
- Lots are joined only with the same player, material, quality, location, visibility and a compatible unit. If several
  lots fit: `LOT_TARGET_AMBIGUOUS`; `p_separate` stores an own lot instead.
- The crew sees a lot if it is shared, its player is active and takes part in the active crew, and the account is a
  member. Each lot counts once. This is evaluated at every read, so leaving, removal and the switch apply to the next one.
- The caller needs an own player in that crew: `PLAYER_NOT_IN_CREW`.

## Material and unit

The database decides, so a direct call of a function is checked like the form. `add_inventory_lot_v1` and
`update_inventory_lot_v1`, also when they join lots, accept only

- a material that a recipe of the ACTIVE LIVE dataset in `scmdb_blueprint_catalog` names, written exactly like there;
- a unit of its kind: `ITEM` in `COUNT`, `RESOURCE` in `SCU`, `cSCU`, `mSCU` or `µSCU`.

Otherwise nothing is booked: `MATERIAL_UNKNOWN`, `UNIT_NOT_ALLOWED_FOR_MATERIAL_KIND`, `MATERIAL_UNIT_UNKNOWN` (named in
both ways) or `MATERIAL_CATALOG_UNAVAILABLE` (no ACTIVE LIVE dataset; PTU never steps in). There is no list of materials
to maintain: the catalog sync brings them, and the web reads the same source through `get_inventory_materials_v1`.
`tests/inventory-materials.test.mjs` proves for the current LIVE data that the recipes name exactly the materials SCMDB
lists. A material that appears only outside the recipes could not be entered; the test fails then.

A lot from before with an unknown material or the wrong unit stays as it is. It cannot be edited or increased. Assigning,
hiding, sharing and deleting it need no catalog, because they book no quantity.

## Removed players

Removing a player (`revoke_player_v1`) deletes no lot and moves none. The lots keep their player, are left out of every
crew at the next read, and cannot be read or changed by anybody; `get_my_inventory_v1` returns only their number
(`removed_player_lots`). The web says so before the removal, with the number of lots. A new player with the same name is
another player and starts empty.

They are kept until the account is deleted, which removes them with it. No other period is defined. No function brings a
removed player or its lots back; doing it by hand in a hosted database would be a separate, approved step for one named
player, after its identity is checked. Whether there will be such an offer, and a period after which the lots are deleted,
is an open decision of the owner.

## Way back

`005_rollback.sql` restores the previous functions, policies and grants exactly, from `private.inventory_before_005`. It
stops without a change (`INVENTORY_ROLLBACK_REFUSED`) as soon as one lot belongs to a player, because the previous
functions would show private lots to the crew. After that point the way is a new migration.

## Before a hosted database

The table, its policies and `get_active_group_inventory()` are not repository migrations. The migration checks what it
assumes and stops on a difference, also if another function or a view reads the table. Compare first, in a read-only step.

## Connection points for later work

Nothing of this exists yet, and nothing here prepares a booking.

- Suggestions from the desktop client: a suggestion names a player (`game_account_id`) and is confirmed in the web app;
  the confirmation calls `add_inventory_lot_v1`. Desktop sessions stay refused by the functions above.
- Offers (UEX): refer to the lot `id` and the `revision` they are based on. An offer needs the confirmed player; the
  inventory does not. A lot that was joined or deleted ends the reference, so an offer must check it before publishing.
- Reservations: an own table with lot `id` and amount. Only then changing and deleting must respect reserved amounts.
- Fabricator: reads `get_crew_inventory_v1`. Consumption would be an own function in one transaction with the
  reservations.
