# Crew management

`002_archived_crew_leave_v1.sql` (also **not applied anywhere**, needs 001) lets a member leave an archived crew: it
replaces `leave_crew_v1` and adds `get_my_archived_crews_v1`. The rest of this file describes both.

`001_crew_management_v1.sql` is a repository migration, **not applied to any hosted database**. It needs
`../blueprints/002_player_blueprint_sync_v1.sql`. It adds functions only: no table, no changed policy, no changed
table grant. The older functions closed by `../security/002` stay closed.

The crew tables (`groups`, `group_members`, `group_invites`, `crew_audit_log`) exist in the hosted databases but
not as repository migrations. The migration checks the columns it uses and stops if one is missing. The tests
build these tables from `tests/crew-management-fixture.mjs`; compare them with the target before applying.

## Functions

All take `p_contract_version` = 1. All except the two reads take `p_operation_id` (UUIDv7) and return the stored
result when the same operation is sent again. Only a web session may call them; a desktop session is refused.
People are named by nickname. No function accepts or returns the internal id of another account.

| Function | Who |
| --- | --- |
| `get_my_crews_v1` | everybody: own crews, own open invitations |
| `get_my_archived_crews_v1` | everybody: own memberships in archived crews, only to leave them |
| `get_crew_v1` | members; open invitations only for OWNER and ADMIN |
| `set_my_nickname_v1` | everybody, once |
| `create_crew_v1` | everybody; the creator becomes OWNER, no player joins by itself |
| `update_crew_v1`, `invite_crew_member_v1`, `revoke_crew_invite_v1` | OWNER, ADMIN |
| `respond_crew_invite_v1` | the invited account |
| `change_crew_role_v1` | OWNER, ADMIN: MEMBER to ADMIN and back, never the own role |
| `transfer_crew_ownership_v1` | OWNER, to an existing member |
| `remove_crew_member_v1` | OWNER: ADMIN and MEMBER; ADMIN: MEMBER |
| `leave_crew_v1` | everybody except the last OWNER |

One own player joins or leaves with the existing `set_player_crew_membership_v1`.

## Rules

- Accepting names at least one own active player. Membership, players, closed invitation and active crew are one
  transaction. No player needs an RSI confirmation.
- OWNER is only given by a transfer. The previous owner becomes ADMIN.
- Leaving and removing end the membership of the account and of all its players in this crew. Ownership of
  blueprints, other crews and desktop bindings stay. Coming back needs a new invitation and a new choice.
- The active crew is kept while it is valid. Otherwise the accepted crew becomes active. Leaving replaces the active
  crew only when it is the one that is left: by the crew joined first, or by none. Creating a crew makes it active.
- An archived crew refuses every change except leaving. The last OWNER stays, because it cannot be handed over either.
  An invitation to it can only be declined. Nobody is removed automatically.
- Inviting tells OWNER and ADMIN whether a nickname exists. There is no search and no other detail.
- Changes are written to `crew_audit_log`. A single player joining or leaving is not, as before.

## Way back

`002_archived_crew_leave_v1.rollback.sql` can be used at any time. It puts `leave_crew_v1` of 001 back and removes
`get_my_archived_crews_v1`; no row changes. An archived crew can then not be left any more, and the web says that archived
crews could not be loaded. Who has left stays out: the script does not bring a membership back, and an archived crew takes
no invitation. `crew_audit_log` shows who left which crew and when, but neither the role nor the players, so restoring
one membership needs a backup or the decision of a person. 002 can be applied again afterwards.

001 has no script of its own. It adds functions only, so a fault is corrected by a further migration.

## Locks

Locks are taken in one order: blueprint account rows by user id, the crew row, then the rest. The crew row
serializes all changes of one crew, so accepting and withdrawing at the same time gives exactly one result, and
two owners leaving at the same time cannot leave the crew without one.

## Tests

`tests/crew-management.test.mjs` and `tests/phase1-way-back.test.mjs` (part of `npm test`) and `tests/integration/crew-management/`.
