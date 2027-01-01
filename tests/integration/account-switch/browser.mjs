// Two accounts one after the other in the same browser (same cookies, same
// localStorage, same tab), then the consent page of the desktop sign-in.
// Start: see README.md.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { crewHelpers } from '../../crew-management-scenarios.mjs'
import { inventoryHelpers } from '../../inventory-player-scenarios.mjs'
import { desktopAuth } from '../blueprint-sync/desktop.mjs'
import { loadLiveCatalog } from '../blueprint-sync/live-catalog.mjs'
import { account, admin, app, d, h, holdScripts, lateCrew, password, pick, press, says, signIn, stack } from '../crew-management/app.mjs'

const MONDE = 'f43c9684-1a3a-4783-9469-4a61fe0ccc98' // public catalog id of "Monde Legs Delta Camo"
const OVERVIEW = `${app}/vector`
const PAGES = ['/vector', '/vector/inventory', '/vector/inventory/crew', '/vector/blueprints', '/vector/fabricator', '/vector/crews', '/account/security']
/** Everything that names account A, its players, its crew and its material. */
const OF_A = /Anna|Alpha-|Crew Ahorn|Titanium/
const OF_B = /Bert|Beta-|Crew Birke/

const playerSelect = page => page.getByLabel('PLAYER', { exact: true })
const settled = page => page.locator('html:not([data-scope-change]):not([data-account-change])').waitFor()
const choose = async (page, handle) => {
  await pick(playerSelect(page), { label: `${handle} (unbestätigt)` })
  await settled(page)
}
const step = (page, kind, text) => page.locator(`.next-step[data-step="${kind}"]`, { hasText: text }).waitFor()
const form = page => page.locator('.inventory-add form')
async function signOut(page) {
  await page.goto(OVERVIEW)
  await page.locator('.vector-account__trigger').click()
  await page.locator('.vector-account__signout button').click()
  await page.waitForURL(/\/login/)
}
/** In the same tab. `tour`: the offer of the tour is made once per account and browser. */
async function signInHere(page, user, { tour = false } = {}) {
  await page.getByLabel('E-Mail-Adresse').fill(user.email)
  await page.getByLabel('Passwort').fill(password)
  await page.getByRole('button', { name: 'Bei VECTOR anmelden' }).click()
  await page.waitForURL(OVERVIEW)
  if (tour) await press(page, 'Überspringen')
}
/** The overview while its scripts are held back: whose players it names, which one, and that it is locked. */
async function early(page, names, chosen, foreign) {
  const release = await holdScripts(page)
  await page.goto(OVERVIEW, { waitUntil: 'commit' })
  const select = playerSelect(page)
  await select.waitFor()
  assert.equal(await select.isDisabled(), true)
  const options = (await select.locator('option').allInnerTexts()).map(text => text.split(' ')[0])
  assert.deepEqual(options.filter(name => /-/.test(name)), names)
  assert.equal(await select.evaluate(el => el.selectedOptions[0].textContent.split(' ')[0]), chosen)
  assert.doesNotMatch(await page.content(), foreign)
  release()
}
/** Neither visible nor hidden in the page: the delivered document counts as well. */
async function nothingOf(page, pattern, what) {
  for (const path of PAGES) {
    const sources = []
    // Finished ones only: the text of a cancelled answer would never arrive.
    const listen = async request => {
      if (!request.url().startsWith(app)) return
      const response = await request.response()
      if (/html|x-component|json/.test(response?.headers()['content-type'] ?? '')) sources.push(response.text().catch(() => ''))
    }
    page.on('requestfinished', listen)
    await page.goto(app + path)
    await settled(page)
    await page.locator('main h1').first().waitFor()
    await page.waitForLoadState('networkidle')
    page.off('requestfinished', listen)
    assert.ok(sources.length > 0, `${path}: nothing was read`)
    for (const text of [await page.content(), ...await Promise.all(sources)]) {
      // The public catalog names materials; only the lot of A is its own.
      assert.equal(text.match(pattern)?.[0], undefined, `${what}: ${path}`)
    }
  }
}

let a, b, guest, crews, i, red, birch
test('set-up: two accounts with two players each, three crews', async () => {
  await loadLiveCatalog(stack, admin)
  crews = crewHelpers(d, h)
  i = inventoryHelpers(d, h)
  a = await h.account('Alpha-One', 'Alpha-Two')
  b = await h.account('Beta-One', 'Beta-Two')
  guest = await h.account('Gamma-One')
  for (const [who, name] of [[a, 'Anna'], [b, 'Bert'], [guest, 'Gerd']]) {
    await d.sql('UPDATE public.profiles SET nickname = $1 WHERE id = $2', [name, who.user.id])
  }
  red = await crews.create(a.session, 'Crew Ahorn')
  birch = await crews.create(b.session, 'Crew Birke')
  await h.join(a.session, red, a.players[0])
  await h.join(b.session, birch, b.players[0])
  await i.activate(a, red)
  await i.activate(b, birch)
  await h.commit(a.desktop, a.players[0], MONDE)
})

test('A, then B, then A again in one browser', async t => {
  const page = await signIn(a.user)

  await t.test('A leaves a choice, a settled and an open recommendation, a private lot and a draft', async () => {
    await choose(page, 'Alpha-One')
    await step(page, 'find', 'Monde Legs Delta Camo')
    // The comparison used below does find A while A is signed in.
    await assert.rejects(nothingOf(page, OF_A, 'A itself'), /A itself: \/vector/)
    await page.goto(`${app}/vector/inventory?player=${a.players[0]}`)
    await settled(page)
    await press(page, 'Lot hinzufügen')
    await form(page).getByLabel('Material', { exact: true }).fill('Titanium')
    await form(page).getByLabel('Menge', { exact: true }).fill('7')
    await form(page).getByLabel('Qualität', { exact: true }).fill('650')
    await form(page).getByRole('button', { name: 'Speichern', exact: true }).click()
    await says(page, 'Lot wurde zum Inventar hinzugefügt.')
    const { lots } = await i.own(a.session, a.players[0])
    assert.equal(lots.length, 1)
    // A second one is never saved.
    if (!await form(page).isVisible()) await press(page, 'Lot hinzufügen')
    await form(page).getByLabel('Material', { exact: true }).fill('Titanium')
    await form(page).getByLabel('Menge', { exact: true }).fill('13')
    await page.locator('.vector-sidebar__nav').getByRole('link', { name: 'Übersicht', exact: true }).click()
    await step(page, 'draft', 'Titanium')
  })

  await t.test('signed out: back and the saved addresses show nothing', async () => {
    await page.locator('.vector-account__trigger').click()
    await page.locator('.vector-account__signout button').click()
    await page.waitForURL(/\/login/)
    await page.goBack().catch(() => {})
    await page.waitForTimeout(800)
    assert.doesNotMatch(await page.locator('body').innerText(), OF_A)
    await page.goto(OVERVIEW)
    await page.waitForURL(/\/login/)
  })

  await t.test('B in the same tab: no data, draft, player or recommendation of A', async () => {
    await page.goto(`${app}/login`)
    await signInHere(page, b.user, { tour: true })
    await step(page, 'blocked', 'Wähle oben deinen Player.')
    assert.equal(await playerSelect(page).inputValue(), '')
    assert.deepEqual((await playerSelect(page).locator('option').allInnerTexts()).filter(text => /-/.test(text)).map(text => text.split(' ')[0]), ['Beta-One', 'Beta-Two'])
    // The catalog itself names the material: only the pages with own data are compared for it.
    await nothingOf(page, /Anna|Alpha-|Crew Ahorn/, 'B after A')
    await page.goto(`${app}/vector/inventory`)
    await settled(page)
    assert.doesNotMatch(await page.locator('main').innerText(), /Titanium/)
    // An address kept from A opens nothing of it.
    await page.goto(`${app}/vector/inventory?player=${a.players[0]}`)
    await settled(page)
    assert.doesNotMatch(await page.locator('body').innerText(), OF_A)
    await page.goto(`${app}/vector/crews/${red}`)
    await page.waitForTimeout(500)
    assert.doesNotMatch(await page.locator('body').innerText(), OF_A)
  })

  await t.test('B with late scripts: locked, only own players, none chosen; the first choice is kept', async () => {
    await early(page, ['Beta-One', 'Beta-Two'], 'Bitte', /Anna|Alpha-|Crew Ahorn/)
    await playerSelect(page).selectOption(b.players[1])
    await settled(page)
    await page.reload()
    await settled(page)
    assert.equal(await playerSelect(page).inputValue(), b.players[1])
  })

  await t.test('B gets its own find, and its invitation counts as a running task', async () => {
    await page.goto(OVERVIEW)
    await choose(page, 'Beta-One')
    await step(page, 'start', 'Gemeinsam')
    await h.commit(b.desktop, b.players[0], MONDE)
    await page.reload()
    await step(page, 'find', 'Monde Legs Delta Camo')
    await page.locator('.next-step').getByRole('button', { name: 'Ausblenden' }).click()
    await step(page, 'start', 'Gemeinsam')
    const gamma = await crews.create(guest.session, 'Crew Gamma')
    await crews.invite(guest, gamma, b)
    await page.reload()
    await step(page, 'task', 'Du hast eine offene Einladung')
  })

  await t.test('B signs out; A returns with its own things only', async () => {
    await choose(page, 'Beta-Two')
    await signOut(page)
    await signInHere(page, a.user)
    await settled(page)
    assert.equal(await playerSelect(page).evaluate(el => el.selectedOptions[0].textContent.split(' ')[0]), 'Alpha-One')
    await early(page, ['Alpha-One', 'Alpha-Two'], 'Alpha-One', OF_B)
    await playerSelect(page).selectOption(a.players[1])
    await settled(page)
    await page.reload()
    await settled(page)
    assert.equal(await playerSelect(page).inputValue(), a.players[1])
    await choose(page, 'Alpha-One')
    // What B hid stays open for A, although it is the same blueprint. A draft does not outlive the sign-out.
    await step(page, 'find', 'Monde Legs Delta Camo')
    await nothingOf(page, OF_B, 'A after B')
    await page.goto(`${app}/vector/inventory?player=${a.players[0]}`)
    await settled(page)
    await says(page, 'Titanium')
    assert.equal((await i.own(a.session, a.players[0])).lots.length, 1, 'the draft was never saved')
    assert.equal((await i.own(b.session, b.players[0])).lots.length, 0)
  })

  await t.test('A leaves the crew: its private lot and blueprints stay, the crew is gone', async () => {
    const other = await h.account('Delta-One')
    await crews.join(a, red, other, other.players[0])
    await crews.call(a.session, 'transfer_crew_ownership_v1', { p_group_id: red, p_nickname: await crews.nickname(other.session) })
    await crews.call(a.session, 'leave_crew_v1', { p_group_id: red })
    await page.goto(OVERVIEW)
    await settled(page)
    await nothingOf(page, /Crew Ahorn|Delta-One/, 'after leaving')
    assert.equal((await i.own(a.session, a.players[0])).lots.length, 1)
  })

  await t.test('two crews each, scripts arrive late: only own crews, and a choice counts for its account only', async () => {
    const active = async who => (await d.sql('SELECT active_group_id AS id FROM public.user_settings WHERE user_id = $1', [who.user.id]))[0].id
    const ahorn = [await crews.create(a.session, 'Ahorn Eins'), await crews.create(a.session, 'Ahorn Zwei')]
    const second = await crews.create(b.session, 'Birke Zwei')
    await i.activate(a, ahorn[0])
    await i.activate(b, birch)
    for (const [who, names, chosen, from, to, foreign] of [
      [a, ['Ahorn Eins', 'Ahorn Zwei'], 'Ahorn Zwei', ahorn[0], ahorn[1], /Birke|Beta-/],
      [b, ['Crew Birke', 'Birke Zwei'], 'Birke Zwei', birch, second, /Ahorn|Alpha-/],
    ]) {
      if (who === b) { await signOut(page); await signInHere(page, b.user) }
      const late = await lateCrew(page, OVERVIEW, { shown: names[0], crews: names, wanted: chosen })
      assert.doesNotMatch(await page.content(), foreign)
      assert.equal(await active(who), from)
      await late.open()
      await late.select.selectOption({ label: chosen })
      await says(page, 'Crew wurde gewechselt.')
      await settled(page)
      await page.reload()
      await page.locator(`[data-active-crew="${to}"]`).waitFor()
      await settled(page)
      assert.equal(await late.select.evaluate(element => element.selectedOptions[0].textContent), chosen)
      assert.doesNotMatch(await page.content(), foreign)
      assert.deepEqual([late.writes(), await active(who)], [1, to])
    }
    assert.equal(await active(a), ahorn[1], 'the choice of B changes nothing for A')
  })
  await page.context().close()
})

test('consent for Vector Desktop', async t => {
  const auth = desktopAuth(stack, admin)
  const client = await auth.register('Vector Desktop', [8950, 8951, 8952, 8953].map(port => `http://127.0.0.1:${port}/oauth/callback`))
  const user = await account('consent')
  const page = await signIn(user)
  await signOut(page)
  /** The desktop waits on its port; here the answer is caught before it leaves the browser. */
  const answers = []
  await page.context().route(/^http:\/\/127\.0\.0\.1:895\d\//, route => { answers.push(new URL(route.request().url())); return route.fulfill({ body: 'ok' }) })
  const ask = async () => { const pair = auth.pkce(); return { ...pair, ...await auth.authorize(client, { challenge: pair.challenge }) } }
  let request

  await t.test('signed out: sign-in first, then exactly this request', async () => {
    request = await ask()
    assert.equal(request.location, `${app}/oauth/consent?authorization_id=${request.id}`)
    await page.goto(request.location)
    await page.waitForURL(url => url.pathname === '/login')
    assert.equal(new URL(page.url()).searchParams.get('next'), `/oauth/consent?authorization_id=${request.id}`)
    await page.getByLabel('E-Mail-Adresse').fill(user.email)
    await page.getByLabel('Passwort').fill('wrong')
    await page.getByRole('button', { name: 'Bei VECTOR anmelden' }).click()
    await says(page, 'E-Mail-Adresse oder Passwort stimmen nicht.')
    await page.getByLabel('Passwort').fill(password)
    await page.getByRole('button', { name: 'Bei VECTOR anmelden' }).click()
    await page.waitForURL(request.location)
    await page.getByRole('heading', { name: 'Vector Desktop anmelden?' }).waitFor()
    assert.equal(answers.length, 0, 'nothing is approved by opening the page')
  })

  await t.test('refused: the desktop gets no code', async () => {
    await press(page, 'Ablehnen')
    await page.waitForURL(/127\.0\.0\.1:8950/)
    assert.deepEqual([answers.at(-1).searchParams.get('error'), answers.at(-1).searchParams.get('code')], ['access_denied', null])
  })

  await t.test('accepted: the code works once, the request is used up', async () => {
    request = await ask()
    await page.goto(request.location)
    await press(page, 'Zugriff erlauben')
    await page.waitForURL(/127\.0\.0\.1:8950/)
    const code = answers.at(-1).searchParams.get('code')
    assert.equal(answers.at(-1).searchParams.get('state'), 'state-1')
    assert.equal((await auth.exchange(client, code, request.verifier)).status, 200)
    assert.notEqual((await auth.exchange(client, code, request.verifier)).status, 200)
    await page.goto(request.location)
    await page.getByRole('heading', { name: 'Anmeldung nicht möglich' }).waitFor()
  })

  await t.test('a request opened by one account is not taken over by the next', async () => {
    request = await ask()
    await page.goto(request.location)
    await says(page, 'Du hast dem Zugriff bereits zugestimmt.')
    await signOut(page)
    await page.goto(`${app}/login`)
    await signInHere(page, b.user, { tour: true })
    const before = answers.length
    await page.goto(request.location)
    await page.getByRole('heading', { name: 'Anmeldung nicht möglich' }).waitFor()
    assert.equal(answers.length, before)
  })

  await t.test('without or with a broken id: a clear end, no redirect', async () => {
    for (const query of ['', '?authorization_id=', '?authorization_id=../x', '?authorization_id=aaaaaaaaaaaaaaaaaaaaaaaa']) {
      const response = await page.goto(`${app}/oauth/consent${query}`)
      assert.equal(response.status(), 200)
      assert.equal(response.headers()['cache-control'], 'no-store')
      await page.getByRole('heading', { name: 'Anmeldung nicht möglich' }).waitFor()
    }
  })
  await page.context().close()
})
