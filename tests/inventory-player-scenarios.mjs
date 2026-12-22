// Behaviour of the inventory per player, written once and run twice:
//   - tests/inventory-player.test.mjs: database functions in PGlite (npm test);
//   - tests/integration/inventory/run.mjs: real sign-ins over HTTP.
// All accounts, players, crews and lots are synthetic.

import assert from 'node:assert/strict'
import { uuid7 } from './blueprint-sync-fixture.mjs'

const v1 = { p_contract_version: 1 }
const micro = scu => String(Math.round(scu * 1_000_000))

/** `h` and `c` are the helpers of the blueprint sync and the crew management. */
export function inventoryHelpers(d, h) {
  let locations
  const i = {
    location: async (name = 'unbekannt') => {
      locations ??= Object.fromEntries((await d.sql('SELECT id, normalized_name FROM public.inventory_locations')).map(l => [l.normalized_name, l.id]))
      return locations[name]
    },
    /** One new lot; `extra` replaces single parameters. */
    lot: async (player, scu, isPrivate = false, extra = {}) => ({
      ...v1, p_operation_id: uuid7(), p_game_account_id: player, p_material: 'Agricium', p_amount_micro_scu: micro(scu),
      p_input_unit: 'SCU', p_quality: 700, p_location_id: await i.location(), p_private: isPrivate, p_separate: false, ...extra }),
    add: async (session, player, scu, isPrivate, extra) =>
      h.ok(session, 'add_inventory_lot_v1', await i.lot(player, scu, isPrivate, extra)),
    own: (session, player = null) => h.ok(session, 'get_my_inventory_v1', { ...v1, p_game_account_id: player }),
    find: async (session, player, lot) => (await i.own(session, player)).lots.find(l => l.inventory_id === lot),
    /** Parameters of an edit that keeps everything `extra` does not name. */
    edit: (lot, extra = {}) => ({
      ...v1, p_operation_id: uuid7(), p_lot_id: lot.inventory_id, p_expected_revision: lot.revision,
      p_amount_micro_scu: lot.amount_micro_scu, p_input_unit: lot.input_unit, p_quality: lot.quality,
      p_location_id: lot.location_id, p_separate: false, ...extra }),
    target: lot => ({ ...v1, p_operation_id: uuid7(), p_lot_id: lot.inventory_id, p_expected_revision: lot.revision }),
    async setPrivate(session, player, lot, value) {
      return h.ok(session, 'set_inventory_lot_private_v1', { ...i.target(await i.find(session, player, lot)), p_private: value })
    },
    async activate(account, group) {
      await d.sql(`INSERT INTO public.user_settings (user_id, active_group_id) VALUES ($1, $2)
        ON CONFLICT (user_id) DO UPDATE SET active_group_id = EXCLUDED.active_group_id`, [account.user.id, group])
    },
    async crew(account, group) {
      if (group) await i.activate(account, group)
      return h.ok(account.session, 'get_crew_inventory_v1', v1)
    },
    sum: lots => lots.reduce((total, lot) => total + Number(lot.amount), 0),
    mine: async (session, player) => i.sum((await i.own(session, player)).lots),
    total: async (account, group) => i.sum((await i.crew(account, group)).lots),
  }
  return i
}

/** The accounts and crews of the acceptance matrix. */
export async function acceptanceSetup(h, c, i) {
  const a = await h.account('A-One', 'A-Two')
  const b = await h.account('B-One')
  const x = await h.account('C-One')
  const [a1, a2] = a.players
  const red = await c.create(b.session, 'Rot')
  await h.join(b.session, red, b.players[0])
  await c.join(b, red, a, a1)
  const blue = await c.create(x.session, 'Blau')
  await h.join(x.session, blue, x.players[0])
  await c.join(x, blue, a, a1)
  const { lot_id: ten } = await i.add(a.session, a1, 10)
  const { lot_id: four } = await i.add(a.session, a1, 4, true)
  await i.add(b.session, b.players[0], 3)
  await i.add(x.session, x.players[0], 7)
  await i.add(a.session, a2, 22)
  return { a, b, x, a1, a2, red, blue, ten, four }
}

export const inventoryScenarios = {
  async 'acceptance matrix'(d, h, c, i) {
    const { a, b, x, a1, a2, red, blue, ten, four } = await acceptanceSetup(h, c, i)
    const check = async (own, inRed, inBlue, aInRed = true) => {
      assert.equal(await i.mine(a.session, a1), own, 'A personal')
      assert.equal(await i.total(b, red), inRed, 'red seen by B')
      assert.equal(await i.total(x, blue), inBlue, 'blue seen by C')
      assert.equal(await i.total(a, blue), inBlue, 'blue seen by A')
      if (aInRed) assert.equal(await i.total(a, red), inRed, 'red seen by A')
      assert.equal(await i.mine(a.session, a2), 22, 'A2 stays')
    }
    const stored = async () => d.sql(`SELECT id::text, amount::text, amount_micro_scu::text, updated_at::text
      FROM public.inventory WHERE user_id = $1 ORDER BY id`, [a.user.id])
    await check(14, 13, 17)

    const before = await stored()
    await i.setPrivate(a.session, a1, ten, true)
    await check(14, 3, 7)
    assert.deepEqual(await stored(), before, 'ids, quantities and times stay, nothing is joined')
    // Two equal private lots, still separate and separately switchable.
    const own = (await i.own(a.session, a1)).lots
    assert.deepEqual(own.map(l => [l.inventory_id, Number(l.amount), l.is_private]), [[ten, 10, true], [four, 4, true]])
    await i.setPrivate(a.session, a1, ten, false)
    await check(14, 13, 17)
    assert.deepEqual(await stored(), before)

    const lot = await i.find(a.session, a1, four)
    assert.equal((await h.ok(a.session, 'update_inventory_lot_v1', i.edit(lot, { p_amount_micro_scu: micro(6) }))).result, 'UPDATED')
    assert.equal((await i.find(a.session, a1, four)).is_private, true)
    await check(16, 13, 17)

    await c.call(a.session, 'leave_crew_v1', { p_group_id: red })
    await i.activate(a, red)
    await h.fails(a.session, 'get_crew_inventory_v1', v1, 'ACTIVE_GROUP_NOT_ALLOWED')
    await check(16, 3, 17, false)

    const green = await c.create(a.session, 'Grün')
    await h.join(a.session, green, a1)
    const view = await i.crew(a, green)
    assert.deepEqual([view.crew.name, view.lots.map(l => l.inventory_id)], ['Grün', [ten]])
  },

  async 'a role in the crew changes nothing: no private lots, no foreign changes'(d, h, c, i) {
    const { a, b, a1, red, ten, four } = await acceptanceSetup(h, c, i)
    const check = async () => {
      const view = await i.crew(a, red)
      assert.equal(i.sum(view.lots), 13)
      assert.equal(view.lots.some(l => l.inventory_id === four), false)
      assert.equal(await i.total(b, red), 13)
      const [foreign] = (await i.own(b.session, b.players[0])).lots
      await h.fails(a.session, 'set_inventory_lot_private_v1', { ...i.target(foreign), p_private: true }, 'LOT_NOT_FOUND')
      await h.fails(a.session, 'delete_inventory_lot_v1', i.target(foreign), 'LOT_NOT_FOUND')
      const own = await i.find(a.session, a1, ten)
      await h.fails(b.session, 'update_inventory_lot_v1', i.edit(own, { p_quality: 1 }), 'LOT_NOT_FOUND')
    }
    await check()
    for (const role of ['ADMIN', 'MEMBER']) {
      await c.role(b, red, a, role)
      assert.equal((await c.stored(red, a)).role, role)
      await check()
    }
  },

  async 'without crew, main player or RSI: create, change, private, delete'(d, h, c, i) {
    const a = await h.account('Solo-One', 'Solo-Two')
    await d.sql(`UPDATE public.game_accounts SET verification_status = 'CONFLICT' WHERE id = $1`, [a.players[1]])
    for (const player of a.players) {
      const { lot_id: id, result } = await i.add(a.session, player, 1.5)
      assert.equal(result, 'CREATED')
      await h.ok(a.session, 'update_inventory_lot_v1', i.edit(await i.find(a.session, player, id), { p_quality: 900 }))
      await i.setPrivate(a.session, player, id, true)
      const lot = await i.find(a.session, player, id)
      assert.deepEqual([lot.quality, lot.is_private, Number(lot.amount)], [900, true, 1.5])
      await h.ok(a.session, 'delete_inventory_lot_v1', i.target(lot))
      assert.deepEqual((await i.own(a.session, player)).lots, [])
    }
    await h.fails(a.session, 'get_crew_inventory_v1', v1, 'ACTIVE_GROUP_REQUIRED')
    const none = await h.account()
    assert.deepEqual(await i.own(none.session), {
      contract_version: 1, player: null, players: [], lots: [], unassigned: [], removed_player_lots: 0 })
  },

  async 'the target player is explicit'(d, h, c, i) {
    const a = await h.account('T-One', 'T-Two')
    const b = await h.account('T-Three')
    await d.sql('UPDATE public.game_accounts SET is_primary = true WHERE id = $1', [a.players[0]])
    await i.add(a.session, a.players[0], 1)
    const several = await i.own(a.session)
    assert.deepEqual([several.player, several.lots, several.players.length], [null, [], 2], 'several players are not chosen from')
    assert.equal((await i.own(b.session)).player, b.players[0], 'one player opens directly')
    await h.fails(a.session, 'get_my_inventory_v1', { ...v1, p_game_account_id: b.players[0] }, 'LINK_NOT_ALLOWED')
    await h.fails(a.session, 'add_inventory_lot_v1', await i.lot(b.players[0], 1), 'LINK_NOT_ALLOWED')
    await h.fails(a.session, 'add_inventory_lot_v1', await i.lot(null, 1), 'INVALID_INPUT')
    const lot = (await i.own(a.session, a.players[0])).lots[0]
    await h.revoke(a.session, a.players[0])
    await h.fails(a.session, 'add_inventory_lot_v1', await i.lot(a.players[0], 1), 'LINK_REVOKED')
    for (const [name, extra] of [['delete_inventory_lot_v1'], ['set_inventory_lot_private_v1', { p_private: true }]]) {
      await h.fails(a.session, name, { ...i.target(lot), ...extra }, 'LINK_REVOKED')
    }
    const after = await i.own(a.session)
    assert.deepEqual([after.player, after.lots, after.removed_player_lots], [a.players[1], [], 1])
  },

  async 'foreign lots: no change, no trace'(d, h, c, i) {
    const { a, b, a1, b: { players: [b1] }, red, ten, four } = await acceptanceSetup(h, c, i)
    const lots = (await i.own(a.session, a1)).lots
    for (const lot of lots) {
      await h.fails(b.session, 'update_inventory_lot_v1', i.edit(lot), 'LOT_NOT_FOUND')
      await h.fails(b.session, 'delete_inventory_lot_v1', i.target(lot), 'LOT_NOT_FOUND')
      await h.fails(b.session, 'set_inventory_lot_private_v1', { ...i.target(lot), p_private: false }, 'LOT_NOT_FOUND')
      await h.fails(b.session, 'assign_inventory_lots_v1',
        { ...v1, p_operation_id: uuid7(), p_game_account_id: b1, p_lot_ids: [lot.inventory_id] }, 'LOT_NOT_FOUND')
    }
    assert.deepEqual((await i.own(a.session, a1)).lots, lots)
    for (const account of [a, b]) {
      const view = await i.crew(account, red)
      assert.equal(view.lots.some(l => l.inventory_id === four), false)
      assert.equal(view.lots.find(l => l.inventory_id === ten).own, account === a)
      assert.equal(JSON.stringify(view).includes(a.user.id), false, 'no id of a sign-in account')
      assert.deepEqual(view.lots.map(l => l.player_id).sort(), [a1, b1].sort(), 'the internal id of the player')
      assert.equal(view.lots.some(l => 'is_private' in l || 'revision' in l), false)
    }
    assert.ok((await d.select(a.session, 'inventory')).error, 'no direct reading, not even own rows')
    assert.ok((await d.select(b.session, 'inventory')).error)
  },

  async 'another player of the same account gives no crew access'(d, h, c, i) {
    const { a, b, a1, a2, red } = await acceptanceSetup(h, c, i)
    await h.ok(a.session, 'set_player_crew_membership_v1', await h.membership(a.session, red, a1, 'LEAVE'))
    await i.activate(a, red)
    await h.fails(a.session, 'get_crew_inventory_v1', v1, 'PLAYER_NOT_IN_CREW')
    assert.equal(await i.total(b, red), 3)
    await h.join(a.session, red, a2)
    assert.equal(await i.total(a, red), 25, 'the stock of A2, not of A1')
    await h.revoke(a.session, a2)
    assert.equal(await i.total(b, red), 3)
    await h.fails(a.session, 'get_crew_inventory_v1', v1, 'PLAYER_NOT_IN_CREW')
  },

  async 'two players of one account in the same crew count once each'(d, h, c, i) {
    const { a, b, a2, red } = await acceptanceSetup(h, c, i)
    await h.join(a.session, red, a2)
    const view = await i.crew(b, red)
    assert.equal(i.sum(view.lots), 35)
    assert.equal(new Set(view.lots.map(l => l.player_id)).size, 3)
  },

  async 'removal and archived crew count at the next request'(d, h, c, i) {
    const { a, b, x, a1, red, blue } = await acceptanceSetup(h, c, i)
    await c.call(b.session, 'remove_crew_member_v1', { p_group_id: red, p_nickname: await c.nickname(a.session) })
    assert.equal(await i.total(b, red), 3)
    await i.activate(a, red)
    await h.fails(a.session, 'get_crew_inventory_v1', v1, 'ACTIVE_GROUP_NOT_ALLOWED')
    assert.equal(await i.mine(a.session, a1), 14)
    await c.archive(blue)
    await i.activate(x, blue)
    await h.fails(x.session, 'get_crew_inventory_v1', v1, 'ACTIVE_GROUP_NOT_ALLOWED')
  },

  async 'joining lots: only with the same key'(d, h, c, i) {
    const a = await h.account('M-One', 'M-Two')
    const [p, q] = a.players
    const first = await i.add(a.session, p, 1)
    const again = await i.add(a.session, p, 2)
    assert.deepEqual([again.result, again.lot_id], ['MERGED', first.lot_id])
    const north = await i.location('testlager nord')
    for (const [player, isPrivate, extra] of [[p, true], [q, false], [p, false, { p_quality: 701 }],
      [p, false, { p_location_id: north }], [p, false, { p_material: 'Beryl' }], [p, false, { p_material: 'Hadanite', p_input_unit: 'COUNT' }]]) {
      assert.equal((await i.add(a.session, player, 5, isPrivate, extra)).result, 'CREATED', JSON.stringify(extra ?? isPrivate))
    }
    assert.equal((await i.add(a.session, p, 5, false, { p_input_unit: 'cSCU' })).result, 'MERGED', 'volume units are compatible')
    assert.equal(Number((await i.find(a.session, p, first.lot_id)).amount), 8)

    // A changed quality joins with the lot that has it; the visibility decides.
    const other = (await i.own(a.session, p)).lots.find(l => l.quality === 701)
    const joined = await h.ok(a.session, 'update_inventory_lot_v1', i.edit(other, { p_quality: 700 }))
    assert.deepEqual([joined.result, joined.lot_id], ['MERGED', first.lot_id])
    assert.equal(Number((await i.find(a.session, p, first.lot_id)).amount), 13)
    const hidden = (await i.own(a.session, p)).lots.filter(l => l.is_private)
    assert.deepEqual(hidden.map(l => Number(l.amount)), [5])
  },

  async 'several equal lots: never chosen, a separate lot is possible'(d, h, c, i) {
    const a = await h.account('E-One')
    const [p] = a.players
    await i.add(a.session, p, 1)
    const { lot_id: second } = await i.add(a.session, p, 2, true)
    await i.setPrivate(a.session, p, second, false)
    await h.fails(a.session, 'add_inventory_lot_v1', await i.lot(p, 4), 'LOT_TARGET_AMBIGUOUS')
    assert.equal((await i.add(a.session, p, 4, false, { p_separate: true })).result, 'CREATED')
    const { lot_id: other } = await i.add(a.session, p, 8, false, { p_quality: 1 })
    const lot = await i.find(a.session, p, other)
    await h.fails(a.session, 'update_inventory_lot_v1', i.edit(lot, { p_quality: 700 }), 'LOT_TARGET_AMBIGUOUS')
    assert.equal((await h.ok(a.session, 'update_inventory_lot_v1', i.edit(lot, { p_quality: 700, p_separate: true }))).result, 'UPDATED')
    // Correcting a quantity is no reason to look for another lot.
    assert.equal((await h.ok(a.session, 'update_inventory_lot_v1',
      i.edit(await i.find(a.session, p, second), { p_amount_micro_scu: micro(3) }))).result, 'UPDATED')
    assert.deepEqual((await i.own(a.session, p)).lots.map(l => Number(l.amount)), [1, 3, 4, 8])
  },

  async 'repeated and outdated requests'(d, h, c, i) {
    const a = await h.account('R-One')
    const [p] = a.players
    const request = await i.lot(p, 5)
    const first = await h.ok(a.session, 'add_inventory_lot_v1', request)
    assert.deepEqual(await h.ok(a.session, 'add_inventory_lot_v1', request), first)
    assert.equal(await i.mine(a.session, p), 5)
    await h.fails(a.session, 'add_inventory_lot_v1', { ...request, p_amount_micro_scu: micro(6) }, 'IDEMPOTENCY_CONFLICT')
    await h.fails(a.session, 'add_inventory_lot_v1', await i.lot(p, 1, false, { p_operation_id: uuid7(-25 * 3600_000) }), 'OPERATION_ID_STALE')

    const old = await i.find(a.session, p, first.lot_id)
    await h.ok(a.session, 'update_inventory_lot_v1', i.edit(old, { p_amount_micro_scu: micro(9) }))
    await h.fails(a.session, 'update_inventory_lot_v1', i.edit(old, { p_amount_micro_scu: micro(2) }), 'LOT_CHANGED')
    await h.fails(a.session, 'set_inventory_lot_private_v1', { ...i.target(old), p_private: true }, 'LOT_CHANGED')
    await h.fails(a.session, 'delete_inventory_lot_v1', i.target(old), 'LOT_CHANGED')
    assert.equal(await i.mine(a.session, p), 9)
  },

  async 'values are checked'(d, h, c, i) {
    const a = await h.account('V-One')
    const [p] = a.players
    for (const [extra, code] of [
      [{ p_amount_micro_scu: '0' }, 'AMOUNT_OUT_OF_RANGE'], [{ p_amount_micro_scu: '-1' }, 'AMOUNT_OUT_OF_RANGE'],
      [{ p_amount_micro_scu: 5 }, 'AMOUNT_OUT_OF_RANGE'], [{ p_amount_micro_scu: '9223372036854775808' }, 'AMOUNT_OUT_OF_RANGE'],
      [{ p_input_unit: 'kg' }, 'UNIT_NOT_ALLOWED_FOR_MATERIAL_KIND'], [{ p_quality: 1001 }, 'QUALITY_OUT_OF_RANGE'],
      [{ p_quality: 1.5 }, 'INVALID_INPUT'], [{ p_material: ' ' }, 'MATERIAL_REQUIRED'], [{ p_material: null }, 'MATERIAL_REQUIRED'],
      [{ p_location_id: crypto.randomUUID() }, 'LOCATION_INVALID'], [{ p_private: null }, 'INVALID_INPUT'],
      [{ p_private: 'false' }, 'INVALID_INPUT'], [{ p_separate: null }, 'INVALID_INPUT'], [{ p_contract_version: 2 }, 'CLIENT_UPGRADE_REQUIRED'],
    ]) await h.fails(a.session, 'add_inventory_lot_v1', await i.lot(p, 1, false, extra), code)
    assert.deepEqual((await i.own(a.session, p)).lots, [])

    // Exact to one micro SCU, and no overflow when lots are joined.
    const { lot_id: id } = await i.add(a.session, p, 0, false, { p_amount_micro_scu: '9007199254740993', p_input_unit: 'µSCU' })
    assert.equal((await i.find(a.session, p, id)).amount_micro_scu, '9007199254740993')
    assert.equal(Number((await i.find(a.session, p, id)).amount), 9007199254.740993)
    await h.fails(a.session, 'add_inventory_lot_v1', await i.lot(p, 1, false, { p_amount_micro_scu: '9223372036854775807' }), 'AMOUNT_OUT_OF_RANGE')
    await h.fails(a.session, 'update_inventory_lot_v1',
      i.edit(await i.find(a.session, p, id), { p_input_unit: 'COUNT' }), 'UNIT_NOT_ALLOWED_FOR_MATERIAL_KIND')
  },

  async 'lots from before stay hidden until the owner assigns and shares them'(d, h, c, i) {
    const { a, b, a1, a2, red } = await acceptanceSetup(h, c, i)
    const place = await i.location()
    for (const [amount, quality] of [[50, 700], [60, 10]]) await d.sql(`INSERT INTO public.inventory
      (user_id, player_name, material, amount, amount_micro_scu, input_unit, quality, location_id)
      VALUES ($1, 'A-One', 'Agricium', ${amount}, ${amount}000000, 'SCU', ${quality}, $2)`, [a.user.id, place])
    const { unassigned, lots } = await i.own(a.session, a1)
    assert.deepEqual([unassigned.map(l => Number(l.amount)), i.sum(lots)], [[50, 60], 14], 'the name assigns nothing')
    assert.equal(await i.total(b, red), 13)
    await h.fails(a.session, 'set_inventory_lot_private_v1', { ...i.target(unassigned[0]), p_private: false }, 'LOT_NOT_ASSIGNED')
    await h.fails(a.session, 'update_inventory_lot_v1', i.edit(unassigned[0]), 'LOT_NOT_ASSIGNED')
    const assign = lotIds => ({ ...v1, p_operation_id: uuid7(), p_game_account_id: a2, p_lot_ids: lotIds })
    await h.fails(a.session, 'assign_inventory_lots_v1', assign([]), 'LOTS_REQUIRED')
    await h.fails(a.session, 'assign_inventory_lots_v1', assign([unassigned[0].inventory_id, lots[0].inventory_id]), 'LOT_NOT_FOUND')
    assert.equal((await i.own(a.session, a1)).unassigned.length, 2, 'all or nothing')
    await h.ok(a.session, 'assign_inventory_lots_v1', assign([unassigned[0].inventory_id]))
    const assigned = await i.find(a.session, a2, unassigned[0].inventory_id)
    assert.deepEqual([assigned.is_private, Number(assigned.amount), assigned.player_name], [true, 50, 'A-Two'])
    await h.ok(a.session, 'delete_inventory_lot_v1', i.target(unassigned[1]))
    assert.deepEqual((await i.own(a.session, a1)).unassigned, [])
  },

  // Direct calls of the database functions as a signed-in user: the web form is
  // not involved, so the refusal comes from the only way in.
  async 'material and unit: only what the LIVE catalog names, on every way in'(d, h, c, i) {
    const a = await h.account('K-One')
    const b = await h.account('K-Two')
    const [p] = a.players
    const crew = await c.create(b.session, 'Katalog')
    await h.join(b.session, crew, b.players[0])
    await c.join(b, crew, a, p)
    const pieces = { p_material: 'Hadanite', p_input_unit: 'COUNT', p_amount_micro_scu: '3' }

    // Valid quantities in volume and in pieces; a second one joins the lot.
    const { lot_id: volume } = await i.add(a.session, p, 10)
    const { lot_id: count } = await i.add(a.session, p, 0, false, pieces)
    assert.deepEqual((await i.add(a.session, p, 0, false, pieces)).result, 'MERGED')
    assert.equal(Number((await i.find(a.session, p, count)).amount), 6)
    await h.ok(a.session, 'update_inventory_lot_v1', i.edit(await i.find(a.session, p, count), { p_amount_micro_scu: '4' }))
    await h.ok(a.session, 'update_inventory_lot_v1',
      i.edit(await i.find(a.session, p, volume), { p_amount_micro_scu: '2500000', p_input_unit: 'cSCU' }))

    // Lots from before the check: an unknown name, and a known one in the wrong unit.
    const place = await i.location()
    for (const [material, unit] of [['Altmetall', 'SCU'], ['Agricium', 'COUNT']]) {
      await d.sql(`INSERT INTO public.inventory (user_id, game_account_id, is_private, player_name, material, amount,
        amount_micro_scu, input_unit, quality, location_id) VALUES ($1, $2, true, 'K-One', $3, 5, 5, $4, 600, $5)`,
      [a.user.id, p, material, unit, place])
    }
    const lots = Object.fromEntries((await i.own(a.session, p)).lots.map(l => [`${l.material} ${l.input_unit}`, l]))
    // The Fabricator calculates with the answer of the crew function.
    const state = async () => [await i.own(a.session, p), await i.crew(a, crew), await i.crew(b, crew),
      await d.sql('SELECT i::text FROM public.inventory i WHERE i.user_id = $1 ORDER BY i.id', [a.user.id])]
    const before = await state()
    assert.deepEqual(before[2].lots.map(l => [l.material, Number(l.amount)]), [['Agricium', 2.5], ['Hadanite', 4]])
    const refused = async (name, request, code) => {
      // The same request again, and the same content as a new request.
      for (const p_operation_id of [request.p_operation_id, request.p_operation_id, uuid7()]) {
        await h.fails(a.session, name, { ...request, p_operation_id }, code)
      }
      assert.deepEqual(await state(), before, `${name}: ${code}`)
    }
    const WRONG_UNIT = 'UNIT_NOT_ALLOWED_FOR_MATERIAL_KIND'
    for (const [p_material, p_input_unit, code] of [
      ['Unobtainium', 'SCU', 'MATERIAL_UNKNOWN'], ['Unobtainium', 'COUNT', 'MATERIAL_UNKNOWN'],
      ['agricium', 'SCU', 'MATERIAL_UNKNOWN'], ['Altmetall', 'SCU', 'MATERIAL_UNKNOWN'],
      ['Agricium', 'COUNT', WRONG_UNIT], ['Hadanite', 'SCU', WRONG_UNIT], ['Hadanite', 'mSCU', WRONG_UNIT],
      ['Twofold', 'SCU', 'MATERIAL_UNIT_UNKNOWN'], ['Twofold', 'COUNT', 'MATERIAL_UNIT_UNKNOWN'],
    ]) for (const p_separate of [false, true]) {
      await refused('add_inventory_lot_v1', await i.lot(p, 1, false, { p_material, p_input_unit, p_separate }), code)
    }
    // Editing and joining: quality 700 would join the old lot with the shared one.
    for (const [lot, extra, code] of [
      ['Agricium cSCU', { p_input_unit: 'COUNT' }, WRONG_UNIT], ['Hadanite COUNT', { p_input_unit: 'SCU' }, WRONG_UNIT],
      ['Altmetall SCU', { p_amount_micro_scu: '9' }, 'MATERIAL_UNKNOWN'], ['Altmetall SCU', { p_quality: 700 }, 'MATERIAL_UNKNOWN'],
      ['Agricium COUNT', { p_quality: 700 }, WRONG_UNIT], ['Agricium COUNT', { p_quality: 700, p_input_unit: 'SCU' }, WRONG_UNIT],
    ]) await refused('update_inventory_lot_v1', i.edit(lots[lot], extra), code)

    // The form reads the same source.
    const materials = await h.ok(a.session, 'get_inventory_materials_v1', v1)
    assert.deepEqual([materials.channel, materials.units], ['LIVE', { Agricium: 'volume', Beryl: 'volume', Hadanite: 'count' }])

    // Without an active LIVE catalog nothing is booked; PTU does not step in.
    const booked = await i.lot(p, 1, true, { p_quality: 1 })
    const answer = await h.ok(a.session, 'add_inventory_lot_v1', booked)
    const [{ id }] = await d.sql(`SELECT id FROM public.scmdb_blueprint_datasets WHERE channel = 'LIVE' AND status = 'ACTIVE'`)
    const only = (await i.own(a.session, p)).lots
    await d.sql(`UPDATE public.scmdb_blueprint_datasets SET channel = 'PTU' WHERE id = $1`, [id])
    try {
      await h.fails(a.session, 'add_inventory_lot_v1', await i.lot(p, 1), 'MATERIAL_CATALOG_UNAVAILABLE')
      await h.fails(a.session, 'update_inventory_lot_v1', i.edit(lots['Hadanite COUNT']), 'MATERIAL_CATALOG_UNAVAILABLE')
      assert.deepEqual(await h.ok(a.session, 'add_inventory_lot_v1', booked), answer, 'a stored answer books nothing again')
      const none = await h.ok(a.session, 'get_inventory_materials_v1', v1)
      assert.deepEqual([none.dataset, none.units], [null, {}])
      assert.deepEqual((await i.own(a.session, p)).lots, only)
    } finally {
      await d.sql(`UPDATE public.scmdb_blueprint_datasets SET channel = 'LIVE' WHERE id = $1`, [id])
    }

    // Ownership and visibility need no catalog: an old lot can be hidden, shared and deleted.
    await i.setPrivate(a.session, p, lots['Altmetall SCU'].inventory_id, false)
    await i.setPrivate(a.session, p, lots['Altmetall SCU'].inventory_id, true)
    for (const old of ['Altmetall SCU', 'Agricium COUNT']) {
      await h.ok(a.session, 'delete_inventory_lot_v1', i.target(await i.find(a.session, p, lots[old].inventory_id)))
    }
    assert.deepEqual((await i.crew(b, crew)).lots, before[2].lots)
  },
}
