import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

// Rules of the common state of blueprints, crews and inventory that no other
// file covers: warning before a player is removed, LIVE only, small screens.

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8')
const load = async path => import(`data:text/javascript,${encodeURIComponent(ts.transpileModule(await read(path),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText)}`)

test('removing a player: the warning names every lot, and a failed count is never shown as empty', async () => {
  const { removalInventoryText } = await load('lib/players/player-removal.ts')
  assert.equal(removalInventoryText({ total: 0, shared: 0 }), 'Es ist leer.')
  assert.match(removalInventoryText({ total: 1, shared: 0 }), /^Ein Lot bleibt gespeichert, wird aber ausgeblendet\. Du siehst danach nur noch die Anzahl\. VECTOR bucht es auf keinen anderen/)
  assert.match(removalInventoryText({ total: 5, shared: 1 }), /^5 Lots bleiben gespeichert, werden aber ausgeblendet\. Du siehst danach nur noch ihre Anzahl\. Den Crews fehlt dann ein geteiltes Lot\./)
  assert.match(removalInventoryText({ total: 5, shared: 3 }), /Den Crews fehlen dann 3 geteilte Lots\./)
  assert.match(removalInventoryText(null), /Umfang konnte gerade nicht geladen werden/)
  for (const lots of [null, { total: 1, shared: 1 }, { total: 9, shared: 2 }]) {
    assert.match(removalInventoryText(lots), /verspricht keine Wiederherstellung/)
  }
  const page = await read('app/account/security/page.tsx')
  assert.ok(page.indexOf('removalInventoryText(') < page.indexOf('<form action={revokePlayer}>'), 'before the button')
  assert.doesNotMatch(page, /Ohne ihn kannst du keine Materialien/)
})

test('both inventory pages say that the stock is LIVE only', async () => {
  for (const path of ['app/vector/inventory/page.tsx', 'app/vector/inventory/crew/page.tsx']) {
    assert.match(await read(path), /<StockChannel \/>/, path)
  }
  assert.match(await read('components/inventory/StockChannel.tsx'), /LIVE-Bestand\.<\/strong> Material von Testservern \(PTU\)/)
})

test('the word "Location" is no longer shown to users of the inventory', async () => {
  for (const path of ['InventoryView', 'AddInventoryLotForm', 'EditInventoryLotForm'].map(name => `components/inventory/${name}.tsx`)) {
    assert.doesNotMatch(await read(path), />[^<{]*\bLocations?\b[^<{]*<|placeholder="[^"]*Location/, path)
  }
})

test('small screens: filters fold away but say how many are active; the table keeps its roles', async () => {
  const [view, css] = await Promise.all([read('components/inventory/InventoryView.tsx'), read('app/globals.css')])
  assert.match(view, /className="inventory-filter-controls__toggle" aria-expanded=\{filtersOpen\}/)
  assert.match(view, /activeFilters > 0 \? ` \(\$\{activeFilters\} aktiv\)`/)
  assert.match(css, /\[data-expanded='false'\] > \.inventory-filter-controls__field:not\(\.inventory-filter-controls__search\) \{ display: none; \}/)
  for (const role of ['table', 'rowgroup', 'row', 'columnheader', 'cell']) assert.ok(view.includes(`role="${role}"`), role)
})
