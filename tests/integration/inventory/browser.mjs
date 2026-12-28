// The inventory per player in the real web app: separate accounts in separate
// browser sessions against the local stack. Start: see README.md.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { crewHelpers } from '../../crew-management-scenarios.mjs'
import { inventoryHelpers } from '../../inventory-player-scenarios.mjs'
import { loadLiveCatalog } from '../blueprint-sync/live-catalog.mjs'
import { account, admin, app, d, h, mobile, noOverflow, press, says, shot, signIn, stack } from '../crew-management/app.mjs'

const OWN = `${app}/vector/inventory`
const CREW = `${OWN}/crew`
const SHARED_TEXT = 'Für alle aktuellen und künftigen Crews dieses Players sichtbar'
const form = page => page.locator('.inventory-add form')
const field = (page, name) => form(page).getByLabel(name, { exact: true })
const save = page => form(page).getByRole('button', { name: 'Speichern', exact: true })
const row = (page, id) => page.locator(`#lot-${id}`)
const toggle = (page, id) => row(page, id).getByRole('switch')
const kpi = (page, name) => page.locator('.inventory-kpi-strip dl > div').filter({ has: page.locator('dt', { hasText: name }) })
  .locator('.inventory-kpi-strip__value')
const settled = page => page.locator('html:not([data-scope-change])').waitFor()

/** Opens the page and reads the total from the screen, not from the database. */
async function total(page, url) {
  await page.goto(url)
  await kpi(page, 'Menge SCU').waitFor()
  return Number((await kpi(page, 'Menge SCU').innerText()).replace(/[^\d,]/g, '').replace(',', '.'))
}
async function fill(page, { material = 'Agricium', amount, quality = '700', isPrivate }) {
  if (await form(page).count() === 0) await press(page, 'Lot hinzufügen')
  await field(page, 'Material').fill(material)
  await field(page, 'Menge').fill(String(amount))
  await field(page, 'Qualität').fill(quality)
  if (isPrivate !== undefined) await field(page, 'Privat').setChecked(isPrivate)
}
async function enter(page, entry) {
  await fill(page, entry)
  await save(page).click()
  await page.waitForFunction(() => document.querySelector('#lot-amount')?.value === '')
}
const open = async (page, material = 'Agricium') => {
  const group = page.locator('details.inventory-group', { has: page.locator('summary', { hasText: material }) }).first()
  if (!await group.evaluate(el => el.open)) await group.locator('summary').first().click()
}

test('acceptance matrix with three accounts, two players and two crews', async t => {
  const c = crewHelpers(d, h)
  const i = inventoryHelpers(d, h)
  const [a, b, x] = [await h.account('A-One', 'A-Two'), await h.account('B-One'), await h.account('C-One')]
  const [a1, a2] = a.players
  const red = await c.create(b.session, 'Rot')
  await h.join(b.session, red, b.players[0])
  await c.join(b, red, a, a1)
  const blue = await c.create(x.session, 'Blau')
  await h.join(x.session, blue, x.players[0])
  await c.join(x, blue, a, a1)
  await i.add(b.session, b.players[0], 3)
  await i.add(x.session, x.players[0], 7)
  await i.activate(a, red); await i.activate(b, red); await i.activate(x, blue)
  const [pa, pb, px] = [await signIn(a.user), await signIn(b.user), await signIn(x.user)]
  const url = `${OWN}?player=${a1}`
  let ten, four

  await t.test('several players: the target is chosen, never assumed', async () => {
    await pa.goto(OWN)
    await says(pa, 'Wähle oben deinen Player.')
    assert.equal(await pa.locator('.inventory-add').count(), 0)
    await pa.getByLabel('PLAYER', { exact: true }).selectOption({ label: 'A-One (unbestätigt)' })
    await pa.waitForURL(url)
    await says(pa, 'A-One hat noch kein Material im Inventar.')
  })

  await t.test('quick entry: the visibility is shown before saving, the form stays ready', async () => {
    await fill(pa, { amount: 10 })
    assert.equal(await field(pa, 'Privat').isChecked(), false)
    await says(pa, SHARED_TEXT)
    await shot(pa, '01-desktop-schnellerfassung-geteilt')
    await save(pa).click()
    await says(pa, 'Lot wurde zum Inventar hinzugefügt.')
    await pa.waitForFunction(() => document.activeElement?.id === 'lot-material')
    await fill(pa, { amount: 4, isPrivate: true })
    await says(pa, 'Nur für dich')
    await save(pa).click()
    await pa.waitForFunction(() => document.querySelector('#lot-amount')?.value === '')
    assert.equal(await field(pa, 'Privat').isChecked(), true, 'the visible choice stays for the next entry')
    await open(pa)
    const lots = (await i.own(a.session, a1)).lots
    assert.equal(lots.length, 2, 'same material, quality and place, but never joined across the private switch')
    ten = lots.find(l => !l.is_private).inventory_id
    four = lots.find(l => l.is_private).inventory_id
    await noOverflow(pa, 'Mein Inventar on a desktop')
    await shot(pa, '02-desktop-mein-inventar')
  })

  const check = async (own, inRed, inBlue) => {
    await i.activate(a, blue)
    assert.deepEqual([await total(pa, url), await total(pb, CREW), await total(px, CREW), await total(pa, CREW)], [own, inRed, inBlue, inBlue])
    await pa.goto(url)
    await open(pa)
  }
  await t.test('14 / 13 / 17; own private lots are left out of the own crew view too', async () => {
    await check(14, 13, 17)
    await pa.goto(CREW)
    await says(pa, 'Crew: Blau')
    await open(pa)
    assert.equal(await row(pa, four).count(), 0)
    assert.equal((await pa.content()).includes(`inventory_id\\":\\"${four}\\"`), false, 'not even in the delivered page')
    assert.equal(await pa.getByRole('button', { name: /Bearbeiten|Löschen|Lot hinzufügen/ }).count(), 0)
    assert.equal(await pa.getByRole('switch').count(), 0)
    await shot(pa, '03-desktop-crew-inventar')
  })
  await t.test('10 private: 14 / 3 / 7, only the visibility changed', async () => {
    const before = await i.find(a.session, a1, ten)
    await pa.goto(url)
    await open(pa)
    await toggle(pa, ten).click()
    await says(pa, 'Das Lot ist jetzt privat und nur für dich sichtbar.')
    await row(pa, ten).getByRole('switch', { checked: true }).waitFor()
    const { is_private, revision, ...rest } = await i.find(a.session, a1, ten)
    assert.equal(is_private, true)
    assert.deepEqual(rest, (({ is_private: _p, revision: _r, ...r }) => r)(before))
    await check(14, 3, 7)
  })
  await t.test('shared again: 14 / 13 / 17', async () => {
    await toggle(pa, ten).click()
    await says(pa, 'Das Lot ist jetzt geteilt')
    await check(14, 13, 17)
  })
  await t.test('private lot 4 becomes 6 by an inline edit: 16 / 13 / 17', async () => {
    await row(pa, four).getByRole('button', { name: 'Bearbeiten' }).click()
    const edit = pa.locator('[data-inline-editor]')
    await edit.getByText('Privat: Nur für dich').waitFor()
    await edit.getByLabel('Menge').fill('6')
    await edit.getByRole('button', { name: 'Speichern' }).click()
    await says(pa, 'Lot wurde aktualisiert.')
    await check(16, 13, 17)
  })
  await t.test('A leaves Rot: 16 / 3 / 17, the second player keeps 22', async () => {
    await enterFor(pa, a2, 22)
    await h.ok(a.session, 'leave_crew_v1', { p_contract_version: 1, p_operation_id: i.target({}).p_operation_id, p_group_id: red })
    await check(16, 3, 17)
    assert.equal(await total(pa, `${OWN}?player=${a2}`), 22)
  })
  async function enterFor(page, player, amount) {
    await page.goto(`${OWN}?player=${player}`)
    await enter(page, { amount })
  }

  await t.test('from the crew view to the right player and lot, and back to the same place', async () => {
    await pa.goto(CREW)
    await open(pa)
    await row(pa, ten).getByRole('link', { name: 'In Mein Inventar bearbeiten' }).click()
    await pa.waitForURL(new RegExp(`player=${a1}#lot-${ten}`))
    const edit = pa.locator('[data-inline-editor]')
    await edit.waitFor()
    assert.equal(await edit.getByLabel('Menge').inputValue(), '10')
    await edit.getByRole('button', { name: 'Abbrechen' }).click()
    await pa.waitForURL(/\/crew/)
    await row(pa, ten).waitFor()
    // The visit to the lot of A-One was no choice: this tab stays with the player it showed before.
    await pa.getByRole('link', { name: 'Mein Inventar', exact: true }).click()
    await says(pa, 'Player: A-Two')
  })

  await t.test('switching the crew in the header moves nothing and shows the other crew at once', async () => {
    await c.join(b, red, a, a1)
    await pa.goto(CREW)
    await says(pa, 'Crew: Blau')
    await pa.getByLabel('AKTIVE CREW', { exact: true }).selectOption({ label: 'Rot' })
    await says(pa, 'Crew: Rot')
    await settled(pa)
    assert.equal(await pa.getByText('C-One').count(), 0)
    assert.equal(Number(await kpi(pa, 'Menge SCU').innerText().then(s => s.replace(/[^\d]/g, ''))), 13)
    assert.equal(await i.mine(a.session, a1), 16)
  })

  await t.test('the Fabricator gets shared lots only', async () => {
    await loadLiveCatalog(stack, admin)
    await i.add(a.session, a1, 1, true, { p_quality: 613 })
    await i.add(a.session, a1, 1, false, { p_quality: 614 })
    await pa.goto(`${app}/vector/fabricator`)
    await pa.locator('.fabricator-filters').waitFor()
    const content = await pa.content()
    assert.match(content, /quality\\":614/)
    assert.doesNotMatch(content, /quality\\":613/)

    // Direct calls beside the form change nothing here and in both inventories.
    const seen = async () => {
      await pa.reload()
      await pa.locator('.fabricator-filters').waitFor()
      // While the header settles the player, the page hides its data on purpose.
      await pa.waitForFunction(() => document.querySelector('main').innerText !== '')
      return [await pa.locator('main').innerText(), await i.mine(a.session, a1), await i.total(b, red)]
    }
    const before = await seen()
    for (const [extra, code] of [[{ p_material: 'Unobtainium' }, 'MATERIAL_UNKNOWN'],
      [{ p_input_unit: 'COUNT', p_amount_micro_scu: '999' }, 'UNIT_NOT_ALLOWED_FOR_MATERIAL_KIND']]) {
      const request = await i.lot(a1, 999, false, extra)
      for (let n = 0; n < 2; n++) await h.fails(a.session, 'add_inventory_lot_v1', request, code)
    }
    assert.deepEqual(await seen(), before)
  })
})

test('one player without crew or confirmation: failures, double click, second session, late answer', async t => {
  const i = inventoryHelpers(d, h)
  const a = await h.account('S-One')
  const [player] = a.players
  const page = await signIn(a.user)
  const amounts = async () => (await i.own(a.session, player)).lots.map(l => Number(l.amount)).sort((m, n) => m - n)
  await page.goto(OWN)
  await says(page, 'Player: S-One')

  await t.test('an error keeps the inputs', async () => {
    await fill(page, { amount: '2,5', quality: '1001' })
    await save(page).click()
    await says(page, 'Die Qualität muss zwischen 0 und 1000 liegen.')
    assert.deepEqual([await field(page, 'Material').inputValue(), await field(page, 'Menge').inputValue()], ['Agricium', '2,5'])
    await fill(page, { material: 'Agriciumm', amount: '2,5' })
    await save(page).click()
    await says(page, 'Dieses Material gibt es im LIVE Katalog nicht.')
    assert.deepEqual(await amounts(), [])
  })
  await t.test('a lost answer: saved once although it is sent again', async () => {
    await fill(page, { material: 'agricium', amount: '2,5' })
    stack.control.dropNext = 'add_inventory_lot_v1'
    await save(page).click()
    await says(page, 'Das Speichern wurde nicht bestätigt.')
    assert.equal(await field(page, 'Menge').inputValue(), '2,5')
    await save(page).click()
    await says(page, 'Lot wurde zum Inventar hinzugefügt.')
    assert.deepEqual(await amounts(), [2.5])
  })
  await t.test('a double click books once; the next equal entry is added on purpose', async () => {
    await fill(page, { amount: 1, quality: '800' })
    await save(page).dblclick()
    await page.waitForFunction(() => document.querySelector('#lot-amount')?.value === '')
    await page.waitForTimeout(500)
    assert.deepEqual(await amounts(), [1, 2.5])
    await enter(page, { amount: 1, quality: '800' })
    await says(page, 'Menge wurde dem bestehenden Lot hinzugefügt.')
    assert.deepEqual(await amounts(), [2, 2.5])
  })
  await t.test('two private lots: both there after a reload and changed one by one', async () => {
    await enter(page, { amount: 5, quality: '801', isPrivate: true })
    await enter(page, { amount: 6, quality: '802' })
    await page.reload()
    await open(page)
    assert.equal(await page.getByRole('switch', { checked: true }).count(), 2)
    const [five, six] = (await i.own(a.session, player)).lots.filter(l => l.is_private).sort((m, n) => m.quality - n.quality)
    await toggle(page, five.inventory_id).click()
    await says(page, 'Das Lot ist jetzt geteilt')
    assert.equal((await i.find(a.session, player, five.inventory_id)).is_private, false)
    assert.deepEqual(await i.find(a.session, player, six.inventory_id), six)
  })
  await t.test('changed in a second session: shown first, replaced only on purpose', async () => {
    const lot = (await i.own(a.session, player)).lots.find(l => l.quality === 800)
    await row(page, lot.inventory_id).getByRole('button', { name: 'Bearbeiten' }).click()
    const edit = page.locator('[data-inline-editor]')
    await edit.getByLabel('Menge').fill('9')
    await h.ok(await d.login(a.user), 'update_inventory_lot_v1', i.edit(lot, { p_amount_micro_scu: '3000000' }))
    await edit.getByRole('button', { name: 'Speichern' }).click()
    await says(page, 'Aktueller Stand: 3 SCU')
    assert.equal(await edit.getByLabel('Menge').inputValue(), '9')
    assert.equal(Number((await i.find(a.session, player, lot.inventory_id)).amount), 3)
    await shot(page, '04-desktop-parallele-aenderung')
    await edit.getByRole('button', { name: 'Trotzdem speichern' }).click()
    await says(page, 'Lot wurde aktualisiert.')
    assert.equal(Number((await i.find(a.session, player, lot.inventory_id)).amount), 9)
  })
  await t.test('delete needs a confirmation, cancel keeps the lot', async () => {
    const lot = (await i.own(a.session, player)).lots.find(l => l.quality === 802)
    await row(page, lot.inventory_id).getByRole('button', { name: 'Löschen' }).click()
    await row(page, lot.inventory_id).getByRole('button', { name: 'Abbrechen' }).click()
    assert.ok(await i.find(a.session, player, lot.inventory_id))
    await row(page, lot.inventory_id).getByRole('button', { name: 'Löschen' }).click()
    await row(page, lot.inventory_id).getByRole('group').getByRole('button', { name: 'Löschen' }).click()
    await says(page, 'Lot wurde aus dem Inventar gelöscht.')
    assert.equal(await i.find(a.session, player, lot.inventory_id), undefined)
  })
  await t.test('by keyboard only: entry, visibility and saving', async () => {
    await page.reload()
    await page.getByRole('button', { name: 'Lot hinzufügen' }).focus()
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.activeElement?.id === 'lot-material')
    await page.keyboard.type('Beryl')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Tab')
    await page.keyboard.type('7')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await page.keyboard.type('500')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Space')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await says(page, 'Lot wurde zum Inventar hinzugefügt.')
    const lot = (await i.own(a.session, player)).lots.find(l => l.material === 'Beryl')
    assert.deepEqual([Number(lot.amount), lot.is_private], [7, true])
  })
  await t.test('an answer that arrives after the player was changed touches only the first player', async () => {
    const second = await h.addPlayer(a.session, 'S-Two')
    await page.goto(`${OWN}?player=${player}`)
    await fill(page, { amount: 8, quality: '901' })
    await page.route('**/vector/inventory**', async route => {
      if (route.request().method() === 'POST') await new Promise(resolve => setTimeout(resolve, 2000))
      await route.continue()
    })
    const sent = page.waitForResponse(response => response.request().method() === 'POST')
    await save(page).click()
    await page.getByLabel('PLAYER', { exact: true }).selectOption({ label: 'S-Two (unbestätigt)' })
    await sent
    await page.waitForURL(new RegExp(second))
    await settled(page)
    await says(page, 'S-Two hat noch kein Material im Inventar.')
    assert.equal(await form(page).count(), 0, 'no draft of the other player')
    await page.waitForTimeout(500)
    assert.equal(await page.getByText('Lot wurde zum Inventar hinzugefügt.').count(), 0)
    assert.equal((await i.own(a.session, second)).lots.length, 0)
    assert.equal((await i.own(a.session, player)).lots.filter(l => l.quality === 901).length, 1)
    await page.unroute('**/vector/inventory**')
    // Without a stored answer of the old page: the first player shows the new lot.
    await page.getByLabel('PLAYER', { exact: true }).selectOption({ label: 'S-One (unbestätigt)' })
    await open(page)
    await says(page, 'Q901')
  })
  await t.test('a foreign or removed player in the address opens nothing', async () => {
    const other = await h.account('F-One')
    for (const target of [other.players[0], 'x']) {
      await page.goto(`${OWN}?player=${target}`)
      await says(page, 'Dieser Player gehört nicht zu deinem Konto oder wurde entfernt.')
      assert.equal(await page.locator('.inventory-add').count(), 0)
    }
  })
})

test('lots from before: visible only to their owner, assigned on purpose, still private', async () => {
  const i = inventoryHelpers(d, h)
  const user = await account('alt')
  await stack.sql(`INSERT INTO public.inventory (user_id, player_name, material, amount, amount_micro_scu, input_unit, quality, location_id)
    SELECT $1, 'Alt', m, 5, 5000000, 'SCU', 600, id FROM public.inventory_locations, unnest(ARRAY['Agricium', 'Beryl']) m
    WHERE normalized_name = 'unbekannt'`, [user.id])
  const page = await signIn(user, mobile)
  await page.goto(OWN)
  await says(page, 'Du hast noch keinen Player angelegt.')
  await says(page, 'Es gibt 2 Lots, die noch keinem Player zugeordnet sind.')
  const session = await d.login(user)
  const player = await h.addPlayer(session, 'Alt-One')
  await page.reload()
  await page.getByRole('heading', { name: 'Lots ohne Player' }).waitFor()
  await shot(page, '05-mobil-lots-ohne-player')
  await page.getByRole('checkbox', { name: /Beryl/ }).check()
  await press(page, '1 Lot Alt-One zuordnen')
  await says(page, 'Die Lots sind zugeordnet.')
  const own = await i.own(session, player)
  assert.deepEqual(own.lots.map(l => [l.material, l.is_private]), [['Beryl', true]])
  assert.equal(own.unassigned.length, 1)
})

test('phone: both views and the open entry at 320 and 375 pixels', async () => {
  const c = crewHelpers(d, h)
  const i = inventoryHelpers(d, h)
  const a = await h.account('Mobil-Pilot-One', 'Mobil-Pilot-Two')
  const [one] = a.players
  const group = await c.create(a.session, 'Mobil')
  await h.join(a.session, group, one)
  await i.activate(a, group)
  await i.add(a.session, one, 12.5)
  await i.add(a.session, one, 4, true)
  const page = await signIn(a.user, mobile)
  for (const width of [320, 375]) {
    await page.setViewportSize({ width, height: 812 })
    await page.goto(`${OWN}?player=${one}`)
    await fill(page, { amount: 3, isPrivate: true })
    await open(page)
    await noOverflow(page, `Mein Inventar at ${width}`)
    for (const box of await Promise.all([save(page), field(page, 'Material'), field(page, 'Menge')].map(l => l.boundingBox()))) {
      assert.ok(box.x >= 0 && box.x + box.width <= width && box.height >= 40, JSON.stringify(box))
    }
    await shot(page, `06-mobil-${width}-mein-inventar`)

    // Quantity, visibility and the actions of every lot are in the window, nothing scrolls sideways.
    const reachable = async (locator, what) => {
      const box = await locator.boundingBox()
      assert.ok(box && box.width > 0 && box.x >= 0 && box.x + box.width <= width, `${what} at ${width}: ${JSON.stringify(box)}`)
    }
    const lots = page.locator('tr[id^="lot-"]')
    assert.ok(await lots.count() >= 2)
    for (const lot of await lots.all()) {
      await reachable(lot.locator('[data-cell="amount"]'), 'quantity')
      await reachable(lot.getByRole('switch'), 'visibility')
      await reachable(lot.getByRole('button', { name: 'Bearbeiten' }), 'edit')
      await reachable(lot.getByRole('button', { name: 'Löschen' }), 'delete')
      assert.ok(await lot.getByRole('cell').count() >= 6, 'still a table for screen readers')
    }
    assert.ok(await page.locator('.vector-inventory-table').evaluateAll(all => all.every(el => el.scrollWidth <= el.clientWidth + 1)))
    await lots.first().getByRole('button', { name: 'Bearbeiten' }).click()
    const editor = page.locator('[data-inline-editor]')
    for (const name of ['Menge', 'Qualität', 'Lagerort']) await reachable(editor.getByLabel(name, { exact: true }), name)
    await reachable(editor.getByRole('button', { name: 'Speichern' }), 'save')
    await noOverflow(page, `open editor at ${width}`)
    await shot(page, `08-mobil-${width}-bearbeiten`)
    await editor.getByRole('button', { name: 'Abbrechen' }).click()

    // Filters are folded; an active one is named even when folded again.
    const quality = page.getByLabel('Qualität von')
    const folded = page.getByRole('button', { name: /^Filter und Sortierung/ })
    assert.equal(await quality.isVisible(), false)
    await page.getByLabel('Suche', { exact: true }).waitFor()
    await folded.click()
    await quality.fill('1000')
    await says(page, 'Keine Treffer für diesen Filter.')
    if (width === 320) await shot(page, '09-mobil-320-filter-offen')
    await folded.click()
    assert.equal(await quality.isVisible(), false)
    await page.getByRole('button', { name: 'Filter und Sortierung (1 aktiv)' }).waitFor()
    await press(page, 'Filter zurücksetzen')
    await lots.first().waitFor({ state: 'attached' })
    await page.goto(CREW)
    await open(page)
    await noOverflow(page, `Crew-Inventar at ${width}`)
    await shot(page, `07-mobil-${width}-crew-inventar`)
  }
})

test('removing a player: warned with the number of lots, hidden for everybody, nothing moves', async () => {
  const c = crewHelpers(d, h)
  const i = inventoryHelpers(d, h)
  const [a, b] = [await h.account('Weg-One', 'Weg-Two'), await h.account('Weg-Mate')]
  const [one, two] = a.players
  const crew = await c.create(b.session, 'Abschied')
  await h.join(b.session, crew, b.players[0])
  await c.join(b, crew, a, one)
  await i.activate(b, crew)
  await i.add(a.session, one, 10)
  await i.add(a.session, one, 4, true)
  await i.add(a.session, two, 22)
  const [page, mate] = [await signIn(a.user), await signIn(b.user)]
  assert.equal(await total(mate, CREW), 10)

  await page.goto(`${app}/account/security`)
  await page.locator('summary[aria-label="Weg-One entfernen"]').click()
  await says(page, '2 Lots bleiben gespeichert, werden aber ausgeblendet. Du siehst danach nur noch ihre Anzahl. Den Crews fehlt dann ein geteiltes Lot.')
  await says(page, 'VECTOR bucht sie auf keinen anderen Player um und verspricht keine Wiederherstellung.')
  await shot(page, '10-desktop-player-entfernen')
  // The number cannot be read: said, not shown as empty.
  await stack.sql('REVOKE EXECUTE ON FUNCTION public.get_my_inventory_v1(jsonb, jsonb) FROM authenticated')
  try {
    await page.reload()
    await page.locator('summary[aria-label="Weg-One entfernen"]').click()
    await says(page, 'Der Umfang konnte gerade nicht geladen werden.')
  } finally {
    await stack.sql('GRANT EXECUTE ON FUNCTION public.get_my_inventory_v1(jsonb, jsonb) TO authenticated')
  }
  await page.setViewportSize(mobile)
  await page.reload()
  await page.locator('summary[aria-label="Weg-One entfernen"]').click()
  await noOverflow(page, 'warning on a phone')
  await shot(page, '11-mobil-player-entfernen')
  await press(page, 'Weg-One endgültig entfernen')
  await says(page, 'Der Player wurde entfernt.')

  assert.equal(await total(page, OWN), 22, 'the other player keeps exactly its own stock')
  await says(page, '2 Lots gehören zu einem Player, den du entfernt hast.')
  assert.equal(await page.getByRole('heading', { name: 'Lots ohne Player' }).count(), 0, 'never offered as unassigned')
  await mate.goto(CREW)
  await says(mate, 'In dieser Crew gibt es noch keine geteilten Lots.')
  assert.equal((await stack.sql('SELECT count(*)::int AS n FROM public.inventory WHERE game_account_id = $1', [one]))[0].n, 2, 'kept in the database')
})

test('both inventory pages say LIVE, also with PTU in the address', async () => {
  const a = await h.account('Kanal-One')
  await inventoryHelpers(d, h).add(a.session, a.players[0], 5)
  const page = await signIn(a.user)
  for (const url of [OWN, `${OWN}?channel=PTU`, CREW]) {
    await page.goto(url)
    await says(page, 'Material von Testservern (PTU) gehört nicht hierher')
  }
})
