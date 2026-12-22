// Two ordinary accounts from the first player to signing in again. Written once
// and run twice: tests/player-creation.test.mjs (database functions in PGlite)
// and tests/integration/player-creation/run.mjs (real sign-ins over HTTP).

import assert from 'node:assert/strict'
import { uuid7 } from './blueprint-sync-fixture.mjs'

const v1 = { p_contract_version: 1 }
export const create = handle => ({ ...v1, p_operation_id: uuid7(), p_handle: handle })

/** `h`, `c`, `i`: helpers of the blueprint sync, the crew management and the inventory. */
export async function twoAccounts(d, h, c, i) {
  const [a, b] = [await h.person(), await h.person()]
  const stored = account => d.sql(`SELECT handle, normalized_handle, verification_status, verification_method, is_primary
    FROM public.game_accounts WHERE user_id = $1 ORDER BY created_at, id`, [account.user.id])

  // Mixed case and spaces: shown as typed, compared in one form.
  const request = create('  Synth-MiXed_One ')
  const first = await h.ok(a.session, 'create_player_v1', request)
  assert.deepEqual(await h.ok(a.session, 'create_player_v1', request), first, 'the same request again books nothing')
  const a1 = first.game_account_id
  const row = { handle: 'Synth-MiXed_One', normalized_handle: 'synth-mixed_one', verification_status: 'UNVERIFIED',
    verification_method: 'NONE', is_primary: false }
  assert.deepEqual(await stored(a), [row])
  for (const again of ['Synth-MiXed_One', 'SYNTH-MIXED_ONE', ' synth-mixed_one ']) {
    await h.fails(a.session, 'create_player_v1', create(again), 'PLAYER_ALREADY_LINKED', 'RELOAD')
  }
  const same = await Promise.all(['Synth-Two', 'SYNTH-TWO'].map(handle => d.rpc(a.session, 'create_player_v1', create(handle))))
  assert.deepEqual(same.map(r => r.error?.code ?? 'ok').sort(), ['PLAYER_ALREADY_LINKED', 'ok'], 'at the same time: one player')
  for (const wrong of ['', '   ', 'x'.repeat(61), 5, null]) await h.fails(a.session, 'create_player_v1', create(wrong), 'INVALID_INPUT')
  await h.fails(null, 'create_player_v1', create('Synth-Nobody'), 'permission denied for function create_player_v1')
  assert.equal((await stored(a)).length, 2)
  // Another account may use the same name; nothing tells it about the first.
  const b1 = await h.addPlayer(b.session, 'synth-mixed_ONE')
  assert.deepEqual(await stored(b), [{ ...row, handle: 'synth-mixed_ONE' }])

  // Crew, own 14 SCU, of which 10 are shared.
  const crew = await c.create(b.session, 'Rot')
  await h.join(b.session, crew, b1)
  await i.activate(a, crew)
  const outside = () => h.fails(a.session, 'get_crew_inventory_v1', v1, 'ACTIVE_GROUP_NOT_ALLOWED')
  await outside()
  await c.join(b, crew, a, a1)
  const { lot_id: ten } = await i.add(a.session, a1, 10)
  await i.add(a.session, a1, 4, true)
  const sums = async () => [await i.mine(a.session, a1), await i.total(a, crew), await i.total(b, crew)]
  assert.deepEqual(await sums(), [14, 10, 10])
  await i.setPrivate(a.session, a1, ten, true)
  assert.deepEqual(await sums(), [14, 0, 0])
  await i.setPrivate(a.session, a1, ten, false)
  assert.deepEqual(await sums(), [14, 10, 10])

  // Foreign changes are refused, for lots and for players.
  const lot = await i.find(a.session, a1, ten)
  await h.fails(b.session, 'update_inventory_lot_v1', i.edit(lot, { p_quality: 1 }), 'LOT_NOT_FOUND')
  await h.fails(b.session, 'set_inventory_lot_private_v1', { ...i.target(lot), p_private: true }, 'LOT_NOT_FOUND')
  await h.fails(b.session, 'delete_inventory_lot_v1', i.target(lot), 'LOT_NOT_FOUND')
  await h.fails(b.session, 'add_inventory_lot_v1', await i.lot(a1, 1), 'LINK_NOT_ALLOWED')
  await h.fails(b.session, 'revoke_player_v1', { ...v1, p_operation_id: uuid7(), p_game_account_id: a1,
    p_expected_revision: await h.revision(b.session) }, 'LINK_NOT_ALLOWED')
  assert.deepEqual(await i.find(a.session, a1, ten), lot)

  // Leaving the crew keeps the own stock.
  await c.call(a.session, 'leave_crew_v1', { p_group_id: crew })
  await i.activate(a, crew)
  await outside()
  assert.deepEqual([await i.mine(a.session, a1), await i.total(b, crew)], [14, 0])

  // Signing in again: the previous session is over, everything is still there.
  await d.logout(a.session)
  await h.fails(a.session, 'get_my_inventory_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
  const session = await d.login(a.user)
  assert.equal(await i.mine(session, a1), 14)
  assert.deepEqual((await h.state(session)).players.map(p => p.handle).sort().map(s => s.toLowerCase()), ['synth-mixed_one', 'synth-two'])
  await h.fails(session, 'create_player_v1', create('synth-MIXED_one'), 'PLAYER_ALREADY_LINKED')
  await h.revoke(session, a1)
  await h.addPlayer(session, 'Synth-Mixed_One')
}
