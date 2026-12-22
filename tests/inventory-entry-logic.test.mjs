import assert from 'node:assert/strict'
import test from 'node:test'
import { loadLibModule, readText } from './fabricator-fixture.mjs'

const { createOperationMemory, isUnconfirmed } = await loadLibModule('lib/inventory/operation-memory')
const { findMaterial } = await loadLibModule('lib/inventory/material-search')
const { visibilityText } = await loadLibModule('lib/inventory/inventory-visibility')
const { uuid7 } = await loadLibModule('lib/uuid7')

test('the same entry keeps its operation id until there is an answer, a changed one never does', () => {
  let count = 0
  const memory = createOperationMemory(() => `id-${++count}`)
  assert.equal(memory.idFor('14 SCU'), 'id-1')
  assert.equal(memory.idFor('14 SCU'), 'id-1', 'sent again after a missing answer')
  assert.equal(memory.idFor('13 SCU'), 'id-2')
  assert.equal(memory.idFor('14 SCU'), 'id-3')
  memory.answered()
  assert.equal(memory.idFor('14 SCU'), 'id-4', 'the same amount again on purpose is a new entry')
  assert.deepEqual(['INSERT_FAILED', 'UPDATE_FAILED', 'DELETE_FAILED', 'LOT_CHANGED'].map(isUnconfirmed), [true, true, true, false])
})

test('operation ids are UUIDv7 with the current time', () => {
  const before = Date.now()
  const id = uuid7()
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  const time = parseInt(id.replaceAll('-', '').slice(0, 12), 16)
  assert.ok(time >= before && time <= Date.now())
  assert.notEqual(uuid7(), uuid7())
})

test('material search accepts the exact name in any case and never guesses', () => {
  const units = { Beryl: 'volume', Aluminum: 'volume', 'aluminum ore': 'volume', HADANITE: 'count', Hadanite: 'count' }
  assert.equal(findMaterial(units, ' beryl '), 'Beryl')
  assert.equal(findMaterial(units, 'Hadanite'), 'Hadanite')
  assert.equal(findMaterial(units, 'hadanite'), null, 'two names that differ only in case')
  for (const input of ['', 'Ber', 'Beryll', 'constructor', 'toString']) assert.equal(findMaterial(units, input), null)
})

test('the visibility texts are the agreed ones', () => {
  assert.equal(visibilityText(false), 'Für alle aktuellen und künftigen Crews dieses Players sichtbar')
  assert.equal(visibilityText(true), 'Nur für dich')
})

test('quick entry: names the player, shows who sees the lot before saving, starts shared', async () => {
  const form = await readText('components/inventory/AddInventoryLotForm.tsx')
  assert.match(form, /useState\(false\)[\s\S]*const \[isPrivate, setIsPrivate\] = useState\(false\)/)
  assert.match(form, /role="switch" checked=\{isPrivate\} aria-describedby="lot-private-text"/)
  assert.match(form, /id="lot-private-text" aria-live="polite">\{visibilityText\(isPrivate\)\}/)
  assert.ok(form.indexOf('lot-private-text"') < form.indexOf('>Speichern</button>'))
  assert.match(form, /data\.set\('player', player\.id\)/)
  // The draft belongs to one player: the page gives everything below the choice that player as key.
  assert.match(await readText('app/vector/inventory/page.tsx'), /<div data-crew-data key=\{player\.id\}>/)
})
