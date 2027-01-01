// The common acceptance MONDE-01 of release 01 as one story, on a database that
// went the way of Production: state before 002, stored data, then the release
// package file by file. Real sign-ins, OAuth with PKCE and HTTP; the DESKTOP
// PROGRAM IS SIMULATED: these are the requests it is expected to send. The
// release windows are synthetic. Start as ../blueprint-sync/README.md.

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { PROFILE } from '../../../database/packages/release-01-production/build.mjs'
import { readInputs } from '../../../database/packages/phase1-develop/build.mjs'
import { openRelease, releaseIs, uuid7 } from '../../blueprint-sync-fixture.mjs'
import { helpers } from '../../blueprint-sync-scenarios.mjs'
import { crewHostedFixture } from '../../crew-management-fixture.mjs'
import { inventoryHostedFixture, inventoryMigrations } from '../../inventory-local-fixture.mjs'
import { catalog, HOTFIX, hotfixHelpers, importCatalog, LIVE, LIVE_5, MONDE } from '../../live-hotfix-scenarios.mjs'
import { desktopCallbacks } from '../blueprint-sync/desktop.mjs'
import { httpDriver } from '../blueprint-sync/driver.mjs'
import { startStack } from '../blueprint-sync/stack.mjs'

const v1 = { p_contract_version: 1 }
let stack, d, h, x
before(async () => {
  stack = await startStack({ previous: true })
  for (const text of [crewHostedFixture, inventoryHostedFixture, ...inventoryMigrations.slice(0, 4)]) await stack.migrate(text)
  for (const { text } of readInputs(PROFILE.base, PROFILE.inputs)) await stack.migrate(text)
  ;({ d } = httpDriver(stack))
  h = helpers(d)
  x = hotfixHelpers(d, h)
  // As the hosted API: the import runs with safeupdate.
  await importCatalog(d, LIVE_5, catalog)
})
after(() => stack?.stop())

test('MONDE-01: view A, game B', async t => {
  const own = await h.account('TestPilotA', 'TestPilotB')
  const c = await h.account('TestPilotC')
  const foreign = await h.account('TestPilotX')
  const [A, B] = own.players
  const crew = await h.crew('Monde crew', own, c)
  const other = await h.crew('Other crew', own, foreign)
  for (const player of [A, B]) await h.join(own.session, crew, player)
  await h.join(c.session, crew, c.players[0])
  await h.join(own.session, other, A) // only A is in the other crew
  await h.join(foreign.session, other, foreign.players[0])
  const holders = async (account, group) => (await h.ok(account.session, 'get_crew_blueprint_view_v1', h.view(group, account.players[0])))
    .blueprints.map(b => [b.source_guid, b.holders.map(p => p.handle)])
  const stored = async () => { const n = await h.counts(own.user); return [n.states, n.events] }
  const find = (source = LIVE, session = own.desktop) => x.find(session, B, source)
  let early

  await t.test('no window after the package: nothing is booked', async () => {
    assert.equal((await h.state(own.desktop)).acquisition_window, null)
    await x.refuse(own.desktop, await find(), 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')
  })

  await t.test('PENDING books nothing; OPEN comes with the same generation; the early find stays out', async () => {
    await d.sql(`SELECT private.blueprint_window_open($1, now() + interval '1 day', 'synthetic-test', now() + interval '1 hour')`, [LIVE_5])
    const pending = await h.state(own.desktop)
    assert.equal(pending.acquisition_window.status, 'PENDING')
    early = await find()
    await x.refuse(own.desktop, early, 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')
    await d.sql('UPDATE private.blueprint_release_windows SET opened_at = created_at WHERE id = (private.blueprint_current_window()).id')
    await releaseIs(d.sql, 'OPEN')
    const open = await h.state(own.desktop)
    assert.deepEqual([open.acquisition_window.status, open.sync_generation], ['OPEN', pending.sync_generation])
    await x.refuse(own.desktop, early, 'SYNC_GENERATION_CHANGED', 'DISCARD')
    assert.deepEqual(await stored(), [0, 0])
  })

  await t.test('the web looks at A, the game reports B: once for B, never for A', async () => {
    await h.ok(own.session, 'get_crew_blueprint_view_v1', h.view(crew, A))
    const request = await find()
    const answer = await x.send(own.desktop, request)
    assert.equal(answer.results[0].effect, 'ADDED')
    assert.deepEqual(await x.send(own.desktop, request), answer, 'the same request again')
    assert.deepEqual((await x.entries(own.session, B)).map(e => [e.source_guid, e.state, e.recording_provenance]), [[MONDE, 'OWNED', 'WATCHER']])
    assert.deepEqual(await x.entries(own.session, A), [])
  })

  await t.test('repeated in LIVE and HOTFIX, after a restart too: no second booking', async () => {
    const restarted = await d.desktop(own.session)
    for (const session of [own.desktop, restarted]) {
      for (const source of [HOTFIX, LIVE]) assert.equal((await x.send(session, await find(source, session))).results[0].result, 'NO_CHANGE')
    }
    assert.deepEqual(await stored(), [1, 1])
  })

  await t.test('PTU and EPTU are refused', async () => {
    for (const source of ['GAME_LOG_PTU', 'GAME_LOG_EPTU']) await x.refuse(own.desktop, await find(source), 'INVALID_INPUT', 'NONE')
    assert.deepEqual(await stored(), [1, 1])
  })

  await t.test('seen in the crew of B only, and by no other account', async () => {
    assert.deepEqual(await holders(c, crew), [[MONDE, ['TestPilotB']]])
    assert.deepEqual(await holders(foreign, other), [])
    await h.fails(foreign.session, 'get_crew_blueprint_view_v1', h.view(crew, foreign.players[0]), 'CREW_ACCESS_DENIED')
    assert.deepEqual((await h.state(foreign.session)).entries, [])
    await x.refuse(foreign.desktop, await x.find(foreign.desktop, B, LIVE), 'LINK_NOT_ALLOWED', 'RELOAD')
  })

  await t.test('a normal web session cannot book as the watcher', async () => {
    await h.fails(own.session, 'prepare_blueprint_sync_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
    await x.refuse(own.session, await find(), 'AUTH_REQUIRED', 'RELOGIN')
  })

  await t.test('sync off, and a wipe: nothing is taken over and nothing comes back by itself', async () => {
    const guid = catalog[1].source_guid
    const waiting = await x.find(own.desktop, B, LIVE, guid)
    const toggle = p_enabled => h.ok(own.session, 'set_blueprint_sync_v1', { ...v1, p_operation_id: uuid7(), p_enabled })
    await toggle(false)
    await x.refuse(own.desktop, waiting, 'SYNC_AREA_DISABLED', 'ENABLE_SYNC')
    await toggle(true)
    await x.refuse(own.desktop, waiting, 'SYNC_GENERATION_CHANGED', 'DISCARD')
    // There is no wipe function yet. Its effect is entered as the operator: window closed, state gone.
    const beforeWipe = await find()
    await d.sql('SELECT private.blueprint_window_close()')
    await d.sql('DELETE FROM public.player_blueprint_states WHERE user_id = $1', [own.user.id])
    await x.refuse(own.desktop, beforeWipe, 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')
    await openRelease(d.sql)
    await x.refuse(own.desktop, beforeWipe, 'SYNC_GENERATION_CHANGED', 'DISCARD')
    assert.equal((await stored())[0], 0)
  })

  await t.test('signed out: the desktop reads and books nothing', async () => {
    const request = await find()
    await h.ok(own.desktop, 'end_desktop_session_v1', v1)
    await x.refuse(own.desktop, request, 'AUTH_REQUIRED', 'RELOGIN')
    await h.fails(own.desktop, 'get_blueprint_state_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
  })
  assert.deepEqual(desktopCallbacks.map(uri => new URL(uri).port), ['8950', '8951', '8952', '8953'])
})
