// Tour, help, crews, inventory and the blueprint switch together in the real
// web app. Imported by browser.mjs, so that all tests share one build.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadLiveCatalog } from '../blueprint-sync/live-catalog.mjs'
import { openRelease, uuid7 } from '../../blueprint-sync-fixture.mjs'
import {
  account, admin, app, createCrew, d, entry, h, invite, mobile, newcomer, noOverflow, press, says, shot, signIn, stack,
} from './app.mjs'

const card = page => page.getByRole('dialog', { name: /./ }).and(page.locator('.tour__card'))
const offer = page => page.locator('.tour-offer')
const helpButton = page => page.locator('#vector-help-button')
const crewName = page => page.locator('[data-active-crew]')
const isFocused = locator => locator.evaluate(el => el === document.activeElement)

/** One value for the content of every table outside the sign-in service. */
async function everything() {
  const tables = await stack.sql(`SELECT schemaname AS s, tablename AS t FROM pg_tables
    WHERE schemaname IN ('public', 'private') ORDER BY 1, 2`)
  assert.ok(tables.length > 10)
  return stack.sql(`SELECT ${tables.map(({ s, t }, i) =>
    `(SELECT md5(coalesce(string_agg(x::text, ',' ORDER BY x::text), '')) FROM ${s}.${t} x) AS t${i}`).join(', ')}`)
}

test('the real LIVE catalog replaces the synthetic one', async () => {
  const total = await loadLiveCatalog(stack, admin)
  assert.ok(total > 1000)
  const page = await signIn(await account('kai'))
  await page.goto(`${app}/vector/fabricator`)
  await page.locator('.fabricator-filters').waitFor()
  await page.goto(`${app}/vector/blueprints`)
  await page.locator('.blueprint-filter-controls').waitFor()
})

test('the tour in a new account: start, skip, open again, keyboard, and nothing is written', async t => {
  const page = await signIn(await account('tina'), undefined, { keepOffer: true })
  const sent = []
  page.on('request', request => { if (request.method() !== 'GET') sent.push(`${request.method()} ${request.url()}`) })
  const before = await everything()

  await t.test('start from the offer and go through all stations', async () => {
    await offer(page).waitFor()
    await shot(page, '10-desktop-tour-angebot', false)
    await offer(page).getByRole('button', { name: 'Tour starten' }).click()
    const texts = []
    for (let i = 1; i <= 7; i++) {
      await says(page, `Schritt ${i} von 7`)
      await page.locator('.tour__frame').waitFor()
      assert.equal(await page.getByText('nicht verfügbar. Du kannst').count(), 0)
      texts.push(await card(page).innerText())
      if (i === 2) await shot(page, '11-desktop-tour-crew', false)
      await card(page).getByRole('button', { name: i === 7 ? 'Fertig' : 'Weiter' }).click()
    }
    assert.match(texts[1], /noch in keiner Crew\. Öffne „Meine Crews“\. Dort kannst du eine Einladung annehmen oder selbst eine Crew erstellen\./)
    await card(page).waitFor({ state: 'hidden' })
    assert.ok(await isFocused(helpButton(page)), 'the focus returns to the help')
  })

  await t.test('not offered again, but always in the help, also by keyboard only', async () => {
    await page.goto(`${app}/vector`)
    await helpButton(page).waitFor()
    await page.waitForTimeout(500)
    assert.equal(await offer(page).count(), 0)
    await helpButton(page).focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    assert.ok(await isFocused(page.locator('.help-dialog').getByRole('button', { name: 'Tour starten' })))
    await page.keyboard.press('Enter')
    for (let i = 1; i <= 7; i++) {
      await says(page, `Schritt ${i} von 7`)
      const next = card(page).getByRole('button', { name: i === 7 ? 'Fertig' : 'Weiter' })
      await page.waitForFunction(() => document.activeElement?.closest('.tour__card'))
      assert.ok(await isFocused(next))
      assert.notEqual(await next.evaluate(el => getComputedStyle(el).outlineStyle), 'none', 'visible focus')
      await page.keyboard.press('Enter')
    }
    await card(page).waitFor({ state: 'hidden' })
    await page.keyboard.press('Enter')
    await page.locator('.help-dialog').getByRole('button', { name: 'Tour starten' }).click()
    await says(page, 'Schritt 1 von 7')
    await page.keyboard.press('Escape')
    await card(page).waitFor({ state: 'hidden' })
  })

  await t.test('a second new account skips it on a phone', async () => {
    const other = await signIn(await account('theo'), mobile, { keepOffer: true })
    await offer(other).waitFor()
    await noOverflow(other, 'offer on a phone')
    await press(other, 'Überspringen')
    await other.reload()
    await helpButton(other).waitFor()
    await other.waitForTimeout(500)
    assert.equal(await offer(other).count(), 0)
    await other.context().close()
  })

  assert.deepEqual(sent, [], 'the browser only read')
  assert.deepEqual(await everything(), before, 'no table changed')
})

test('from an empty page to the invitation; the help explains the way', async () => {
  const owner = await h.account('Way-O')
  const { data } = await d.rpc(owner.session, 'create_crew_v1',
    { p_contract_version: 1, p_operation_id: uuid7(), p_name: 'Wegweiser' })
  const page = await signIn(await account('wanda'), mobile)
  assert.match(await page.locator('.vector-topbar__player').innerText(), /Player anlegen/)
  await page.goto(`${app}/vector/inventory/crew`)
  await says(page, 'VECTOR-Spitzname:')
  await shot(page, '12-mobil-ohne-crew')
  await page.getByRole('link', { name: 'Meine Crews öffnen' }).first().click()
  await page.waitForURL(`${app}/vector/crews`)
  await newcomer(page, 'wanda_w')
  assert.equal((await d.rpc(owner.session, 'invite_crew_member_v1',
    { p_contract_version: 1, p_operation_id: uuid7(), p_group_id: data.group_id, p_nickname: 'wanda_w' })).error, undefined)
  await page.reload()
  await says(page, 'Zum Beitreten brauchst du einen Player.')
  await page.getByLabel('RSI-Handle').fill('W-One')
  await press(page, 'Player anlegen')
  await page.getByLabel('W-One (unbestätigt)').check()
  await press(page, 'Einladung von Wegweiser annehmen')
  await says(page, 'Du bist jetzt Mitglied der Crew „Wegweiser“.')
  await page.goto(`${app}/vector`)
  assert.match(await page.locator('.vector-topbar__player').innerText(), /W-One/)
  assert.equal((await crewName(page).getAttribute('data-active-crew')), data.group_id)
  await shot(page, '13-mobil-mit-crew')

  // The help names the page and its links close it.
  await page.goto(`${app}/vector/crews`)
  await helpButton(page).click()
  await says(page, 'Diese Seite: Meine Crews')
  await page.locator('.help-dialog summary', { hasText: 'RSI-Profil bestätigen' }).click()
  await page.locator('.help-dialog').getByRole('link').first().click()
  await page.waitForURL(/hilfe\/rsi-verifizierung/)
  await page.locator('.help-dialog[open]').waitFor({ state: 'detached' })
})

test('losing the active crew: the data is gone at once and the change is shown', async () => {
  const [o, m] = [await signIn(await account('otto')), await signIn(await account('moni'))]
  await newcomer(o, 'otto_o')
  await newcomer(m, 'moni_m')
  await o.goto(`${app}/account/security`)
  await o.getByLabel('RSI-Handle').fill('O-One')
  await press(o, 'Player anlegen')
  await m.goto(`${app}/account/security`)
  await m.getByLabel('RSI-Handle').fill('M-Last')
  await press(m, 'Player anlegen')
  const crews = {}
  for (const name of ['Alt', 'Neu']) {
    crews[name] = await createCrew(o, name)
    await press(o, 'Mit O-One beitreten')
    await says(o, 'Der Player macht jetzt in der Crew mit.')
    await invite(o, crews[name], 'moni_m')
    await says(o, 'Die Einladung ist offen.')
    await m.goto(`${app}/vector/crews`)
    await m.getByLabel('M-Last (unbestätigt)').check()
    await press(m, `Einladung von ${name} annehmen`)
    await says(m, `Du bist jetzt Mitglied der Crew „${name}“.`)
  }
  await m.getByLabel('AKTIVE CREW', { exact: true }).selectOption({ label: 'Neu' })
  await says(m, 'Crew wurde gewechselt.')
  await m.locator('html:not([data-scope-change])').waitFor()
  const session = await d.login({ email: 'moni@example.invalid' })
  const view = async name => d.rpc(session, 'get_crew_blueprint_view_v1',
    h.view(crews[name].split('/').pop(), (await h.state(session)).players[0].game_account_id))
  assert.equal((await view('Neu')).error, undefined)

  const remove = async name => {
    await o.goto(crews[name])
    await o.getByLabel('moni_m entfernen').first().click()
    await press(o, 'moni_m aus der Crew entfernen')
    await says(o, 'nicht mehr in der Crew')
    assert.equal((await view(name)).error.code, 'CREW_ACCESS_DENIED')
  }
  await remove('Neu')
  // The tab is still open; the next page belongs to the other crew.
  await m.getByRole('link', { name: 'Blueprints' }).first().click()
  await m.waitForURL(/vector\/blueprints/)
  await says(m, 'Aktive Crew ist jetzt „Alt“.')
  assert.equal(await crewName(m).getAttribute('data-active-crew'), crews.Alt.split('/').pop())
  await shot(m, '14-desktop-crew-gewechselt', false)

  // The last own player leaves: still a member, but no shared data.
  await m.goto(crews.Alt)
  await press(m, 'M-Last austragen')
  await says(m, 'Der Player ist ausgetragen.')
  await m.goto(`${app}/vector/blueprints`)
  assert.equal(await m.getByText('otto_o').count(), 0)
  assert.notEqual((await view('Alt')).error, undefined)

  await remove('Alt')
  await m.getByRole('link', { name: 'Fabricator' }).first().click()
  await m.waitForURL(/vector\/fabricator/)
  await says(m, 'Du hast keine aktive Crew mehr.')
  await says(m, 'Noch keine Crew')
})

test('inventory: the full date and no sideways scrolling at 320 and 375 pixels', async () => {
  const user = await account('ina')
  const session = await d.login(user)
  assert.equal((await d.rpc(session, 'set_my_nickname_v1',
    { p_contract_version: 1, p_operation_id: uuid7(), p_nickname: 'ina_i' })).error, undefined)
  const player = await h.addPlayer(session, 'I-One')
  const crew = await d.rpc(session, 'create_crew_v1', { p_contract_version: 1, p_operation_id: uuid7(), p_name: 'Lager' })
  assert.equal(crew.error, undefined)
  await h.join(session, crew.data.group_id, player)
  await stack.sql(`INSERT INTO public.inventory (user_id, game_account_id, is_private, player_name, material, amount, amount_micro_scu, input_unit, quality, location_id, created_at, updated_at)
    SELECT $1, $2, false, 'I-One', 'Agricium', 12.5, 12500000, 'SCU', 740, id, '2025-11-28T18:47:00Z', '2025-11-28T18:47:00Z' FROM public.inventory_locations`, [user.id, player])

  const page = await signIn(user, mobile)
  for (const width of [320, 375]) {
    await page.setViewportSize({ width, height: 812 })
    for (const path of ['/vector', '/vector/inventory', '/vector/inventory/crew', '/vector/blueprints', '/vector/fabricator',
      '/vector/crews', '/account/security', '/hilfe/rsi-verifizierung']) {
      await page.goto(app + path)
      await noOverflow(page, `${path} at ${width}`)
    }
    for (const path of ['/vector/inventory', '/vector/inventory/crew']) {
      await page.goto(app + path)
      await noOverflow(page, path)
      const value = page.locator('.inventory-kpi-strip div', { hasText: 'Zuletzt geändert' }).locator('dd')
      assert.match(await value.innerText(), /28\.11\.2025/)
      const { lines, inside } = await value.evaluate(el => {
        const range = document.createRange()
        range.selectNodeContents(el)
        const box = range.getBoundingClientRect()
        const own = el.getBoundingClientRect()
        return {
          lines: new Set([...range.getClientRects()].map(r => Math.round(r.top))).size,
          inside: box.left >= own.left - 1 && box.right <= Math.min(own.right, document.documentElement.clientWidth) + 1,
        }
      })
      assert.deepEqual([lines, inside], [1, true], `${path} at ${width}: the date is in one line and not cut off`)
      await shot(page, `15-mobil-${width}-${path.endsWith('crew') ? 'crew-inventar' : 'mein-inventar'}`)
    }
  }

  // A real entry through the form, then the total.
  await page.goto(`${app}/vector/inventory`)
  await press(page, 'Lot hinzufügen')
  await page.getByLabel('Material', { exact: true }).fill('Agricium')
  await page.getByLabel('Menge', { exact: true }).fill('2')
  await page.getByLabel('Qualität', { exact: true }).first().fill('800')
  await page.locator('.inventory-add form').getByRole('button', { name: 'Speichern' }).click()
  await says(page, 'Lot wurde zum Inventar hinzugefügt.')
  assert.equal((await stack.sql('SELECT count(*)::int AS n FROM public.inventory WHERE user_id = $1', [user.id]))[0].n, 3)
})

test('the switch for the automatic takeover', async () => {
  const user = await account('silas')
  const page = await signIn(user)
  const session = await d.login(user)
  const enabled = async () => (await h.state(session)).sync_areas.BLUEPRINTS
  await page.goto(`${app}/account/security`)
  await press(page, 'Automatische Übernahme ausschalten')
  await says(page, 'Die automatische Übernahme ist ausgeschaltet.')
  assert.equal(await enabled(), false)
  await shot(page, '16-desktop-uebernahme-schalter')
  await press(page, 'Automatische Übernahme einschalten')
  await says(page, 'Sie gilt für Funde ab jetzt.')
  assert.equal(await enabled(), true)
  assert.equal(await page.getByText('noch nicht freigegeben').count(), 0)
  await stack.sql('SELECT private.blueprint_window_close()')
  await page.goto(`${app}/account/security`)
  await says(page, 'noch nicht freigegeben oder gerade beendet')
  await shot(page, '22-uebernahme-nicht-freigegeben')
  await openRelease(stack.sql)
})

test('"Nicht zugeordnet": preview and confirmation, the same after a reload and at a switch between two players', async () => {
  const user = await account('nora')
  const session = await d.login(user)
  const [x, y] = await d.sql(`SELECT c.blueprint_id AS id FROM public.scmdb_blueprint_catalog c
    JOIN public.scmdb_blueprint_datasets s ON s.id = c.dataset_id AND s.status = 'ACTIVE' ORDER BY 1 LIMIT 2`)
  for (const { id } of [x, y]) await h.ok(session, 'set_blueprint_state_v1', await h.set(session, 'UNASSIGNED', id, 'OWNED'))
  const one = await h.addPlayer(session, 'N-One')

  // A single player: the entries still have their own choice, and nothing moved by itself.
  const page = await signIn(user, mobile)
  const own = async () => (await page.locator('.blueprint-counts div', { hasText: 'Eigene' }).locator('dd').innerText()).trim()
  await page.goto(`${app}/vector/blueprints`)
  assert.equal(await own(), '0')
  await page.getByRole('link', { name: 'Nicht zugeordnet (2)' }).click()
  await page.getByRole('heading', { name: 'Nicht zugeordnet' }).waitFor()
  await shot(page, '23-mobil-nicht-zugeordnet')
  await noOverflow(page, 'entries without a player on a phone')
  await page.locator('.blueprint-assign__list input').first().check()
  await page.locator('#blueprint-assign-player').selectOption({ label: 'N-One' })
  await press(page, 'Vorschau anzeigen')
  await page.getByRole('heading', { name: 'Vorschau: Zuordnung zu N-One' }).waitFor()
  assert.equal((await h.state(session)).entries.filter(e => e.game_account_id === null).length, 2, 'the preview changes nothing')
  await shot(page, '24-mobil-zuordnung-vorschau')
  await press(page, 'Zuordnung bestätigen')
  await says(page, '1 Blueprint wurde zugeordnet.')

  const two = await h.addPlayer(session, 'N-Two')
  for (let round = 0; round < 2; round++) {
    await page.goto(`${app}/vector/blueprints?player=${one}`)
    await page.reload()
    assert.equal(await own(), '1')
    await page.getByLabel('PLAYER', { exact: true }).selectOption({ label: 'N-Two (unbestätigt)' })
    await page.waitForURL(new RegExp(two))
    await page.locator('html:not([data-scope-change])').waitFor()
    await page.waitForFunction(() => document.querySelector('.blueprint-counts dd')?.textContent.trim() === '0')
    await page.getByRole('link', { name: 'Nicht zugeordnet (1)' }).waitFor()
  }
  const entries = (await h.state(session)).entries
  assert.deepEqual(entries.map(e => e.game_account_id).sort(), [one, null].sort())
})

test('sign-out: this browser, all devices, and an answer that never came', async () => {
  const user = await account('sina')
  const [here, there] = [await signIn(user), await signIn(user, mobile)]
  const session = await d.login(user)
  const signOut = async page => {
    await page.goto(`${app}/vector`)
    await page.locator('.vector-account__trigger').click()
    await page.locator('.vector-account__signout button').click()
  }
  const signedOut = async page => { await page.goto(`${app}/vector`); await page.waitForURL(/\/login/) }

  // The service does not answer: the page says so and the session is still there.
  stack.control.refuse = '/logout'
  try {
    await signOut(here)
    await here.getByRole('heading', { name: 'Abmeldung nicht bestätigt' }).waitFor()
    await shot(here, '25-abmeldung-nicht-bestaetigt')
  } finally { stack.control.refuse = null }
  await here.goto(`${app}/vector`)
  await here.locator('.vector-account__trigger').waitFor()

  await signOut(here)
  await here.waitForURL(/\/login/)
  await signedOut(here)
  await there.reload()
  await there.locator('.vector-account__trigger').waitFor()
  await h.state(session)

  await there.goto(`${app}/account/security`)
  await shot(there, '26-mobil-account-sicherheit')
  await press(there, 'Auf allen Geräten abmelden')
  await there.waitForURL(/\/login/)
  await signedOut(there)
  await h.fails(session, 'get_blueprint_state_v1', { p_contract_version: 1 }, 'AUTH_REQUIRED', 'RELOGIN')
})
