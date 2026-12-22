import assert from 'node:assert/strict'
import test from 'node:test'
import { loadWriteBoundary } from './inventory-boundary-fixture.mjs'

// What the web server hands to the inventory functions, and what it makes of
// their answers. Identity, ownership, joining and visibility are decided in the
// database and tested there (inventory-player.test.mjs).
let answer
let units
const calls = []
const boundary = await loadWriteBoundary({
  createSupabaseServerClient: () => ({
    rpc: async (name, payload) => {
      calls.push({ name, payload })
      if (answer instanceof Error) throw answer
      return answer
    },
  }),
  getLiveMaterialUnits: async () => units,
})
const LOCATION = '98a57fa1-be28-4cae-8d58-4758df6195f7'
const add = {
  operation: 'op-1', player: 'player-1', material: ' Aluminum ', rawAmount: '2.5', inputUnit: 'cSCU',
  quality: '507', locationId: LOCATION, isPrivate: true, separate: false,
}
const update = {
  operation: 'op-2', revision: '3', inventoryId: '00012', rawAmount: '130', inputUnit: 'COUNT',
  quality: '881', locationId: LOCATION, separate: false,
}
const committed = result => ({ data: { status: 'COMMITTED', result }, error: null })
const refused = (message, code = 'P0001') => ({ data: null, error: { message, code } })
function reset(next = committed('CREATED')) {
  calls.length = 0
  answer = next
  units = { available: true, units: { Aluminum: 'volume', Feynmaline: 'count' } }
}
const failure = code => ({ ok: false, code })

test('add: exact amount, player, visibility and operation go to the function, nothing else', async () => {
  reset()
  assert.deepEqual(await boundary.addInventoryLot({ ...add, user_id: 'forged' }), { ok: true, code: 'LOT_CREATED' })
  assert.deepEqual(calls, [{ name: 'add_inventory_lot_v1', payload: {
    p_contract_version: 1, p_operation_id: 'op-1', p_game_account_id: 'player-1', p_material: 'Aluminum',
    p_amount_micro_scu: '25000', p_input_unit: 'cSCU', p_quality: 507, p_location_id: LOCATION, p_private: true, p_separate: false,
  } }])
  reset(committed('MERGED'))
  assert.deepEqual(await boundary.addInventoryLot(add), { ok: true, code: 'LOT_MERGED' })
})

test('add: without a player, material or LIVE unit nothing is sent', async () => {
  for (const [change, code] of [
    [{ player: '' }, 'PLAYER_CONTEXT_REQUIRED'], [{ material: ' ' }, 'MATERIAL_REQUIRED'],
    [{ material: 'constructor' }, 'MATERIAL_UNKNOWN'], [{ material: 'aluminum' }, 'MATERIAL_UNKNOWN'],
    [{ inputUnit: 'COUNT' }, 'UNIT_NOT_ALLOWED_FOR_MATERIAL_KIND'], [{ quality: '1001' }, 'QUALITY_OUT_OF_RANGE'],
    [{ rawAmount: '0' }, 'AMOUNT_MUST_BE_POSITIVE'], [{ locationId: 'x' }, 'LOCATION_INVALID'],
  ]) {
    reset()
    assert.deepEqual(await boundary.addInventoryLot({ ...add, ...change }), failure(code))
    assert.equal(calls.length, 0, code)
  }
  reset(); units = { available: false, units: {} }
  assert.deepEqual(await boundary.addInventoryLot(add), failure('MATERIAL_UNIT_UNKNOWN'))
  assert.equal(calls.length, 0)
})

test('the answer of the database counts when it refuses a material the form would accept', async () => {
  for (const [reason, added, edited] of [
    ['MATERIAL_UNKNOWN', 'MATERIAL_UNKNOWN', 'LOT_MATERIAL_UNKNOWN'],
    ['MATERIAL_UNIT_UNKNOWN', 'MATERIAL_UNIT_UNKNOWN', 'MATERIAL_UNIT_UNKNOWN'],
    ['MATERIAL_CATALOG_UNAVAILABLE', 'MATERIAL_UNIT_UNKNOWN', 'MATERIAL_UNIT_UNKNOWN'],
    ['UNIT_NOT_ALLOWED_FOR_MATERIAL_KIND', 'UNIT_NOT_ALLOWED_FOR_MATERIAL_KIND', 'UNIT_NOT_ALLOWED_FOR_MATERIAL_KIND'],
  ]) {
    reset(refused(reason))
    assert.deepEqual(await boundary.addInventoryLot(add), failure(added))
    assert.deepEqual(await boundary.updateInventoryLot(update), failure(edited))
    assert.equal(calls.length, 2)
  }
})

test('update, private, delete and assign send the lot with the revision that was on screen', async () => {
  reset(committed('UPDATED'))
  assert.deepEqual(await boundary.updateInventoryLot(update), { ok: true, code: 'LOT_UPDATED' })
  assert.deepEqual(calls[0], { name: 'update_inventory_lot_v1', payload: {
    p_contract_version: 1, p_operation_id: 'op-2', p_lot_id: '12', p_expected_revision: '3', p_amount_micro_scu: '130',
    p_input_unit: 'COUNT', p_quality: 881, p_location_id: LOCATION, p_separate: false,
  } })
  reset(committed('MERGED'))
  assert.deepEqual(await boundary.updateInventoryLot(update), { ok: true, code: 'LOT_MERGED' })

  const lot = { operation: 'op-3', revision: '3', inventoryId: '12' }
  reset(committed('PRIVATE'))
  assert.deepEqual(await boundary.setInventoryLotPrivate({ ...lot, isPrivate: true }), { ok: true, code: 'LOT_PRIVATE' })
  assert.deepEqual(calls[0], { name: 'set_inventory_lot_private_v1',
    payload: { p_contract_version: 1, p_operation_id: 'op-3', p_lot_id: '12', p_expected_revision: '3', p_private: true } })
  reset(committed('SHARED'))
  assert.deepEqual(await boundary.setInventoryLotPrivate({ ...lot, isPrivate: false }), { ok: true, code: 'LOT_SHARED' })

  reset(committed('DELETED'))
  assert.deepEqual(await boundary.deleteInventoryLot(lot), { ok: true, code: 'LOT_DELETED' })
  assert.deepEqual(calls[0], { name: 'delete_inventory_lot_v1',
    payload: { p_contract_version: 1, p_operation_id: 'op-3', p_lot_id: '12', p_expected_revision: '3' } })

  reset(committed('ASSIGNED'))
  assert.deepEqual(await boundary.assignInventoryLots({ operation: 'op-4', player: 'player-1', lots: ['7', '9'] }), { ok: true, code: 'LOTS_ASSIGNED' })
  assert.deepEqual(calls[0].payload, { p_contract_version: 1, p_operation_id: 'op-4', p_game_account_id: 'player-1', p_lot_ids: ['7', '9'] })
})

test('invalid lot ids never reach the database', async () => {
  for (const id of ['', '0', '-1', '1.2', '1e3', 'abc', '9223372036854775808']) {
    reset()
    const lot = { operation: 'op', revision: '1', inventoryId: id }
    assert.deepEqual(await boundary.updateInventoryLot({ ...update, inventoryId: id }), failure('LOT_ID_INVALID'))
    assert.deepEqual(await boundary.setInventoryLotPrivate({ ...lot, isPrivate: true }), failure('LOT_ID_INVALID'))
    assert.deepEqual(await boundary.deleteInventoryLot(lot), failure('LOT_ID_INVALID'))
    assert.deepEqual(await boundary.assignInventoryLots({ operation: 'op', player: 'p', lots: ['1', id] }), failure('LOT_ID_INVALID'))
    assert.equal(calls.length, 0)
  }
  reset()
  assert.deepEqual(await boundary.assignInventoryLots({ operation: 'op', player: 'p', lots: [] }), failure('LOTS_REQUIRED'))
  assert.equal(calls.length, 0)
})

test('reasons of the database become texts; unknown details stay on the server', async () => {
  for (const [error, code] of [
    [refused('LINK_REVOKED'), 'PLAYER_NOT_ALLOWED'], [refused('LINK_NOT_ALLOWED'), 'PLAYER_NOT_ALLOWED'],
    [refused('LOT_NOT_FOUND'), 'LOT_NOT_FOUND'], [refused('LOT_CHANGED'), 'LOT_CHANGED'],
    [refused('LOT_TARGET_AMBIGUOUS'), 'LOT_TARGET_AMBIGUOUS'], [refused('OPERATION_ID_STALE'), 'OPERATION_EXPIRED'],
    [refused('LOCATION_INVALID'), 'LOCATION_INVALID'], [refused('permission denied', '42501'), 'UPDATE_NOT_ALLOWED'],
    [refused('private details'), 'UPDATE_FAILED'], [refused('constructor'), 'UPDATE_FAILED'],
    [{ data: null, error: null }, 'UPDATE_FAILED'], [{ data: { status: 'PENDING', result: 'UPDATED' }, error: null }, 'UPDATE_FAILED'],
    [new Error('connection lost'), 'UPDATE_FAILED'],
  ]) {
    reset(error)
    assert.deepEqual(await boundary.updateInventoryLot(update), failure(code))
  }
  reset(new Error('connection lost'))
  assert.deepEqual(await boundary.addInventoryLot(add), failure('INSERT_FAILED'))
  assert.deepEqual(await boundary.deleteInventoryLot({ operation: 'op', revision: '1', inventoryId: '1' }), failure('DELETE_FAILED'))
})
