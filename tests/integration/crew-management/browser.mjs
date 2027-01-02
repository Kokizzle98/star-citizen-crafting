// The crew management in the real web app: two people in two separate browser
// sessions, from an empty account to leaving the crew, against the local stack.
// combined.mjs adds the tour, the inventory and the changes of the active crew.
// They come last because they replace the synthetic catalog by the real one.
// Start: see README.md.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guids } from '../../blueprint-sync-fixture.mjs'
import { account, app, createCrew, d, entry, h, invite, mobile, newcomer, noOverflow, pick, press, says, shot, signIn, stack } from './app.mjs'

const count = async (page, label) => (await page.locator('.blueprint-counts div', { hasText: label }).locator('dd').innerText()).trim()
/** No holdings are proven complete, so the page never says "missing" and names the number as unknown. */
const unknown = async page => {
  assert.equal(await count(page, 'Nicht vorhanden'), '—')
  return /Unbekannt: (\d+)\./.exec(await page.locator('.blueprint-notice', { hasText: 'Unbekannt:' }).innerText())[1]
}

test('two people, two sessions: P1 to P7', async t => {
  const [userA, userB] = [await account('anna'), await account('ben')]
  const a = await signIn(userA)
  const b = await signIn(userB, mobile)
  let red, blue

  await t.test('P1: new accounts without a crew find the entry, A creates Rot and activates only A1', async () => {
    assert.equal(await entry(a).getAttribute('aria-label'), 'Meine Crews')
    await shot(b, '01-mobil-uebersicht-ohne-crew')
    const box = await entry(b).boundingBox()
    assert.ok(box.x >= 0 && box.x + box.width <= mobile.width && box.y + box.height <= mobile.height, 'entry in view on a phone without scrolling')
    await newcomer(a, 'anna_a')
    await newcomer(b, 'ben_b')
    red = await createCrew(a, 'Rot')
    await says(a, 'Gemeinsame Blueprints siehst du, sobald einer deiner Player mitmacht.')
    await a.getByLabel('RSI-Handle').fill('A-One')
    await press(a, 'Player anlegen')
    await says(a, 'Der Player wurde angelegt.')
    await press(a, 'Mit A-One beitreten')
    await says(a, 'Der Player macht jetzt in der Crew mit.')
    await a.goto(`${app}/account/security`)
    await a.getByLabel('RSI-Handle').fill('A-Two')
    await press(a, 'Player anlegen')
    await says(a, 'Der Player wurde angelegt.')
    await a.goto(red)
    await a.getByRole('button', { name: 'Mit A-Two beitreten' }).waitFor()
    await shot(a, '02-desktop-crew-owner')
  })

  await t.test('P2: B sees the invitation, creates a player on the way and joins unconfirmed', async () => {
    await invite(a, red, 'Niemand_x')
    await says(a, 'gibt es kein VECTOR-Konto')
    await invite(a, red, 'anna_a')
    await says(a, 'Du kannst dich nicht selbst einladen.')
    await invite(a, red, 'ben_b')
    await says(a, 'Die Einladung ist offen.')
    await invite(a, red, 'ben_b')
    await says(a, 'bereits eine offene Einladung')

    // Opening the entry by a click reads the number again, without a reload.
    await b.goto(`${app}/vector`)
    assert.equal(await entry(b).getAttribute('aria-label'), 'Meine Crews, 1 offene Einladung')
    await shot(b, '03-mobil-einladung-im-kopfbereich')
    await entry(b).click()
    await b.getByRole('heading', { name: 'Rot' }).waitFor()
    await says(b, 'anna_a')
    assert.equal(await b.getByText('A-One').count(), 0, 'no data of the crew')
    await b.goto(red)
    await says(b, 'Diese Crew ist für dich nicht verfügbar.')
    await b.goto(`${app}/vector/crews`)

    await b.getByLabel('RSI-Handle').fill('B-One')
    await press(b, 'Player anlegen')
    await says(b, 'Der Player wurde angelegt.')
    await shot(b, '04-mobil-einladung')
    await noOverflow(b, 'invitation on a phone')
    await press(b, 'Einladung von Rot annehmen')
    await says(b, 'Wähle mindestens einen Player')
    await b.getByLabel('B-One (unbestätigt)').check()
    // Two clicks in a row join once.
    await b.getByRole('button', { name: 'Einladung von Rot annehmen' }).dblclick()
    await says(b, 'Du bist jetzt Mitglied der Crew „Rot“.')
    assert.equal(await entry(b).getAttribute('aria-label'), 'Meine Crews', 'the number is gone')
    await b.getByRole('status').getByRole('button', { name: 'Crew Rot öffnen' }).click()
    await b.waitForURL(red)
    await says(b, 'Deine Rolle: Mitglied · aktive Crew')
    const members = await b.locator('section[aria-labelledby="mitglieder"]:visible').innerText()
    assert.match(members, /anna_a · Owner[\s\S]*A-One \(unbestätigt\)[\s\S]*ben_b \(du\) · Mitglied[\s\S]*B-One \(unbestätigt\)/)
    assert.doesNotMatch(members, /A-Two|Entfernen|Admin machen/)
    await shot(b, '05-mobil-crew-mitglied')
    await noOverflow(b, 'crew on a phone')
  })

  await t.test('P3 to P5: X appears in Rot with its holder, never in Blau, and a switch mixes nothing', async () => {
    const sessionA = await d.login(userA)
    const [a1] = (await h.state(sessionA)).players.map(p => p.game_account_id)
    await press(b, 'Blueprints dieser Crew ansehen')
    await b.waitForURL(/vector\/blueprints/)
    assert.deepEqual([await count(b, 'Verfügbar'), await unknown(b)], ['0', '3'])
    await h.commit(await d.desktop(sessionA), a1, guids.X)
    await b.reload()
    assert.deepEqual([await count(b, 'Eigene'), await count(b, 'Verfügbar'), await unknown(b)], ['0', '1', '2'])
    await says(b, 'anna_a (A-One, unbestätigt)')

    await createCrew(b, 'Blau')
    await press(b, 'Mit B-One beitreten')
    await says(b, 'Der Player macht jetzt in der Crew mit.')
    await press(b, 'Blueprints dieser Crew ansehen')
    await b.waitForURL(/vector\/blueprints/)
    assert.deepEqual([await count(b, 'Verfügbar'), await unknown(b)], ['0', '3'])
    assert.equal(await b.getByText('anna_a').count(), 0)

    // Slow network: the data of Rot is hidden at once, not when Blau arrives.
    await pick(b.getByLabel('AKTIVE CREW', { exact: true }), { label: 'Rot' })
    await b.getByText('anna_a (A-One, unbestätigt)').first().waitFor()
    // The route stays: taking it away while two requests are held makes Playwright continue one of them twice.
    let slow = true
    await b.route(/vector\/blueprints/, async route => { if (slow) await new Promise(r => setTimeout(r, 1500)); await route.continue() })
    await pick(b.getByLabel('AKTIVE CREW', { exact: true }), { label: 'Blau' })
    await b.getByText('anna_a (A-One, unbestätigt)').first().waitFor({ state: 'hidden', timeout: 1000 })
    slow = false
    await b.locator('html:not([data-scope-change])').waitFor()
    assert.deepEqual([await count(b, 'Verfügbar'), await unknown(b)], ['0', '3'])
    assert.equal(await b.getByText('anna_a').count(), 0)
  })

  await t.test('own changes right after joining are not refused because of an old state', async () => {
    await b.locator('tr', { hasText: `Synthetic ${guids.Z.slice(-1)}` }).locator('.blueprint-toggle').click()
    await says(b, 'als im Besitz markiert.')
    blue = `${app}/vector/crews/${(await d.sql(`SELECT id FROM public.groups WHERE name = 'Blau'`))[0].id}`
    await entry(b).click()
    await b.getByRole('link', { name: 'Blau' }).click()
    await b.waitForURL(blue)
    await press(b, 'B-One austragen')
    await says(b, 'Der Player ist ausgetragen.')
    await press(b, 'Mit B-One beitreten')
    await says(b, 'Der Player macht jetzt in der Crew mit.')
  })

  await t.test('P6: A-Two has neither the blueprint nor the crew, also after a new sign-in', async () => {
    const again = await signIn(userA)
    const [, a2] = (await h.state(await d.login(userA))).players.map(p => p.game_account_id)
    await again.goto(`${app}/vector/blueprints?player=${a2}`)
    assert.equal(await count(again, 'Eigene'), '0')
    assert.equal(await count(again, 'Verfügbar'), '—')
    await again.getByRole('button', { name: 'Mit A-Two beitreten' }).waitFor()
    await again.getByRole('link', { name: /A-One/ }).click()
    await again.getByRole('button', { name: 'A-One austragen' }).waitFor()
    assert.equal(await count(again, 'Eigene'), '1')
    await again.context().close()
  })

  await t.test('P7: B leaves Rot; old tab, saved link and a new sign-in show nothing of it, Blau stays', async () => {
    const oldTab = await b.context().newPage()
    await oldTab.goto(red)
    await says(oldTab, 'anna_a')
    await b.goto(red)
    const leave = b.locator('section[aria-labelledby="verlassen"]:visible')
    await leave.locator('summary').click()
    await shot(b, '06-mobil-crew-verlassen')
    await press(b, '„Rot“ endgültig verlassen')
    await says(b, 'Du hast die Crew mit allen deinen Playern verlassen.')
    // The old tab still offers its buttons; the server refuses them.
    await oldTab.getByRole('button', { name: 'B-One austragen' }).click()
    await says(oldTab, 'Diese Crew ist für dich nicht verfügbar.')
    assert.equal(await oldTab.getByText('anna_a').count(), 0)
    const again = await signIn(userB)
    await again.goto(red)
    await says(again, 'Diese Crew ist für dich nicht verfügbar.')
    assert.equal(await again.getByText('anna_a').count(), 0)
    await again.goto(`${app}/vector/blueprints`)
    assert.equal(await unknown(again), '2', 'Blau is still usable')
    await a.goto(`${app}/vector/crews`)
    assert.equal((await d.sql(`SELECT count(*)::int AS n FROM public.player_blueprint_states WHERE state = 'OWNED'`))[0].n, 2)
  })
})

test('roles, handing over and removing in the pages', async () => {
  const [userO, userM] = [await account('olga'), await account('mio')]
  const [o, m] = [await signIn(userO), await signIn(userM)]
  await newcomer(o, 'olga_o')
  await newcomer(m, 'mio_m')
  const crew = await createCrew(o, 'Gelb')
  await says(o, 'Lade zuerst ein weiteres Mitglied ein')
  await o.getByLabel('Beschreibung (optional)').fill('Zeile 1\nZeile 2')
  await press(o, 'Speichern')
  await says(o, 'Name und Beschreibung sind gespeichert.')

  // Withdrawn while the other side has the page open.
  await invite(o, crew, 'mio_m')
  await says(o, 'Die Einladung ist offen.')
  await m.goto(`${app}/vector/crews`)
  await m.getByLabel('RSI-Handle').fill('M-One')
  await press(m, 'Player anlegen')
  await m.getByLabel('M-One (unbestätigt)').check()
  await press(o, 'Einladung für mio_m zurückziehen')
  await says(o, 'Die Einladung ist zurückgezogen.')
  await press(m, 'Einladung von Gelb annehmen')
  await says(m, 'Diese Einladung ist nicht mehr offen.')
  await says(m, 'Keine offenen Einladungen.')

  // Declined, invited again, accepted.
  await invite(o, crew, 'mio_m')
  await says(o, 'Die Einladung ist offen.')
  await m.reload()
  await press(m, 'Einladung von Gelb ablehnen')
  await says(m, 'Du hast die Einladung abgelehnt.')
  await invite(o, crew, 'mio_m')
  await says(o, 'Die Einladung ist offen.')
  await m.goto(`${app}/vector/crews`)
  await m.getByLabel('M-One (unbestätigt)').check()
  await press(m, 'Einladung von Gelb annehmen')
  await says(m, 'Du bist jetzt Mitglied der Crew „Gelb“.')

  await o.goto(crew)
  await press(o, 'mio_m zum Admin machen')
  await says(o, 'Die Rolle ist geändert.')
  await m.goto(crew)
  await says(m, 'Deine Rolle: Admin')
  await o.goto(crew)
  await press(o, 'mio_m zum einfachen Mitglied machen')
  await says(o, 'Die Rolle ist geändert.')
  // The page of the demoted admin is still open.
  await m.getByLabel('VECTOR-Spitzname').fill('olga_o')
  await press(m, 'Einladen')
  await says(m, 'Dafür brauchst du die Rolle Admin oder Owner.')
  assert.equal(await m.getByLabel('VECTOR-Spitzname').count(), 0)

  // Handing over needs the confirmation.
  await o.getByLabel('Crew an mio_m übergeben').first().click()
  await press(o, 'Crew an mio_m übergeben')
  assert.equal((await d.sql(`SELECT role FROM public.group_members gm JOIN public.profiles p ON p.id = gm.user_id WHERE p.nickname = 'olga_o'`))[0].role, 'OWNER')
  await o.getByLabel('Ja, ich möchte die Crew an mio_m übergeben.').check()
  await shot(o, '07-desktop-uebergabe')
  await press(o, 'Crew an mio_m übergeben')
  await says(o, 'Die Crew ist übergeben.')
  await m.goto(crew)
  await says(m, 'Du bist der einzige Owner.')
  await m.getByLabel('olga_o entfernen').first().click()
  await press(m, 'olga_o aus der Crew entfernen')
  await says(m, 'nicht mehr in der Crew')
  await o.reload()
  await says(o, 'Diese Crew ist für dich nicht verfügbar.')
})

test('keyboard only: find, choose, accept, leave', async () => {
  const [userO, userK] = [await h.account('Key-O'), await account('kim')]
  const { rpc } = d
  const op = () => ({ p_contract_version: 1, p_operation_id: crypto.randomUUID().replace(/^(.{8})-(.{4})-./, (_, x, y) =>
    `${Date.now().toString(16).padStart(12, '0').slice(0, 8)}-${Date.now().toString(16).padStart(12, '0').slice(8)}-7`) })
  const page = await signIn(userK)
  await newcomer(page, 'kim_k')
  const { data } = await rpc(userO.session, 'create_crew_v1', { ...op(), p_name: 'Tastatur' })
  assert.equal((await rpc(userO.session, 'invite_crew_member_v1', { ...op(), p_group_id: data.group_id, p_nickname: 'kim_k' })).error, undefined)
  await h.addPlayer(await d.login(userK), 'K-One')

  /** Presses Tab until the element has the focus, which must be visible. */
  const tabTo = async locator => {
    for (let i = 0; i < 60; i++) {
      if (await locator.evaluate(el => el === document.activeElement).catch(() => false)) {
        assert.notEqual(await locator.evaluate(el => getComputedStyle(el).outlineStyle), 'none', 'visible focus')
        return
      }
      await page.keyboard.press('Tab')
    }
    assert.fail(`not reachable by Tab: ${locator}`)
  }
  await page.goto(`${app}/vector`)
  await tabTo(entry(page))
  await page.keyboard.press('Enter')
  await page.waitForURL(`${app}/vector/crews`)
  await tabTo(page.getByLabel('K-One (unbestätigt)'))
  await page.keyboard.press('Space')
  await tabTo(page.getByRole('button', { name: 'Einladung von Tastatur annehmen' }))
  await page.keyboard.press('Enter')
  await says(page, 'Du bist jetzt Mitglied der Crew „Tastatur“.')
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'status')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await says(page, 'Deine Rolle: Mitglied · aktive Crew')
  await tabTo(page.locator('section[aria-labelledby="verlassen"] summary'))
  await page.keyboard.press('Enter')
  await tabTo(page.getByRole('button', { name: '„Tastatur“ endgültig verlassen' }))
  await page.keyboard.press('Enter')
  await says(page, 'Du hast die Crew mit allen deinen Playern verlassen.')
})

test('an archived crew: a member leaves it, the last owner cannot', async () => {
  const op = () => ({ p_contract_version: 1, p_operation_id: crypto.randomUUID().replace(/^.{15}/, () =>
    `${Date.now().toString(16).padStart(12, '0').slice(0, 8)}-${Date.now().toString(16).padStart(12, '0').slice(8)}-7`) })
  const [owner, member] = [await account('archivowner'), await account('archivmember')]
  const [o, m] = [await d.login(owner), await d.login(member)]
  await h.ok(o, 'set_my_nickname_v1', { ...op(), p_nickname: 'archiv_o' })
  await h.ok(m, 'set_my_nickname_v1', { ...op(), p_nickname: 'archiv_m' })
  const player = await h.addPlayer(m, 'M-One')
  const { group_id: group } = await h.ok(o, 'create_crew_v1', { ...op(), p_name: 'Altes Geschwader' })
  await h.ok(o, 'invite_crew_member_v1', { ...op(), p_group_id: group, p_nickname: 'archiv_m' })
  const [{ invite_id: invite }] = (await h.ok(m, 'get_my_crews_v1', { p_contract_version: 1 })).invitations
  await h.ok(m, 'respond_crew_invite_v1', { ...op(), p_invite_id: invite, p_accept: true, p_game_account_ids: [player] })
  const { group_id: other } = await h.ok(m, 'create_crew_v1', { ...op(), p_name: 'Neue Staffel' })
  await stack.sql('UPDATE public.groups SET archived_at = now() WHERE id = $1', [group])

  const page = await signIn(member)
  await page.goto(`${app}/vector/crews/${group}`)
  await says(page, 'sie ist archiviert, oder es gibt sie nicht mehr')
  await page.goto(`${app}/vector/crews`)
  const section = page.locator('section[aria-labelledby="archiviert"]:visible')
  await section.getByText('Mitglied · deine Player dort: M-One').waitFor()
  await section.locator('summary').click()
  await shot(page, '20-archivierte-crew-verlassen')
  // The navigation takes its narrow form when a page loads.
  await page.setViewportSize(mobile)
  await page.reload()
  await section.locator('summary').click()
  await noOverflow(page, 'archived crew on a phone')
  await press(page, '„Altes Geschwader“ endgültig verlassen')
  await says(page, 'Du hast die Crew mit allen deinen Playern verlassen.')
  await says(page, 'Deine aktive Crew ist „Neue Staffel“.')
  assert.equal(await section.count(), 0)
  assert.deepEqual((await h.ok(m, 'get_my_crews_v1', { p_contract_version: 1 })).crews.map(c => c.group_id), [other])

  const last = await signIn(owner)
  await last.goto(`${app}/vector/crews`)
  await says(last, 'Du bist der einzige Owner und kannst sie deshalb nicht verlassen.')
  assert.equal(await last.getByRole('button', { name: /endgültig verlassen/ }).count(), 0)
  await shot(last, '21-archivierte-crew-einziger-owner')
})

test('loading, nothing there and an error look different', async () => {
  const page = await signIn(await account('lea'))
  await stack.sql('REVOKE EXECUTE ON FUNCTION public.get_my_crews_v1(jsonb) FROM authenticated')
  try {
    await page.goto(`${app}/vector/crews`)
    await says(page, 'Deine Crews und Einladungen konnten nicht geladen werden.')
    assert.equal(await page.getByText('Keine offenen Einladungen').count(), 0)
    assert.equal(await entry(page).getAttribute('aria-label'), 'Meine Crews, Einladungen nicht geladen')
  } finally {
    await stack.sql('GRANT EXECUTE ON FUNCTION public.get_my_crews_v1(jsonb) TO authenticated')
  }
  await page.goto(`${app}/vector/crews`)
  await says(page, 'Keine offenen Einladungen.')
  await page.goto(`${app}/vector`)
  const slow = await stack.transaction('LOCK TABLE public.group_invites IN ACCESS EXCLUSIVE MODE')
  await entry(page).click()
  await says(page, 'Crews und Einladungen werden geladen …')
  await slow.end('ROLLBACK')
  await says(page, 'Keine offenen Einladungen.')
})

await import('./combined.mjs')
