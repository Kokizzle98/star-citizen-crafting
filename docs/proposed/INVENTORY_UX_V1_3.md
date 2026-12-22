# VECTOR Inventory UX v1.3

**Status:** PROPOSED  
**Version:** 1.3  
**Base Commit:** `22a1ff3` (`develop`)  
**Authority Scope:** INVENTORY_UX  
**Approved By:** pending project_owner approval  
**Supersedes:** none while PROPOSED; after approval intended to amend `INVENTORY_UX_V1_2.md`  
**Scope:** visible German names; stock per player; private lots

## 1. Purpose

The owner decided the visible names of the main areas. `INVENTORY_UX_V1_2.md` is FROZEN, stays unchanged and still
uses the previous names. This draft lists the differences so that they can be decided before the merge. Until then
v1.2 is binding. The same holds for the owner decisions of 2026-12-22 on stock per player and private lots (section 3).

## 2. Names

| Name in v1.2 | Visible name | Sections of v1.2 |
| --- | --- | --- |
| Dashboard | Übersicht | 13.1 |
| Inventory (main navigation) | Inventar | 13.1 |
| Mein Inventory | Mein Inventar | 3, 3.1, 9.1, 13.1, 13.2, 18 |
| Crew Inventory | Crew-Inventar | 3, 3.1, 9.1, 9.2, 13.1, 13.2, 17, 18 |
| In Mein Inventory bearbeiten | In Mein Inventar bearbeiten | 1, 3, 3.1 |

Blueprints, Fabricator, Fleet and Trading keep their names, and "Lot" stays the term for a single position.

## 3. Stock per player and private lots

The local implementation is `database/migrations/inventory/005_player_lots_and_private.sql`; its README has the details.

| Rule in v1.2 | New rule | Sections of v1.2 |
| --- | --- | --- |
| Merge key: same user, material, quality, location, compatible unit | Same player instead of same user, and same visibility. If several lots fit, none is chosen; the person can store a separate lot | 7, 12 |
| Quick Add is for the user's own inventory | It is for one own active player. With several players the person chooses; none is preselected. No crew, main player or RSI confirmation is needed | 3, 16 |
| Crew Inventory shows the lots of the crew | It shows the shared lots of players that take part in the active crew. Private lots are left out for everyone, their owner included | 2, 3, 9.2 |
| Quick Add fields | One more field, the private switch, shared by default, with the text who will see the lot | 3 |
| The edit symbol opens the lot on Mein Inventory | It also names the player of the lot | 3.1 |

Additions, on which v1.2 is silent:

- One private switch per lot on Mein Inventar only. It changes the visibility and nothing else, and never merges lots.
- Lots from before have no player. Only their owner sees them until they are assigned, and they stay private then.
- A change names the state it is based on. A lot changed elsewhere is shown first and replaced only on purpose.
- After saving, Quick Add stays open; location and visibility stay, material, quantity and quality are cleared.

The key set does not change. The private switch has no key of its own and is reached with Tab.

## 4. Unchanged

Every other rule of v1.2 carries over word for word: pages, keys and their order, level model, quality tiers, exact
amounts and units, location rules. Addresses (`/vector/inventory`, `/vector/inventory/crew`) do not change; an optional
`player` parameter names the chosen player.

## 5. Before freezing

The owner decides whether this becomes a full-document successor, as with v1.1 and v1.2, or an amendment. A
full-document successor takes v1.2 and replaces only the points of sections 2 and 3.
