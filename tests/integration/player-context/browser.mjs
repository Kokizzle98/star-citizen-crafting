// One player and one crew for all pages, in the real web app: two accounts,
// three players (A and B in one account, C in the other) and two crews
// (X: A and C, Y: A and B) against the local stack. Start: see README.md.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { crewHelpers } from '../../crew-management-scenarios.mjs'
import { inventoryHelpers } from '../../inventory-player-scenarios.mjs'
import { loadLiveCatalog } from '../blueprint-sync/live-catalog.mjs'
import { admin, app, d, h, holdScripts, lateCrew, noOverflow, pick, press, says, shot, signIn, stack } from '../crew-management/app.mjs'

const MONDE = 'f43c9684-1a3a-4783-9469-4a61fe0ccc98' // public catalog id of "Monde Legs Delta Camo"
const INVENTORY = `${app}/vector/inventory`
const CREW = `${INVENTORY}/crew`
const BLUEPRINTS = `${app}/vector/blueprints`
const FABRICATOR = `${app}/vector/fabricator`

const playerSelect = page => page.getByLabel('PLAYER', { exact: true })
const choose = (page, handle) => pick(playerSelect(page), { label: `${handle} (unbestätigt)` })
const chooseCrew = async (page, name) => {
  await pick(page.getByLabel('AKTIVE CREW', { exact: true }), { label: name })
  await says(page, 'Crew wurde gewechselt.')
  await settled(page)
}
const settled = page => page.locator('html:not([data-scope-change]):not([data-account-change])').waitFor()
const shown = page => playerSelect(page).evaluate(el => el.selectedOptions[0].textContent.split(' ')[0])
const form = page => page.locator('.inventory-add form')
const strip = page => page.getByRole('region', { name: 'Pausierte Entwürfe' })
const hint = page => page.locator('main .blueprint-notice', { hasText: 'nicht mit' })
/** What a person does by going to another tab and coming back. */
const comeBack = page => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
const remembered = async page => (await page.context().cookies()).find(c => c.name.startsWith('vector_player_'))?.value
async function total(page) {
  await page.goto(CREW)
  const value = page.locator('.inventory-kpi-strip dl > div').filter({ has: page.locator('dt', { hasText: 'Menge SCU' }) }).locator('.inventory-kpi-strip__value')
  await value.waitFor()
  await settled(page)
  return Number((await value.innerText()).replace(/[^\d,]/g, '').replace(',', '.'))
}
async function monde(page) {
  await page.goto(BLUEPRINTS)
  await page.locator('#blueprint-search').fill('Monde Legs Delta Camo')
  const row = page.locator('.blueprint-table tbody tr').first()
  await row.waitFor()
  await settled(page)
  return (await row.innerText()).replace(/\s+/g, ' ')
}

let ab, c, A, B, C, X, Y, i, crews
test('set-up: accounts, players and crews', async () => {
  await loadLiveCatalog(stack, admin)
  crews = crewHelpers(d, h)
  i = inventoryHelpers(d, h)
  ab = await h.account('Player-A', 'Player-B')
  c = await h.account('Player-C')
  ;[A, B] = ab.players
  ;[C] = c.players
  X = await crews.create(ab.session, 'Crew X')
  Y = await crews.create(ab.session, 'Crew Y')
  await h.join(ab.session, X, A)
  await h.join(ab.session, Y, A)
  await h.join(ab.session, Y, B)
  await crews.join(ab, X, c, C)
  await i.activate(ab, X)
  await i.activate(c, X)
  await i.add(ab.session, A, 10)
  await i.add(ab.session, B, 5)
  await i.add(c.session, C, 7)
  const [{ id }] = await d.sql('SELECT id FROM public.blueprints WHERE source_guid = $1', [MONDE])
  await h.ok(ab.session, 'set_blueprint_state_v1', await h.set(ab.session, A, id, 'OWNED'))
})

test('one choice for overview, inventory, blueprints and Fabricator', async t => {
  const page = await signIn(ab.user)

  await t.test('several players: chosen on purpose, asked for once and in the header', async () => {
    assert.equal(await playerSelect(page).inputValue(), '')
    await says(page, 'Wähle oben deinen Player. Die Auswahl gilt für alle Seiten.')
    await page.goto(INVENTORY)
    await says(page, 'Wähle oben deinen Player. Danach siehst du hier sein Inventar.')
    assert.equal(await page.getByRole('button', { name: 'Lot hinzufügen' }).count(), 0)
    await choose(page, 'Player-A')
    await says(page, 'Player: Player-A')
    for (const name of ['Übersicht', 'Inventar', 'Blueprints', 'Fabricator']) {
      await page.locator('.vector-sidebar__nav').getByRole('link', { name, exact: true }).click()
      await page.locator('h1').filter({ hasText: name === 'Inventar' ? 'Mein Inventar' : name }).waitFor()
      await settled(page)
      assert.equal(await shown(page), 'Player-A', name)
      assert.equal(await page.locator('main').getByText('Wähle oben deinen Player').count(), 0, name)
      assert.equal(await page.getByRole('navigation', { name: 'Player auswählen' }).count(), 0, name)
    }
  })

  await t.test('kept after a reload and in a new tab; the crew is not touched', async () => {
    await page.goto(INVENTORY)
    await page.reload()
    await says(page, 'Player: Player-A')
    const other = await page.context().newPage()
    await other.goto(BLUEPRINTS)
    await says(other, 'Player: Player-A')
    await other.close()
    await choose(page, 'Player-B')
    await says(page, 'Player: Player-B')
    const [{ active }] = await d.sql('SELECT active_group_id AS active FROM public.user_settings WHERE user_id = $1', [ab.user.id])
    assert.equal(active, X)
  })

  await t.test('B is not in Crew X: own data and catalog stay, no blueprint of the crew, a fitting player is offered', async () => {
    assert.match(await monde(page), /Unbekannt/)
    assert.doesNotMatch(await page.locator('main').innerText(), /Player-C|Verfügbar über/)
    await hint(page).waitFor()
    await shot(page, 'nachher-blueprints-b-ohne-teilnahme', false)
    // The stock may be seen, through A.
    await page.goto(CREW)
    await says(page, 'Zugriff über Player-A. Player-B macht in dieser Crew nicht mit.')
    assert.equal(await total(page), 17)
    await shot(page, 'nachher-crew-inventar-zugriff', false)
    assert.match(await monde(page), /Unbekannt/)
    await hint(page).getByRole('link', { name: 'Zu Player-A wechseln' }).click()
    await says(page, 'Player: Player-A')
    await settled(page)
    assert.equal(await page.locator('#blueprint-search').inputValue(), 'Monde Legs Delta Camo', 'the search stays')
    assert.match(await page.locator('.blueprint-table tbody tr').first().innerText(), /Eigener/)
  })

  await t.test('another crew of the shown player is offered, never chosen', async () => {
    await choose(page, 'Player-B')
    await says(page, 'Player: Player-B')
    await hint(page).getByRole('button', { name: 'Zu Crew Crew Y wechseln' }).click()
    await says(page, 'Crew wurde gewechselt.')
    await settled(page)
    assert.match(await monde(page), /Verfügbar.*Player-A/)
    await chooseCrew(page, 'Crew X')
  })

  await t.test('the Fabricator separates own blueprint, help and material', async () => {
    const lines = async () => (await page.locator('.fabricator-ownership dd').allInnerTexts()).map(x => x.replace(/\s+/g, ' ').trim())
    const open = async () => {
      await page.goto(FABRICATOR)
      await page.locator('#fabricator-search').fill('Monde')
      await page.locator('#fabricator-results [role="option"]').first().click()
      const variant = page.locator('.fabricator-variant summary')
      if (await variant.count()) {
        await variant.click()
        await page.locator('.fabricator-variant').getByRole('button', { name: /Delta Camo/ }).click()
      }
      await page.getByRole('button', { name: /^Beine/ }).click()
      await page.locator('.fabricator-ownership').waitFor()
      await settled(page)
    }
    await open()
    assert.match((await lines())[0], /Für Player-B nicht eingetragen/)
    assert.match((await lines())[1], /Player-B macht in „Crew X“ nicht mit/)
    await choose(page, 'Player-A')
    await page.locator('.fabricator-ownership', { hasText: 'Eigener von Player-A' }).waitFor()
    await settled(page)
    assert.match((await lines())[1], /Unbekannt/)
    await shot(page, 'nachher-fabricator-besitz', false)
  })

  await t.test('back leads to the player of that page, named and with its own data', async () => {
    await page.goto(`${INVENTORY}?player=${A}`)
    await choose(page, 'Player-B')
    await says(page, 'Player: Player-B')
    await page.goBack()
    await says(page, 'Player: Player-A')
    await settled(page)
    assert.equal(await shown(page), 'Player-A')
  })
  await page.context().close()
})

test('a draft belongs to its player', async t => {
  const page = await signIn(ab.user)
  const lots = async player => (await i.own(ab.session, player)).lots
  await page.goto(INVENTORY)
  await choose(page, 'Player-A')
  await says(page, 'Player: Player-A')
  const before = [await total(page)]
  await chooseCrew(page, 'Crew Y')
  before.push(await total(page))
  await chooseCrew(page, 'Crew X')
  await page.goto(INVENTORY)
  const field = name => form(page).getByLabel(name, { exact: true })

  await t.test('paused at the change to B, nothing is saved for anybody', async () => {
    await press(page, 'Lot hinzufügen')
    await field('Material').fill('Titanium')
    await field('Menge').fill('13')
    await field('Qualität').fill('650')
    await choose(page, 'Player-B')
    await says(page, 'Player: Player-B')
    await settled(page)
    assert.equal(await form(page).count(), 0)
    await strip(page).getByText('Entwurf für Player-A pausiert').waitFor()
    await strip(page).getByText('Titanium, 13 SCU').waitFor()
    await shot(page, 'nachher-entwurf-pausiert', false)
    // It waits on other pages too.
    await page.locator('.vector-sidebar__nav').getByRole('link', { name: 'Blueprints', exact: true }).click()
    await says(page, 'Jeder Player hat seinen eigenen Bestand.')
    await strip(page).getByText('Titanium, 13 SCU').waitFor()
    assert.deepEqual([(await lots(A)).length, (await lots(B)).length], [1, 1])
  })

  await t.test('back to A: the same values; saved for A, then private and in no crew total', async () => {
    await strip(page).getByRole('button', { name: 'Entwurf ansehen' }).click()
    await says(page, 'Neues Lot für Player-A')
    await settled(page)
    assert.deepEqual([await field('Material').inputValue(), await field('Menge').inputValue(), await field('Qualität').inputValue()],
      ['Titanium', '13', '650'])
    assert.equal(await strip(page).count(), 0)
    await form(page).getByRole('button', { name: 'Speichern', exact: true }).click()
    await says(page, 'Lot wurde zum Inventar hinzugefügt.')
    const lot = (await lots(A)).find(l => l.material === 'Titanium')
    assert.equal(Number(lot.amount), 13)
    assert.equal((await lots(B)).length, 1)
    assert.equal(await total(page), before[0] + 13)
    await page.goto(INVENTORY)
    await page.locator('details.inventory-group summary', { hasText: 'Titanium' }).first().click()
    await page.locator(`#lot-${lot.inventory_id}`).getByRole('switch').click()
    await says(page, 'Das Lot ist jetzt privat')
    const after = [await total(page)]
    await chooseCrew(page, 'Crew Y')
    after.push(await total(page))
    await chooseCrew(page, 'Crew X')
    assert.deepEqual(after, before)
  })

  await t.test('a changed lot waits in the same way', async () => {
    const lot = (await lots(A)).find(l => l.material === 'Titanium')
    await page.goto(INVENTORY)
    await page.locator('details.inventory-group summary', { hasText: 'Titanium' }).first().click()
    await page.locator(`#lot-${lot.inventory_id}`).getByRole('button', { name: 'Bearbeiten' }).click()
    await page.locator('[data-inline-editor]').getByLabel('Menge').fill('14')
    await choose(page, 'Player-B')
    await says(page, 'Player: Player-B')
    await strip(page).getByText(`Lot #${lot.inventory_id}, Titanium`).waitFor()
    await strip(page).getByRole('button', { name: 'Entwurf ansehen' }).click()
    const editor = page.locator('[data-inline-editor]')
    await editor.waitFor()
    await settled(page)
    assert.equal(await editor.getByLabel('Menge').inputValue(), '14')
    await editor.getByRole('button', { name: 'Abbrechen' }).click()
    await choose(page, 'Player-B')
    await says(page, 'Player: Player-B')
    assert.equal(await strip(page).count(), 0)
    assert.equal(Number((await lots(A)).find(l => l.material === 'Titanium').amount), 13)
  })

  await t.test('sent for A, answered while B is shown: said, and nothing changes for B', async () => {
    await choose(page, 'Player-A')
    await says(page, 'Player: Player-A')
    await settled(page)
    await press(page, 'Lot hinzufügen')
    await field('Material').fill('Titanium')
    await field('Menge').fill('2')
    await field('Qualität').fill('651')
    await field('Privat').check()
    await page.route('**/vector/inventory**', async route => {
      if (route.request().method() === 'POST') await new Promise(resolve => setTimeout(resolve, 1500))
      await route.continue()
    })
    await form(page).getByRole('button', { name: 'Speichern', exact: true }).click()
    await choose(page, 'Player-B')
    await strip(page).getByText('Deine Eingabe wurde für Player-A gespeichert.').waitFor()
    await page.unroute('**/vector/inventory**')
    await settled(page)
    assert.equal(await shown(page), 'Player-B')
    assert.deepEqual([(await lots(A)).length, (await lots(B)).length], [3, 1])
  })
  await page.context().close()
})

test('late answers after A, B and A again are never shown', async () => {
  const page = await signIn(ab.user)
  await page.goto(`${INVENTORY}?player=${A}`)
  await says(page, 'Player: Player-A')
  let late = 0
  await page.route(url => url.searchParams.get('player') === B, async route => {
    await new Promise(resolve => setTimeout(resolve, 2000))
    late++
    await route.continue().catch(() => {})
  })
  await choose(page, 'Player-B')
  // The old numbers are gone at once, the choice is already named.
  await page.locator('html[data-scope-change]').waitFor()
  assert.equal(await page.locator('.inventory-kpi-strip').isVisible(), false)
  assert.equal(await shown(page), 'Player-B')
  await says(page, 'Player wird gewechselt …')
  await choose(page, 'Player-A')
  await settled(page)
  await says(page, 'Player: Player-A')
  await page.waitForTimeout(2500)
  assert.ok(late > 0)
  await settled(page)
  assert.equal(await shown(page), 'Player-A')
  assert.equal(await page.getByText('Player: Player-B').count(), 0)
  await page.context().close()
})

test('two tabs, links and background: only a deliberate choice is remembered', async t => {
  const one = await signIn(ab.user)
  await one.goto(INVENTORY)
  await choose(one, 'Player-A')
  await says(one, 'Player: Player-A')
  assert.equal(await remembered(one), A)
  const two = await one.context().newPage()

  await t.test('a second tab does not change the player behind the first', async () => {
    await two.goto(INVENTORY)
    await choose(two, 'Player-B')
    await says(two, 'Player: Player-B')
    assert.equal(await remembered(one), B)
    await comeBack(one)
    await one.waitForTimeout(500)
    assert.equal(await shown(one), 'Player-A')
    await one.locator('.vector-sidebar__nav').getByRole('link', { name: 'Blueprints', exact: true }).click()
    await says(one, 'Player: Player-A')
    await settled(one)
    await one.goto(INVENTORY)
    await says(one, 'Player: Player-A')
    await settled(one)
    assert.equal(await shown(one), 'Player-A')
    assert.equal(await remembered(one), B)
  })

  await t.test('a link names a player for its tab only; a foreign one opens nothing', async () => {
    const link = await one.context().newPage()
    await link.goto(`${BLUEPRINTS}?player=${A}`)
    await says(link, 'Player: Player-A')
    assert.equal(await remembered(link), B)
    for (const url of [INVENTORY, BLUEPRINTS]) {
      await link.goto(`${url}?player=${C}`)
      await says(link, 'Dieser Player gehört nicht zu deinem Konto')
      assert.equal(await link.getByText('Player: Player-').count(), 0)
      assert.equal(await remembered(link), B)
    }
    await link.close()
  })

  await t.test('the crew belongs to the account: changed in one tab, both tabs follow on return', async () => {
    await one.goto(CREW)
    await says(one, 'Crew: Crew X')
    await two.goto(CREW)
    await chooseCrew(two, 'Crew Y')
    await comeBack(one)
    await says(one, 'Crew: Crew Y')
    await says(one, 'Aktive Crew ist jetzt „Crew Y“.')
    assert.equal(await shown(one), 'Player-A')
    await chooseCrew(two, 'Crew X')
  })

  await t.test('no question while the tab is not used', async () => {
    const asked = []
    one.on('request', request => { if (request.url().includes('/vector/')) asked.push(request.url()) })
    await comeBack(one)
    await settled(one)
    await one.waitForTimeout(1500)
    asked.length = 0
    await one.waitForTimeout(3000)
    assert.deepEqual(asked, [])
  })

  await t.test('signed out in one tab: the other one hides everything at once', async () => {
    await one.goto(INVENTORY)
    await says(one, 'Player: Player-A')
    await press(one, 'Lot hinzufügen')
    await form(one).getByLabel('Material', { exact: true }).fill('Titanium')
    await two.goto(`${app}/vector`)
    await two.locator('.vector-account__trigger').click()
    await two.locator('.vector-account__signout button').click()
    await two.waitForURL(url => !url.pathname.startsWith('/vector'))
    await one.waitForURL(/\/login/)
    assert.equal(await one.getByText('Player-A').count(), 0)
    // Back does not bring the old page.
    await one.goBack().catch(() => {})
    await one.waitForTimeout(1000)
    assert.equal(await one.getByText('Player: Player-A').filter({ visible: true }).count(), 0)
    const answer = await one.request.get(`${app}/vector/context`)
    assert.equal(answer.status(), 401)
    assert.deepEqual(await answer.json(), { stamp: null })
  })
  await one.context().close()
})

for (const width of [1280, 375]) {
  test(`scripts arrive late, ${width} pixels: locked at first, then the first choice counts once`, async () => {
    const page = await signIn(ab.user, { width, height: 812 })
    await page.goto(INVENTORY)
    await choose(page, 'Player-A')
    await says(page, 'Player: Player-A')
    await page.addInitScript(() => {
      window.choices = { cookie: 0, address: 0 }
      const cookie = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')
      Object.defineProperty(document, 'cookie', { get: () => cookie.get.call(document), set: value => {
        if (value.startsWith('vector_player_')) window.choices.cookie += 1
        cookie.set.call(document, value)
      } })
      const push = history.pushState
      history.pushState = function (...args) { window.choices.address += 1; return push.apply(this, args) }
    })

    const release = await holdScripts(page)
    await page.goto(INVENTORY, { waitUntil: 'commit' })
    const select = playerSelect(page)
    await select.waitFor()
    // No waiting helper here: this is what a person meets before React runs.
    assert.equal(await select.isDisabled(), true)
    await select.click({ force: true })
    await select.focus()
    for (const key of ['ArrowDown', 'End', 'P']) await page.keyboard.press(key)
    await assert.rejects(select.selectOption(B, { timeout: 500 }), /Timeout/)
    assert.equal(await select.isDisabled(), true)
    assert.equal(await shown(page), 'Player-A')
    assert.equal(await remembered(page), A)
    assert.deepEqual(await page.evaluate(() => window.choices), { cookie: 0, address: 0 })

    release()
    // Open means it works: chosen at the first moment the browser allows it.
    await page.waitForFunction(() => !document.getElementById('active-player').disabled, null, { polling: 'raf' })
    if (width === 1280) await select.selectOption(B)
    else { await select.focus(); await page.keyboard.press('ArrowDown') }
    await says(page, 'Player: Player-B')
    await settled(page)
    assert.deepEqual(await page.evaluate(() => window.choices), { cookie: 1, address: 1 })
    assert.equal(new URL(page.url()).searchParams.get('player'), B)
    assert.equal(await remembered(page), B)
    await page.reload()
    await says(page, 'Player: Player-B')
    await page.goto(INVENTORY)
    await says(page, 'Player: Player-B')
    await settled(page)
    assert.equal(await shown(page), 'Player-B')
    await noOverflow(page, `late scripts at ${width}`)
    await page.context().close()
  })
}

const activeCrew = async person =>
  (await d.sql('SELECT active_group_id AS id FROM public.user_settings WHERE user_id = $1', [person.user.id]))[0]?.id ?? null
/** Header, stored crew and the data of the page name the same crew, also after a reload. */
async function sameCrew(page, person, group, name) {
  for (const load of [() => page.goto(CREW), () => page.reload()]) {
    await load()
    await page.locator(`[data-active-crew="${group}"]`).waitFor()
    await says(page, `Crew: ${name}`)
    await settled(page)
    assert.equal(await page.locator('#active-crew').evaluate(element => element.selectedOptions[0].textContent), name)
  }
  assert.equal(await activeCrew(person), group)
  assert.equal(await total(page), i.sum((await i.crew(person)).lots))
}

for (const [width, way] of [[1280, 'selection'], [375, 'keyboard']]) {
  test(`crew with late scripts, ${way} at ${width} pixels: locked at first, then saved exactly once`, async () => {
    await i.activate(ab, X)
    const page = await signIn(ab.user, { width, height: 812 })
    await page.goto(`${INVENTORY}?player=${A}`)
    await says(page, 'Player: Player-A')
    const late = await lateCrew(page, CREW, { shown: 'Crew X', crews: ['Crew X', 'Crew Y'], wanted: 'Crew Y' })
    assert.equal(await activeCrew(ab), X)
    await late.open()
    if (way === 'selection') await late.select.selectOption({ label: 'Crew Y' })
    else { await late.select.focus(); await page.keyboard.press('ArrowDown') }
    await says(page, 'Crew wurde gewechselt.')
    await settled(page)
    assert.equal(late.writes(), 1)
    await sameCrew(page, ab, Y, 'Crew Y')
    assert.equal(late.writes(), 1)
    await noOverflow(page, `crew with late scripts at ${width}`)
    await page.context().close()
    await i.activate(ab, X)
  })
}

test('crew with late scripts: none chosen yet, the only one active, no membership', async t => {
  const none = person => d.sql('UPDATE public.user_settings SET active_group_id = NULL WHERE user_id = $1', [person.user.id])
  const one = await h.account('Player-D')
  const D = await crews.create(one.session, 'Crew D')
  await h.join(one.session, D, one.players[0])
  await i.add(one.session, one.players[0], 3)

  for (const count of [1, 2]) {
    await t.test(`${count} without an active one: asked for, saved once`, async () => {
      if (count === 2) await crews.create(one.session, 'Crew E')
      await none(one)
      const page = await signIn(one.user)
      const late = await lateCrew(page, CREW, {
        shown: 'Bitte wählen', crews: count === 1 ? ['Crew D'] : ['Crew D', 'Crew E'], wanted: 'Crew D' })
      assert.equal(await activeCrew(one), null)
      await late.open()
      await late.select.selectOption({ label: 'Crew D' })
      await says(page, 'Crew wurde gewechselt.')
      await settled(page)
      assert.equal(late.writes(), 1)
      await sameCrew(page, one, D, 'Crew D')
      await page.context().close()
    })
  }

  await t.test('the only crew is active: nothing to choose, before and after', async () => {
    assert.equal(await activeCrew(c), X)
    const page = await signIn(c.user)
    const late = await lateCrew(page, CREW, { shown: 'Crew X', crews: ['Crew X'] })
    late.release()
    await says(page, 'Crew: Crew X')
    await settled(page)
    assert.equal(await late.select.isDisabled(), true)
    assert.equal(late.writes(), 0)
    await page.context().close()
  })

  await t.test('no crew: no selection, before and after', async () => {
    const page = await signIn((await h.account('Player-F')).user)
    const release = await holdScripts(page)
    await page.goto(CREW, { waitUntil: 'commit' })
    await says(page, 'Noch keine Crew')
    assert.equal(await page.locator('#active-crew').count(), 0)
    release()
    await page.waitForLoadState('networkidle')
    await says(page, 'Noch keine Crew')
    assert.equal(await page.locator('#active-crew').count(), 0)
    await page.context().close()
  })
})

test('C sees MONDE-01 through A, and nothing after leaving the crew', async () => {
  const page = await signIn(c.user)
  assert.equal(await playerSelect(page).count(), 0, 'one player needs no choice')
  assert.match(await page.locator('.vector-topbar__player').innerText(), /Player-C/)
  assert.match(await monde(page), /Verfügbar.*Player-A/)
  await shot(page, 'nachher-blueprints-c-ueber-a', false)
  // Rights end elsewhere while the page is open.
  await crews.call(c.session, 'leave_crew_v1', { p_group_id: X })
  await comeBack(page)
  await page.locator('[data-active-crew=""]').waitFor()
  await settled(page)
  assert.doesNotMatch(await page.locator('main').innerText(), /Player-A/)
  await page.goto(CREW)
  assert.equal(await page.getByText('Player-A').count(), 0)
  await page.context().close()
})

test('a removed player: its draft, its data and the remembered choice are gone', async () => {
  const extra = await h.account('Weg-A', 'Weg-B')
  const page = await signIn(extra.user)
  await page.goto(INVENTORY)
  await choose(page, 'Weg-A')
  await says(page, 'Player: Weg-A')
  await press(page, 'Lot hinzufügen')
  await form(page).getByLabel('Material', { exact: true }).fill('Titanium')
  await choose(page, 'Weg-B')
  await strip(page).getByText('Entwurf für Weg-A pausiert').waitFor()
  await h.revoke(extra.session, extra.players[0])
  await comeBack(page)
  await page.locator('.vector-topbar__only-player', { hasText: 'Weg-B' }).waitFor()
  assert.equal(await strip(page).count(), 0)
  await h.revoke(extra.session, extra.players[1])
  await comeBack(page)
  await page.locator('.vector-topbar__player').getByRole('link', { name: 'Player anlegen' }).waitFor()
  await settled(page)
  await page.goto(INVENTORY)
  await says(page, 'Du hast noch keinen Player angelegt.')
  await page.context().close()
})

test('320, 375 and 1280 pixels, keyboard', async () => {
  const page = await signIn(ab.user)
  for (const width of [320, 375, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    for (const [name, url] of [['uebersicht', `${app}/vector`], ['inventar', INVENTORY], ['blueprints', BLUEPRINTS], ['fabricator', FABRICATOR]]) {
      await page.goto(url)
      if (width === 320 && name === 'uebersicht') { await choose(page, 'Player-A'); await page.goto(url) }
      await page.waitForLoadState('networkidle')
      await noOverflow(page, `${name} at ${width}`)
      for (const select of [playerSelect(page), page.getByLabel('AKTIVE CREW', { exact: true })]) {
        const box = await select.boundingBox()
        assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.y + box.height <= 800, `${name} at ${width}: ${JSON.stringify(box)}`)
      }
      await shot(page, `nachher-${name}-${width}`, false)
    }
  }
  // Keyboard: the next option, then the same key set on the page as before.
  await page.goto(INVENTORY)
  await playerSelect(page).focus()
  await page.keyboard.press('ArrowDown')
  await says(page, 'Player: Player-B')
  await settled(page)
  assert.ok(await playerSelect(page).evaluate(el => el === document.activeElement), 'the focus stays')
  await page.keyboard.press('Tab')
  assert.ok(await page.getByLabel('AKTIVE CREW', { exact: true }).evaluate(el => el === document.activeElement))
  await page.locator('h1').click()
  await page.keyboard.press('e')
  await page.waitForURL(/\/crew/)
  await page.context().close()
})

test('by touch on a narrow phone: paused draft, the way back and the offered player', async () => {
  const desk = await signIn(ab.user)
  const context = await desk.context().browser().newContext({
    storageState: await desk.context().storageState(), viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true, locale: 'de-DE' })
  await desk.context().close()
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  await page.goto(INVENTORY)
  await choose(page, 'Player-A')
  await says(page, 'Player: Player-A')
  await settled(page)
  await page.getByRole('button', { name: 'Lot hinzufügen', exact: true }).tap()
  await form(page).getByLabel('Material', { exact: true }).fill('Titanium')
  await choose(page, 'Player-B')
  await says(page, 'Player: Player-B')
  await settled(page)
  for (const name of ['Entwurf ansehen', 'Verwerfen']) {
    const box = await strip(page).getByRole('button', { name }).boundingBox()
    assert.ok(box.height >= 44 && box.x >= 0 && box.x + box.width <= 320, `${name}: ${JSON.stringify(box)}`)
  }
  await noOverflow(page, 'paused draft at 320')
  await strip(page).getByRole('button', { name: 'Entwurf ansehen' }).tap()
  await says(page, 'Neues Lot für Player-A')
  await settled(page)
  assert.equal(await form(page).getByLabel('Material', { exact: true }).inputValue(), 'Titanium')
  await form(page).getByRole('button', { name: 'Schließen' }).tap()
  await choose(page, 'Player-B')
  await says(page, 'Player: Player-B')
  await page.goto(BLUEPRINTS)
  await hint(page).getByRole('link', { name: 'Zu Player-A wechseln' }).tap()
  await says(page, 'Player: Player-A')
  await context.close()
})
