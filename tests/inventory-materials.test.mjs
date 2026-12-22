import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'
import { buildPinnedLivePayload } from '../scripts/sync-scmdb-blueprint-catalog.mjs'
import { helpers } from './blueprint-sync-scenarios.mjs'
import { createInventoryDriver } from './inventory-local-fixture.mjs'

// One source for form and write path: the recipes of the LIVE catalog in the
// database. SCMDB also lists the materials beside the recipes; both must agree,
// or a new game version brings a material nobody can enter.

const mirror = async name => JSON.parse(await readFile(new URL(`../data/scmdb/${name}`, import.meta.url), 'utf8'))

test('the materials of the real LIVE catalog are those SCMDB lists, in the same unit', async t => {
  const driver = await createInventoryDriver()
  t.after(() => driver.close())
  const { payload } = await buildPinnedLivePayload()
  const names = Object.keys(payload)
  await driver.db.query(`SELECT public.sync_scmdb_blueprint_catalog(${names.map((n, k) => `${n} => $${k + 1}`)})`,
    names.map(n => typeof payload[n] === 'object' && payload[n] !== null ? JSON.stringify(payload[n]) : payload[n]))
  const h = helpers(driver)
  const { session } = await h.account('L-One')
  const answer = await h.ok(session, 'get_inventory_materials_v1', { p_contract_version: 1 })

  const { version, files } = (await mirror('latest.json')).channels.live
  const listed = await mirror(files.crafting_blueprints)
  const expected = Object.fromEntries([
    ...listed.items.filter(n => !listed.resources.includes(n)).map(n => [n, 'count']),
    ...listed.resources.filter(n => !listed.items.includes(n)).map(n => [n, 'volume'])])
  assert.ok(Object.values(expected).includes('count') && Object.values(expected).includes('volume'))
  assert.equal(answer.dataset, version)
  assert.deepEqual(answer.units, expected)
})

test('the web reads the units from the database, and offers nothing without a clear answer', async t => {
  let answer
  globalThis.__materialClient = () => ({ rpc: async (...call) => {
    assert.deepEqual(call, ['get_inventory_materials_v1', { p_contract_version: 1 }])
    if (answer instanceof Error) throw answer
    return answer
  } })
  t.after(() => { delete globalThis.__materialClient })
  t.mock.method(console, 'error', () => {})
  const source = (await readFile(new URL('../lib/inventory/material-units.ts', import.meta.url), 'utf8')).replace(/^import .*$/gm, '')
  const { outputText } = ts.transpileModule(`const createSupabaseServerClient = globalThis.__materialClient;\n${source}`,
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
  const { getLiveMaterialUnits } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)
  const data = { contract_version: 1, channel: 'LIVE', dataset: 'x', units: { Beryl: 'volume', Hadanite: 'count' } }
  answer = { data, error: null }
  assert.deepEqual(await getLiveMaterialUnits(), { units: data.units, available: true })
  for (answer of [
    { data: null, error: { message: 'AUTH_REQUIRED' } }, { data: null, error: null }, new Error('no connection'),
    { data: { ...data, dataset: null, units: {} }, error: null }, { data: { ...data, channel: 'PTU' }, error: null },
    { data: { ...data, units: { Beryl: 'kg' } }, error: null }, { data: { ...data, units: {} }, error: null },
  ]) assert.deepEqual(await getLiveMaterialUnits(), { units: {}, available: false })
})
