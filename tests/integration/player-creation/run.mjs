// Creating players over HTTP with real sign-ins, on a table whose
// normalized_handle is computed by the database as on the hosted one: first the
// fault as DEVELOP has it after phase 1, then blueprints/005 on top, then a
// database built from the beginning. Start: see ../blueprint-sync/README.md.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPlayerCheck, createPlayerMigration, createPlayerRollback } from '../../blueprint-sync-fixture.mjs'
import { helpers } from '../../blueprint-sync-scenarios.mjs'
import { crewHelpers } from '../../crew-management-scenarios.mjs'
import { inventoryHelpers } from '../../inventory-player-scenarios.mjs'
import { create, twoAccounts } from '../../player-creation-scenario.mjs'
import { httpDriver } from '../blueprint-sync/driver.mjs'
import { startStack } from '../blueprint-sync/stack.mjs'

async function start(t, options) {
  const stack = await startStack(options)
  t.after(() => stack.stop())
  const { d } = httpDriver(stack)
  const h = helpers(d)
  return { stack, d, h, all: () => twoAccounts(d, h, crewHelpers(d, h), inventoryHelpers(d, h)),
    state: async () => (await stack.migrate(createPlayerCheck)).split('|')[0] }
}

test('DEVELOP after phase 1: the fault, the correction, the way back', async t => {
  const { stack, d, h, all, state } = await start(t, { corrected: false })
  const a = await h.person()
  const fault = async () => {
    const { error } = await d.rpc(a.session, 'create_player_v1', create('Synth-One'))
    assert.deepEqual([error.sqlstate, error.code], ['428C9', 'cannot insert a non-DEFAULT value into column "normalized_handle"'])
    assert.deepEqual((await h.state(a.session)).players, [])
  }
  await t.test('the previous function fails with 428C9 and leaves nothing behind', fault)
  await t.test('005 is applied while the API runs; the same session creates its player', async () => {
    assert.equal(await state(), 'BEFORE_005')
    await stack.migrate(createPlayerMigration)
    assert.equal(await state(), 'AFTER_005')
    await h.addPlayer(a.session, 'Synth-One')
  })
  await t.test('two accounts from the first player to signing in again', all)
  await t.test('the way back keeps the players', async () => {
    const players = () => stack.sql('SELECT id, handle, normalized_handle FROM public.game_accounts ORDER BY id')
    const kept = await players()
    await stack.migrate(createPlayerRollback)
    assert.equal(await state(), 'BEFORE_005')
    assert.equal((await d.rpc(a.session, 'create_player_v1', create('Synth-Two'))).error.sqlstate, '428C9')
    assert.deepEqual(await players(), kept)
    await stack.migrate(createPlayerMigration)
    await h.addPlayer(a.session, 'Synth-Two')
  })
})

test('a database built from the beginning with 005: two accounts from the first player to signing in again', async t => {
  const { all, state } = await start(t)
  assert.equal(await state(), 'AFTER_005')
  await all()
})
