// The recommendation of the overview in the real web app: two accounts, three
// players (A and B in one account, C in the other), two crews (X: A and C,
// Y: A and B). The find comes over HTTP from a real desktop sign-in; the
// desktop program itself is simulated. Start: see README.md.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { crewHelpers } from '../../crew-management-scenarios.mjs'
import { inventoryHelpers } from '../../inventory-player-scenarios.mjs'
import { loadLiveCatalog } from '../blueprint-sync/live-catalog.mjs'
import { admin, app, d, h, noOverflow, press, says, shot, signIn, stack } from '../crew-management/app.mjs'

const MONDE = 'f43c9684-1a3a-4783-9469-4a61fe0ccc98' // public catalog id of "Monde Legs Delta Camo"
const OVERVIEW = `${app}/vector`
const INVENTORY = `${app}/vector/inventory`

const playerSelect = page => page.getByLabel('PLAYER', { exact: true })
const settled = page => page.locator('html:not([data-scope-change]):not([data-account-change])').waitFor()
const choose = async (page, handle) => {
  await playerSelect(page).selectOption({ label: `${handle} (unbestätigt)` })
  await says(page, handle)
  await settled(page)
}
const card = page => page.locator('.next-step')
const step = (page, kind, text) => page.locator(`.next-step[data-step="${kind}"]`, { hasText: text }).waitFor()
const strip = page => page.getByRole('region', { name: 'Pausierte Entwürfe' })
const nav = (page, name) => page.locator('.vector-sidebar__nav').getByRole('link', { name, exact: true }).click()
const form = page => page.locator('.inventory-add form')
const comeBack = page => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
const lots = async (session, player) => (await i.own(session, player)).lots
async function draft13(page) {
  await page.goto(`${INVENTORY}?player=${A}`)
  await settled(page)
  await press(page, 'Lot hinzufügen')
  await form(page).getByLabel('Material', { exact: true }).fill('Titanium')
  await form(page).getByLabel('Menge', { exact: true }).fill('13')
  await form(page).getByLabel('Qualität', { exact: true }).fill('650')
}

/** What was settled is kept per browser: a new one names the find of A once more. */
async function hideFind(page) {
  await page.goto(`${OVERVIEW}?player=${A}`)
  await step(page, 'find', 'Monde Legs Delta Camo')
  await card(page).getByRole('button', { name: 'Ausblenden' }).click()
  await step(page, 'start', 'Gemeinsam')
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
})

test('one step for each situation, with the areas in their place', async t => {
  const page = await signIn(ab.user)

  await t.test('several players: the button leads to the choice, nothing is chosen', async () => {
    await step(page, 'blocked', 'Wähle oben deinen Player. Die Auswahl gilt für alle Seiten.')
    await press(page, 'Player wählen')
    assert.ok(await playerSelect(page).evaluate(el => el === document.activeElement))
    assert.equal(await playerSelect(page).inputValue(), '')
  })

  await t.test('in the crew, not in the crew: another normal way in; the three areas stay', async () => {
    await choose(page, 'Player-A')
    await step(page, 'start', 'Gemeinsam verfügbare Blueprints')
    await says(page, 'Neu hier? Lege in')
    await shot(page, 'b-standard-1280')
    await choose(page, 'Player-B')
    await step(page, 'start', 'Player-B macht in „Crew X“ nicht mit.')
    assert.equal(await page.getByText('Neu hier? Lege in').isVisible(), false, 'not asked for the same twice')
    for (const name of ['Inventar', 'Fabricator', 'Blueprints']) {
      assert.ok(await page.locator('.vector-module-card--link', { hasText: name }).first().isVisible(), name)
    }
    await choose(page, 'Player-A')
  })

  await t.test('a blueprint entered by hand is no news', async () => {
    const [{ id }] = await d.sql('SELECT id FROM public.blueprints WHERE source_guid = $1', [MONDE])
    await h.ok(ab.session, 'set_blueprint_state_v1', await h.set(ab.session, B, id, 'OWNED'))
    await page.goto(`${OVERVIEW}?player=${B}`)
    await settled(page)
    await step(page, 'start', 'Dein Inventar')
  })

  await t.test('MONDE-01 booked for A while the page is open: shown on return, only for A, focus untouched', async () => {
    await page.goto(`${OVERVIEW}?player=${A}`)
    await step(page, 'start', 'Gemeinsam')
    await playerSelect(page).focus()
    const { results: [result] } = await h.commit(ab.desktop, A, MONDE)
    assert.equal(result.effect, 'ADDED')
    await comeBack(page)
    await step(page, 'find', 'Monde Legs Delta Camo')
    assert.ok(await playerSelect(page).evaluate(el => el === document.activeElement), 'the focus stays')
    assert.doesNotMatch(await card(page).innerText(), /SCU|gerade/)
    await shot(page, 'b-fund-monde')
    await choose(page, 'Player-B')
    await step(page, 'start', 'Dein Inventar')
    await choose(page, 'Player-A')
    await step(page, 'find', 'Monde Legs Delta Camo')
  })

  await t.test('one click to exactly this recipe, for the same player; settled after that', async () => {
    await card(page).getByRole('link', { name: 'Im Fabricator ansehen' }).click()
    await page.waitForURL(url => url.pathname === '/vector/fabricator' && url.searchParams.get('blueprint') === MONDE)
    await page.locator('.fabricator-ownership', { hasText: 'Eigener von Player-A' }).waitFor()
    assert.match(await page.locator('.fabricator-hero__meta').innerText(), /Monde Legs Delta Camo/)
    assert.ok(await page.locator('#fabricator-detail-title').evaluate(el => el === document.activeElement))
    await page.goBack()
    await step(page, 'start', 'Gemeinsam')
    await page.reload()
    await step(page, 'start', 'Gemeinsam')
    await h.commit(ab.desktop, A, MONDE)
    await comeBack(page)
    await page.waitForTimeout(700)
    await step(page, 'start', 'Gemeinsam')
  })

  await t.test('an id the catalog does not have opens nothing else', async () => {
    await page.goto(`${app}/vector/fabricator?blueprint=00000000-0000-4000-8000-000000000000`)
    await says(page, 'Dieser Blueprint ist im aktiven LIVE-Katalog nicht enthalten.')
    assert.equal(await page.locator('.fabricator-detail').count(), 0)
  })
  await page.context().close()
})

test('a draft of 13 SCU for A', async t => {
  const page = await signIn(ab.user)
  await hideFind(page)

  await t.test('goes first, once, and stays with A while B is shown', async () => {
    await draft13(page)
    await nav(page, 'Übersicht')
    await step(page, 'draft', 'Titanium, 13 SCU')
    await choose(page, 'Player-B')
    await step(page, 'draft', 'Entwurf für Player-A pausiert')
    await strip(page).waitFor({ state: 'hidden' })
    assert.equal(await page.getByRole('button', { name: 'Entwurf ansehen' }).filter({ visible: true }).count(), 1)
    await shot(page, 'b-entwurf-pausiert')
    // On another page the line below the header names it again.
    await nav(page, 'Blueprints')
    await strip(page).getByText('Titanium, 13 SCU').waitFor()
    await nav(page, 'Übersicht')
    await step(page, 'draft', 'Entwurf für Player-A pausiert')
  })

  await t.test('back on purpose, saved for A only', async () => {
    await press(page, 'Entwurf ansehen')
    await says(page, 'Neues Lot für Player-A')
    await settled(page)
    assert.equal(await form(page).getByLabel('Menge', { exact: true }).inputValue(), '13')
    await form(page).getByRole('button', { name: 'Speichern', exact: true }).click()
    await says(page, 'Lot wurde zum Inventar hinzugefügt.')
    assert.deepEqual([(await lots(ab.session, A)).length, (await lots(ab.session, B)).length], [1, 0])
    await nav(page, 'Übersicht')
    await step(page, 'start', 'Gemeinsam')
  })
  await page.context().close()
})

test('rights are checked again: a removed player takes its draft along, and nothing is saved', async () => {
  const extra = await h.account('Weg-A', 'Weg-B')
  const page = await signIn(extra.user)
  await choose(page, 'Weg-A')
  await nav(page, 'Inventar')
  await press(page, 'Lot hinzufügen')
  await form(page).getByLabel('Material', { exact: true }).fill('Titanium')
  await form(page).getByLabel('Menge', { exact: true }).fill('13')
  await form(page).getByLabel('Qualität', { exact: true }).fill('650')
  await h.revoke(extra.session, extra.players[0])
  await form(page).getByRole('button', { name: 'Speichern', exact: true }).click()
  await page.waitForTimeout(1000)
  assert.equal(await page.getByText('Lot wurde zum Inventar hinzugefügt.').count(), 0)
  await nav(page, 'Übersicht')
  await comeBack(page)
  await page.locator('.vector-topbar__only-player', { hasText: 'Weg-B' }).waitFor()
  await settled(page)
  await step(page, 'start', 'Dein Inventar')
  assert.equal(await page.locator('main').getByText('Weg-A').count(), 0)
  await page.context().close()
})

test('a late answer for B is not shown for A; another account sees nothing of the first', async () => {
  const page = await signIn(ab.user)
  await hideFind(page)
  await page.route(url => url.searchParams.get('player') === B, async route => {
    await new Promise(resolve => setTimeout(resolve, 1500))
    await route.continue().catch(() => {})
  })
  await playerSelect(page).selectOption(B)
  await page.locator('html[data-scope-change]').waitFor()
  assert.equal(await card(page).isVisible(), false)
  await playerSelect(page).selectOption(A)
  await settled(page)
  await page.waitForTimeout(2000)
  await step(page, 'start', 'Gemeinsam')
  assert.equal(await card(page).getByText('Player-B').count(), 0)
  await page.context().close()
  const other = await signIn(c.user)
  await step(other, 'start', 'Player-C')
  assert.equal(await other.getByText(/Player-A|Player-B/).count(), 0)
  await other.context().close()
})

test('invitation, no player, no crew: one way each, own functions stay', async () => {
  const guest = await h.person('Gast')
  const page = await signIn(guest.user)
  await step(page, 'start', 'Deinen Bestand kannst du auch ohne Crew pflegen.')
  await says(page, 'Du bist noch in keiner Crew.')
  await crews.invite(ab, X, guest)
  await page.reload()
  await step(page, 'task', 'Du hast eine offene Einladung')
  assert.equal(await page.getByText('Du bist noch in keiner Crew.').filter({ visible: true }).count(), 0)
  await card(page).getByRole('link', { name: 'Einladung ansehen' }).click()
  await page.waitForURL(/\/vector\/crews/)
  await page.context().close()
  const nobody = await signIn((await h.person()).user)
  await step(nobody, 'blocked', 'Lege zuerst deinen Player an')
  await nobody.context().close()
})

test('the offer of the tour and the tour itself: not asked for the same twice', async () => {
  const page = await signIn(c.user, undefined, { keepOffer: true })
  await page.getByText('Willkommen bei VECTOR!').waitFor()
  assert.equal(await page.getByText('Neu hier? Lege in').isVisible(), false)
  await page.locator('.tour-offer').getByRole('button', { name: 'Tour starten' }).click()
  await says(page, 'Schritt 1 von')
  await press(page, 'Weiter')
  await says(page, 'Schritt 2 von')
  await press(page, 'Tour beenden')
  await says(page, 'Neu hier? Lege in')
  await page.context().close()
})

test('320, 375 and 1280 pixels, keyboard', async () => {
  const page = await signIn(ab.user)
  await hideFind(page)
  for (const width of [320, 375, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto(OVERVIEW)
    await step(page, 'start', 'Gemeinsam')
    await noOverflow(page, `overview at ${width}`)
    const box = await card(page).getByRole('link').boundingBox()
    assert.ok(box.height >= 44 && box.x >= 0 && box.x + box.width <= width, JSON.stringify(box))
    await shot(page, `b-standard-${width}`)
  }
  await card(page).getByRole('link').focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await card(page).getByText('macht in „Crew X“ mit').waitFor()
  // The page keys work as before.
  await page.keyboard.press('2')
  await page.waitForURL(/\/vector\/inventory/)
  await page.context().close()
})
