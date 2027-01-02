import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')
const [action, form, page, options] = await Promise.all([
  read('app/vector/inventory/actions.ts'),
  read('components/inventory/AddInventoryLotForm.tsx'),
  read('app/vector/inventory/page.tsx'),
  read('lib/inventory/inventory-form-options.ts'),
])

const calls = []
const revalidated = []
let writeResult = { ok: true, code: 'LOT_CREATED' }
const javascript = ts.transpileModule(action.replace(/^import [\s\S]*? from '[^']*'$/gm, ''), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
const moduleSource = `
  const addInventoryLot = globalThis.__inventoryFormTest.add;
  const revalidatePath = globalThis.__inventoryFormTest.revalidate;
  ${javascript}
`
globalThis.__inventoryFormTest = {
  add: async (input) => { calls.push(input); return writeResult },
  revalidate: (path) => revalidated.push(path),
}
const { submitInventoryLot } = await import(
  `data:text/javascript;base64,${Buffer.from(moduleSource).toString('base64')}`
)

test('adapter sends only allowed raw fields to the write boundary and revalidates', async () => {
  const data = new FormData()
  for (const [key, value] of Object.entries({
    material: 'Test', rawAmount: '1,25', inputUnit: 'cSCU', quality: '500',
    locationId: 'location', user_id: 'forged', player_name: 'forged',
    materialKind: 'count', amount_micro_scu: '999',
    operation: 'op', player: 'player', private: 'true',
  })) data.set(key, value)
  assert.deepEqual(await submitInventoryLot(data), { ok: true, code: 'LOT_CREATED' })
  assert.deepEqual(calls, [{
    material: 'Test', rawAmount: '1,25', inputUnit: 'cSCU', quality: '500', locationId: 'location',
    operation: 'op', player: 'player', isPrivate: true, separate: false,
  }])
  assert.deepEqual(revalidated, ['/vector'])
})

test('merged Lot success revalidates the Inventory path', async () => {
  calls.length = 0
  revalidated.length = 0
  writeResult = { ok: true, code: 'LOT_MERGED' }

  const data = new FormData()

  for (const [key, value] of Object.entries({
    material: 'Beryl',
    rawAmount: '1',
    inputUnit: 'SCU',
    quality: '904',
    locationId: 'location',
  })) {
    data.set(key, value)
  }

  assert.deepEqual(
    await submitInventoryLot(data),
    { ok: true, code: 'LOT_MERGED' },
  )

  assert.equal(calls.length, 1)
  assert.deepEqual(
    revalidated,
    ['/vector'],
  )

  writeResult = { ok: true, code: 'LOT_CREATED' }
})

test('adapter rejects missing and invalid units without writing', async () => {
  const data = new FormData()
  assert.deepEqual(await submitInventoryLot(data), { ok: false, code: 'UNIT_REQUIRED' })
  data.set('inputUnit', 'invalid')
  assert.deepEqual(await submitInventoryLot(data), { ok: false, code: 'UNIT_NOT_ALLOWED_FOR_MATERIAL_KIND' })
  assert.equal(calls.length, 1)
})

test('count is passed as COUNT and failed writes retain their error without revalidation', async () => {
  const data = new FormData()
  data.set('inputUnit', 'COUNT')
  writeResult = { ok: false, code: 'PLAYER_CONTEXT_REQUIRED' }
  assert.deepEqual(await submitInventoryLot(data), writeResult)
  assert.equal(calls[1].inputUnit, 'COUNT')
  assert.deepEqual(revalidated, ['/vector'])
})

test('form exposes only the appropriate units and central messages', () => {
  assert.match(form, /kind === 'count' && <option value="COUNT">Stück/)
  assert.match(form, /const VOLUME_UNITS = \['SCU', 'cSCU', 'mSCU', 'µSCU'\]/)
  assert.match(form, /kind === 'volume' && VOLUME_UNITS\.map/)
  assert.match(form, /INVENTORY_ERROR_MESSAGES\[result\.code\]/)
  assert.match(form, /INVENTORY_SUCCESS_MESSAGES\[result\.code\]/)
  assert.doesNotMatch(form + action, /\.from\(['"]inventory['"]\)|\.insert\s*\(/)
  assert.doesNotMatch(form, /name="(?:user_id|player_name|materialKind|amount_micro_scu)"/)
})

test('page retains inventory read boundary and loads existing active locations', () => {
  assert.match(page, /then\(getShownInventory\)/)
  assert.match(options, /\.from\('inventory_locations'\)/)
  assert.match(options, /\.select\('id, canonical_name, normalized_name, is_system'\)/)
  assert.match(options, /\.eq\('is_archived', false\)/)
})
test('add form manages open, close and focus, and stays open for the next entry', () => {
  assert.match(form, /const addTriggerRef = useRef<HTMLButtonElement>\(null\)/)
  assert.match(form, /const materialRef = useRef<HTMLInputElement>\(null\)/)
  assert.match(form, /ref=\{addTriggerRef\}/)
  assert.match(form, /ref=\{materialRef\}/)
  assert.match(form, /lotDrafts\.openAdd\(player\.id, emptyFields\(fallbackLocationId\)\)\s*requestAnimationFrame\(\(\) => materialRef\.current\?\.focus\(\)\)/)
  assert.match(form, /if \(next\.ok\) \{\s*lotDrafts\.changeAdd\(player\.id, \{ pending: false, result: next, fields: \{ material: '', amount: '', quality: '' \} \}\)\s*if \(lotDrafts\.isOnScreen\(player\.id\)\) requestAnimationFrame/)
  assert.match(form, /lotDrafts\.closeAdd\(player\.id\)\s*requestAnimationFrame\(\(\) => addTriggerRef\.current\?\.focus\(\)\)/)
  assert.match(form, /<span role="status">\{pending \? 'Speichern …' : null\}<\/span>/)
  assert.doesNotMatch(form, /window\.(?:confirm|alert)/)
})
