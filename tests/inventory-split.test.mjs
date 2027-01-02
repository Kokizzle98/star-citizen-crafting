import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

// File-based contract tests for UX-3a (INVENTORY_UX_V1_1 sections 2, 3, 16).
const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8')
const [own, crew, sw, view, sidebar] = await Promise.all([
  read('app/vector/inventory/page.tsx'),
  read('app/vector/inventory/crew/page.tsx'),
  read('components/inventory/InventorySwitch.tsx'),
  read('components/inventory/InventoryView.tsx'),
  read('components/layout/VectorSidebar.tsx'),
])
const code = source => source.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')

test('Mein Inventar shows one own player and keeps the write controls, without any crew', () => {
  const src = code(own)
  assert.match(src, /requestedPlayer\(searchParams\?\.player\)\.then\(getShownInventory\)/)
  assert.doesNotMatch(src, /getCrewContext|getCrewInventory|CrewStateHint|CrewScope|activeGroup/)
  assert.match(src, /<AddInventoryLotForm/)
  assert.match(src, /\{own && player && \([\s\S]*<AddInventoryLotForm player=\{player\}/, 'form only renders for a chosen player')
  assert.match(src, /page="own"/)
  assert.match(src, /<h1>Mein Inventar<\/h1>/)
  assert.match(src, /label="Mein Inventar"/)
  assert.match(src, /\{player\.handle\} hat noch kein Material im Inventar\. Lege mit „Lot hinzufügen“ das erste an\./)
  assert.match(src, /<InventorySwitch active="own"/)
})

test('Crew-Inventar is read-only: no Quick Add, no editing, no deleting', () => {
  const src = code(crew)
  assert.doesNotMatch(src, /AddInventoryLotForm/)
  assert.doesNotMatch(src, /EditInventoryLotForm|submitInventoryLot|inventory-write|inventory-update-write|inventory-delete-write/)
  assert.match(src, /page="crew"/)
  assert.match(src, /locations=\{null\}/)
  assert.match(src, /<h1>Crew-Inventar<\/h1>/)
  assert.match(src, /label="Crew-Inventar"/)
  assert.match(src, /<InventorySwitch active="crew"/)
  assert.doesNotMatch(src, /rows\.filter/, 'all crew lots are shown')
})

test('write controls in the view only exist for own lots on Mein Inventar', () => {
  const src = code(view)
  assert.match(src, /const canEdit = own && row\.own/)
  assert.match(src, /const canDelete = own && row\.own/)
  assert.match(src, /Nur ansehen/)
  assert.match(src, /In Mein Inventar bearbeiten/)
  assert.match(src, /\{own && <td role="cell" data-cell="private"><button type="button" role="switch"/)
  assert.match(src, /aria-label=\{label\}/)
  assert.doesNotMatch(src, /aria-label="Crew-Inventar"/)
})

test('switch has two links and marks the active page', () => {
  assert.match(sw, /href=\{withPlayer\(OWN_PATH, player\)\} aria-current=\{active === 'own' \? 'page' : undefined\}>Mein Inventar</)
  assert.match(sw, /href=\{withPlayer\(CREW_PATH, player\)\} aria-current=\{active === 'crew' \? 'page' : undefined\}>Crew-Inventar</)
})

test('sidebar: Inventory is active on both routes, Dashboard stays exact', () => {
  assert.match(sidebar, /item\.href === '\/vector'\s*\?\s*pathname === item\.href\s*:\s*pathname === item\.href \|\| pathname\.startsWith\(`\$\{item\.href\}\/`\)/)
  // Same logic as in the sidebar, evaluated.
  const active = (pathname, href) => href === '/vector' ? pathname === href : pathname === href || pathname.startsWith(`${href}/`)
  assert.ok(active('/vector/inventory', '/vector/inventory'))
  assert.ok(active('/vector/inventory/crew', '/vector/inventory'))
  assert.ok(!active('/vector/inventory/crew', '/vector'))
  assert.ok(!active('/vector/inventory', '/vector'))
  assert.ok(active('/vector', '/vector'))
  assert.ok(!active('/vector/inventory-x', '/vector/inventory'))
})
