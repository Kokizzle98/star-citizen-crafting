import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

const source = await readFile(new URL('../lib/inventory/inventory-result.ts', import.meta.url), 'utf8')
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText
const { crewInventoryResult, ownInventoryResult } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`)

const crew = { group_id: 'crew', name: 'Crew' }
const read = lots => crewInventoryResult({ contract_version: 1, crew, lots }, null)
const row = {
  inventory_id: '9223372036854775807',
  player_id: 'player',
  own: false,
  player_name: 'Player',
  material: 'Material',
  amount: '12345678901234567890.123456',
  amount_micro_scu: '9223372036854775807',
  input_unit: null,
  quality: 1000,
  location_id: 'location',
  location_name: 'Levski',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

test('preserves valid distinct rows and numeric strings', () => {
  const rows = [row, { ...row, inventory_id: '2' }]
  assert.deepEqual(read(rows), { status: 'success', crew: { id: 'crew', name: 'Crew' }, rows })
})

test('returns successful empty inventory', () => {
  assert.deepEqual(read([]), { status: 'success', crew: { id: 'crew', name: 'Crew' }, rows: [] })
})

test('rejects malformed data without leaking partial rows', () => {
  const invalid = [
    { ...row, own: undefined },
    { ...row, player_id: '' },
    { ...row, quality: 1001 },
    { ...row, quality: 0.5 },
    { ...row, quality: NaN },
    { ...row, location_name: '' },
    { ...row, location_id: null },
    { ...row, amount: 0.1 },
    { ...row, amount_micro_scu: 9223372036854776000 },
    { ...row, inventory_id: '-1' },
    { ...row, inventory_id: '0' },
    { ...row, amount: '-1' },
    { ...row, amount: '0' },
    { ...row, amount_micro_scu: '-1' },
    { ...row, amount_micro_scu: '0' },
    { ...row, input_unit: '' },
    { ...row, updated_at: 'not a timestamp' },
  ]
  for (const item of invalid) {
    assert.deepEqual(read([row, item]), { status: 'read_error' })
  }
  assert.deepEqual(read(null), { status: 'read_error' })
})

test('maps RPC errors to stable states', () => {
  for (const [message, status] of [
    ['ACTIVE_GROUP_REQUIRED', 'no_active_crew'],
    ['PLAYER_NOT_IN_CREW', 'player_not_in_crew'],
    ['ACTIVE_GROUP_NOT_ALLOWED', 'unauthorized'],
    ['AUTH_REQUIRED', 'unauthorized'],
    ['other failure', 'read_error'],
  ]) {
    assert.deepEqual(crewInventoryResult(null, { message }), { status })
  }
})

const mine = { ...row, own: true, is_private: true, revision: '3' }
const answer = (change = {}) => ({
  contract_version: 1, player: 'player', players: [{ game_account_id: 'player', handle: 'Test', confirmed: false }],
  lots: [mine], unassigned: [{ ...mine, inventory_id: '5', player_id: null }], removed_player_lots: 0, ...change,
})

test('own inventory keeps visibility and revision and names the player shown', () => {
  const result = ownInventoryResult(answer(), null)
  assert.equal(result.status, 'success')
  assert.deepEqual(result.player, { id: 'player', handle: 'Test', verified: false })
  assert.deepEqual(result.rows, [mine])
  assert.equal(result.unassigned[0].player_id, null)
  assert.equal(ownInventoryResult(answer({ player: null, lots: [] }), null).player, null)
})

test('own inventory fails closed: no guessed visibility, no lots of another player', () => {
  for (const change of [
    { lots: [{ ...mine, is_private: undefined }] }, { lots: [{ ...mine, revision: 3 }] }, { lots: [{ ...mine, own: false }] },
    { lots: [{ ...mine, player_id: 'other' }] }, { player: 'other' }, { player: null }, { contract_version: 2 }, { players: null }, { unassigned: null },
  ]) assert.deepEqual(ownInventoryResult(answer(change), null), { status: 'read_error' })
  for (const [message, status] of [['LINK_NOT_ALLOWED', 'player_not_allowed'], ['AUTH_REQUIRED', 'unauthorized'], ['x', 'read_error']]) {
    assert.deepEqual(ownInventoryResult(null, { message }), { status })
  }
})
