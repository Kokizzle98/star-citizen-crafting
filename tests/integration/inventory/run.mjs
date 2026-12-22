// Local integration test of the inventory per player: the scenarios of the
// database contract with real sign-ins over HTTP, plus requests at the same
// time. Start: see README.md.

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { helpers } from '../../blueprint-sync-scenarios.mjs'
import { crewHelpers } from '../../crew-management-scenarios.mjs'
import { acceptanceSetup, inventoryHelpers, inventoryScenarios } from '../../inventory-player-scenarios.mjs'
import { httpDriver } from '../blueprint-sync/driver.mjs'
import { startStack } from '../blueprint-sync/stack.mjs'

let stack, d, h, c, i

before(async () => {
  stack = await startStack()
  ;({ d } = httpDriver(stack))
  h = helpers(d)
  c = crewHelpers(d, h)
  i = inventoryHelpers(d, h)
})
after(() => stack?.stop())

test('same behaviour as the database contract, with real sign-ins', async t => {
  for (const [name, run] of Object.entries(inventoryScenarios)) await t.test(name, () => run(d, h, c, i))
})

test('at the same time', async t => {
  const outcome = results => results.map(r => r.data?.result ?? r.error.code).sort()
  const own = async (a, p) => (await i.own(a.session, p)).lots

  await t.test('a double click and a lost answer book once', async () => {
    const a = await h.account('A-One')
    const request = await i.lot(a.players[0], 5)
    stack.control.dropNext = 'add_inventory_lot_v1'
    await assert.rejects(d.rpc(a.session, 'add_inventory_lot_v1', request), 'the client gets no answer')
    const results = await Promise.all(Array.from({ length: 6 }, () => d.rpc(a.session, 'add_inventory_lot_v1', request)))
    assert.deepEqual(outcome(results), Array(6).fill('CREATED'))
    assert.deepEqual((await own(a, a.players[0])).map(l => Number(l.amount)), [5])
  })

  await t.test('different additions to the same lot: nothing is lost, one lot', async () => {
    const a = await h.account('A-One')
    const second = { ...a, session: await d.login(a.user) }
    const requests = await Promise.all(Array.from({ length: 10 }, () => i.lot(a.players[0], 1)))
    const results = await Promise.all(requests.map((r, n) => d.rpc((n % 2 ? a : second).session, 'add_inventory_lot_v1', r)))
    assert.deepEqual(outcome(results), ['CREATED', ...Array(9).fill('MERGED')])
    assert.deepEqual((await own(a, a.players[0])).map(l => Number(l.amount)), [10])
  })

  await t.test('two sessions change the same lot: exactly one wins', async () => {
    const a = await h.account('A-One')
    const [p] = a.players
    const second = await d.login(a.user)
    await i.add(a.session, p, 5)
    for (let n = 0; n < 6; n++) {
      const [lot] = await own(a, p)
      const results = await Promise.all([
        d.rpc(a.session, 'update_inventory_lot_v1', i.edit(lot, { p_amount_micro_scu: '7000000' })),
        d.rpc(second, 'set_inventory_lot_private_v1', { ...i.target(lot), p_private: !lot.is_private }),
      ])
      assert.equal(results.filter(r => r.data).length, 1)
      assert.equal(results.find(r => r.error).error.code, 'LOT_CHANGED')
    }
  })

  await t.test('switching while the crew reads: a lot is shared or not, never half', async () => {
    const { a, b, a1, red, ten } = await acceptanceSetup(h, c, i)
    await i.activate(b, red)
    let done = false
    const reads = (async () => { const seen = new Set(); while (!done) seen.add(await i.total(b)); return seen })()
    for (let n = 0; n < 12; n++) await i.setPrivate(a.session, a1, ten, n % 2 === 0)
    done = true
    for (const total of await reads) assert.ok([3, 13].includes(total), String(total))
    await i.setPrivate(a.session, a1, ten, true)
    assert.equal(await i.total(b), 3, 'the next request already counts')
  })

  await t.test('a player removed while adding gets no lot afterwards', async () => {
    const a = await h.account('A-One')
    const change = await stack.transaction(
      `UPDATE public.game_accounts SET revoked_at = now(), verification_status = 'REVOKED' WHERE id = $1`, [a.players[0]])
    const waiting = d.rpc(a.session, 'add_inventory_lot_v1', await i.lot(a.players[0], 1))
    await new Promise(r => setTimeout(r, 300))
    await change.end('COMMIT')
    assert.equal((await waiting).error.code, 'LINK_REVOKED')
    assert.deepEqual(await d.sql('SELECT id FROM public.inventory WHERE user_id = $1', [a.user.id]), [])
  })
})
