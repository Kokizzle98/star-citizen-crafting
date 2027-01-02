# Identity migrations - STAGING ONLY

Source of truth: VECTOR_PREFLIGHT_V1.zip. Execute 010 through 050 only after read-only prechecks against a staging clone. 055 remains disabled unless the real Citizen iD provider and exact redirects are verified. Do not execute these files against production as part of Phase 1 code upload.

The paragraph above describes the older numbered set. `001_rsi_profile_verification.sql` is separate from it.

# RSI profile check

`001_rsi_profile_verification.sql` is a repository migration, **not applied to any hosted database**. It needs
`../blueprints/002_player_blueprint_sync_v1.sql`. User help: `/hilfe/rsi-verifizierung`.

## What a confirmation is for

| Needs a confirmed player | Never needs one |
| --- | --- |
| public offers, external sales, the label "bestätigt" | sign-in, blueprints, sync, own inventory, crews and crew roles |

`private.player_sale_check(user, player)` is the only rule for sales. No sales function exists yet; every
future one has to call it inside its own transaction, for each change and repetition. It accepts only the named
own active player with status `VERIFIED`. A primary player, another confirmed player or a crew role never
replaces it. A provider's own permission comes on top.

Known gap: `add_or_merge_inventory_lot` still requires a confirmed primary player. The inventory package has to
remove that. The confirmation adds no new inventory restriction.

## Flow

1. The user requests a code for one own active player (`start_player_verification_v1`). Only this answer
   contains the clear code (`VECTOR-` and 128 random bits). The database keeps its SHA-256.
2. The user puts the code as its own line into the public RSI biography and clicks "Jetzt verifizieren".
3. The web server calls `begin_rsi_profile_check_v1`, which counts the attempt and returns the handle. The
   server sends exactly one anonymous GET to `https://robertsspaceindustries.com/en/citizens/{handle}`: no
   cookies, no redirects, no cache, 12 seconds, 512 000 bytes, HTML only.
4. It reads the page address, the field "Handle name" and the one biography field, and reports only the handle
   and the SHA-256 of code-shaped lines (`finish_rsi_profile_check_v1`). It never learns the expected value.
5. The database checks session, owner, player, deadline, request, handle and code again and confirms.

Not stored and not logged: the clear code, the biography, the page. The web server is trusted to report the
page truthfully; its two functions are open to `service_role` only.

## Limits and deletion

| Rule | Value |
| --- | --- |
| Code valid | 15 minutes, one open request per player |
| New codes | 10 per hour and account |
| Checks | 10 per code, at least 10 seconds apart |
| Pause for everybody after RSI answers 403 or 429 | 1 hour |
| Check value (hash) deleted | when the request closes; after expiry with the next code request of any user |
| Closed requests deleted | after 7 days, with the next code request of any user |
| Kept | status, method, time; audit row with way (`AUTOMATIC`, `MANUAL`), player, time and reviewer |

There is no scheduler. Without new requests, expired rows stay longer.

## Results

| Code | Meaning | What helps |
| --- | --- | --- |
| `CODE_NOT_FOUND`, `CODE_REPEATED` | not exactly one complete line | correct the biography, check again |
| `WRONG_PROFILE` | profile missing or another handle | compare the handle |
| `UNREADABLE`, `PAUSED` | technical problem | later, or ask for a manual check |
| `RECHECK`, `PROOF_RECORDED`, `CLARIFICATION`, `CONFLICT` | see disputes | see disputes |
| `VERIFICATION_CLOSED`, `VERIFICATION_EXPIRED` | code no longer valid | new code |
| `RATE_LIMITED` | too many attempts | wait |
| `VERIFICATION_DISABLED` | switched off | nothing; not needed for blueprints or crews |

A lost answer is harmless: the page shows the stored status, otherwise the user requests a new code.

## Manual check

Only after a technical problem and only when the user asks. A reviewer opens the public profile and types the
handle and the line that is visible there; the page does not show the expected code. The deadline, dispute and
uniqueness rules are the same. Reviewers are rows of `private.player_verification_reviewers`; the list starts
empty and no function fills it. A reviewer cannot decide about an own player or about a name that one of the
reviewer's own players uses. Removing the row works at the next call.

## Disputes about one handle

- Typing a name, a wrong code, a failed read or an expired code never changes an existing confirmation.
  Unconfirmed names reserve nothing.
- A **valid** proof for a name that another account has confirmed (`VERIFIED` or `STALE`) opens a dispute. Both
  players get the status `CONFLICT`, which counts as unconfirmed everywhere, and the name is reserved. Both
  owners see a notice; neither learns about the other account.
- Both need a new code. Proofs from before do not count and being first does not win.
- Exactly one fresh proof confirms that player when the other side is finished: it left, or it was shown the
  notice and let the agreed period pass. With two proofs, with none, or when the other side had a technical
  problem, the dispute goes to clarification. The same holds when a party was never informed within twice the period.
- `private.player_verification_settings.response_period` is empty: **no period is agreed yet**, so a missing
  proof decides nothing. It has to be decided before public use.
- The same two players do not get a second round; it goes straight to clarification.
- No tool for the clarification exists yet. Until then such a name stays reserved and unconfirmed.
- Blueprints, inventory, crews and roles are never transferred.

A changed handle or a revoked player ends an open request at once. A new handle is a new player.

## Switches

Two switches, both off by default. Both must be on; the one in the database decides.

| Switch | Effect while off |
| --- | --- |
| `private.player_verification_settings.enabled_since` (empty, in the future, or no row) | the database refuses with `VERIFICATION_DISABLED`, whoever calls |
| `RSI_VERIFICATION_ENABLED` is not exactly `true` | the web offers no check and no reviewer page, and reads no profile |

Refused while the database switch is off: requesting a code, starting and finishing a check, asking for a manual check,
listing and deciding manual checks, and the one inner function that sets `VERIFIED`. Periods of disputes do not run and
settle nothing. Application roles have no write access to the player table or to the switch.

Still possible, because it only protects or removes: cancelling a request, reading disputes, revoking a player. Existing
confirmations stay valid, and so does `player_sale_check`. Sign-in, blueprints, sync and crews need no confirmation.

- Switch on (own approval per environment): `UPDATE private.player_verification_settings SET enabled_since = now();`
- Switch off: `UPDATE private.player_verification_settings SET enabled_since = NULL;` A check that is running finishes
  before or is refused.
- Codes from before the last switch-on are void, and dispute periods start again at that time.

The switch does not bind someone who may write to the tables directly as database owner.

When RSI changes its page, checks answer `UNREADABLE` and nobody is confirmed by mistake: switch off, adapt
`lib/players/rsi-profile.ts` and its tests, switch on.

There is no way back script for this migration. While it is switched off it changes nothing for users.

## Before public use

- Prove one read from the hosted web runtime, and that RSI's terms permit the automated read.
- Agree on the response period, the reviewers, the clarification and a support contact.
- Check for names that are confirmed more than once; the unique index refuses them.
