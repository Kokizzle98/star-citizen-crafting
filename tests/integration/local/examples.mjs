// Records real HTTP answers of the blueprint contract for the desktop client:
// real sign-in with OAuth 2.1 and PKCE, real tokens, real functions, synthetic
// accounts. The membership comes from an invitation and its acceptance.

import { acquisition, guids, liveVersion, openWindow, uuid7 } from '../../blueprint-sync-fixture.mjs'
import { helpers } from '../../blueprint-sync-scenarios.mjs'
import { crewHelpers } from '../../crew-management-scenarios.mjs'
import { desktopAuth, desktopCallbacks } from '../blueprint-sync/desktop.mjs'
import { httpDriver } from '../blueprint-sync/driver.mjs'

const v1 = { p_contract_version: 1 }

export async function recordExamples(stack) {
  const { d, admin, post } = httpDriver(stack)
  const h = helpers(d)
  const c = crewHelpers(d, h)
  const desktop = desktopAuth(stack, admin)
  const clientId = await desktop.register('VECTOR Desktop', desktopCallbacks)
  await stack.sql('INSERT INTO private.blueprint_desktop_client (client_id) VALUES ($1)', [clientId])

  const examples = []
  const call = async (title, session, name, body) => {
    const response = await post(`/rest/v1/rpc/${name}`, body, session.token)
    examples.push({ title, request: { method: 'POST', path: `/rest/v1/rpc/${name}`, body }, status: response.status, answer: response.body })
    return response.body
  }
  const toggle = (session, enabled) => h.ok(session, 'set_blueprint_sync_v1', { ...v1, p_operation_id: uuid7(), p_enabled: enabled })

  const a = await h.account('A-One', 'A-Two')
  const b = await h.account('B-One')
  const app = await desktop.signIn(a.session, clientId)
  const [a1, a2] = a.players

  await call('State, empty', app, 'get_blueprint_state_v1', v1)
  const prepared = await call('Prepare', app, 'prepare_blueprint_sync_v1', v1)
  const request = acquisition(prepared.read_pin, a1)
  await call('Commit: new for A-One', app, 'commit_blueprint_import_v1', request)
  await call('The identical request again: the stored answer', app, 'commit_blueprint_import_v1', request)
  await call('The same id with another content', app, 'commit_blueprint_import_v1', { ...request, p_target_game_account_id: a2 })
  await call('Commit: already owned', app, 'commit_blueprint_import_v1', acquisition(await h.pin(app), a1))
  await call('Commit: the second player has its own holding', app, 'commit_blueprint_import_v1', acquisition(await h.pin(app), a2, guids.Y))
  const old = await h.pin(app)
  const otherPin = await h.pin(b.session)
  await h.commit(app, a1, guids.Z)
  await call('Pin older than the last change', app, 'commit_blueprint_import_v1', acquisition(old, a1, guids.Y))
  await call('Pin of another account', app, 'commit_blueprint_import_v1', acquisition(otherPin, a1, guids.Y))
  await call('Player of another account', app, 'commit_blueprint_import_v1', acquisition(await h.pin(app), b.players[0], guids.Y))

  const waiting = acquisition(await h.pin(app), a1, guids.Y)
  await toggle(a.session, false)
  await call('Switched off in the web between prepare and commit', app, 'commit_blueprint_import_v1', waiting)
  await call('State while switched off', app, 'get_blueprint_state_v1', v1)
  await toggle(a.session, true)
  await call('Switched on again: the waiting find is not taken over', app, 'commit_blueprint_import_v1', waiting)
  await call('State after off and on: the counter rose by two', app, 'get_blueprint_state_v1', v1)
  await call('The first request again, after the pause: still the stored answer', app, 'commit_blueprint_import_v1', request)
  await call('The desktop cannot switch', app, 'set_blueprint_sync_v1', { ...v1, p_operation_id: uuid7(), p_enabled: false })

  // The release. An operator sets it in the database; there is no web call.
  const beforeClose = acquisition(await h.pin(app), a1, guids.Y)
  await stack.sql('SELECT private.blueprint_window_close()')
  await call('Release withdrawn between prepare and commit', app, 'commit_blueprint_import_v1', beforeClose)
  await call('State with a withdrawn release: REVOKED', app, 'get_blueprint_state_v1', v1)
  await stack.sql(openWindow)
  await call('Released again: the find from before is not taken over', app, 'commit_blueprint_import_v1', beforeClose)
  const beforeExtend = await call('Prepare with the new release', app, 'prepare_blueprint_sync_v1', v1)
  await stack.sql(`SELECT private.blueprint_window_extend(now() + interval '2 days')`)
  await call('State after extending: same counter, later end', app, 'get_blueprint_state_v1', v1)
  await call('A new find prepared before extending is booked', app, 'commit_blueprint_import_v1', acquisition(beforeExtend.read_pin, a1, guids.Y))
  await stack.sql(`SELECT private.blueprint_window_open('${liveVersion}', now() + interval '2 days', 'synthetic-test', now() + interval '1 day')`)
  await call('State before the release begins: PENDING', app, 'get_blueprint_state_v1', v1)
  await stack.sql(`SELECT private.blueprint_window_open('${liveVersion}', now() + interval '300 milliseconds', 'synthetic-test')`)
  await new Promise(resolve => setTimeout(resolve, 500))
  await call('State after the end of the release: EXPIRED', app, 'get_blueprint_state_v1', v1)
  await call('Commit after the end of the release', app, 'commit_blueprint_import_v1', acquisition(await h.pin(app), a2, guids.Z))
  await stack.sql(openWindow)
  const beforeCatalog = acquisition(await h.pin(app), a2, guids.Z)
  await stack.sql(`UPDATE public.scmdb_blueprint_datasets SET status = 'SUPERSEDED' WHERE version = '${liveVersion}'`)
  await stack.sql(`INSERT INTO public.scmdb_blueprint_datasets (source, channel, version, catalog_source_file, reward_source_file,
    status, blueprint_total, blueprint_valid, blueprint_review_required, reward_total, duplicate_source_rows)
    VALUES ('SCMDB', 'LIVE', '9.9.9-live.2', 'synthetic', 'synthetic', 'ACTIVE', 0, 0, 0, 0, 0)`)
  await call('State with another active dataset and no release: null', app, 'get_blueprint_state_v1', v1)
  await stack.sql(`DELETE FROM public.scmdb_blueprint_datasets WHERE version = '9.9.9-live.2'`)
  await stack.sql(`UPDATE public.scmdb_blueprint_datasets SET status = 'ACTIVE' WHERE version = '${liveVersion}'`)
  await call('Back to the first dataset: the counter rose again, the old release stays closed', app, 'get_blueprint_state_v1', v1)
  await call('Commit prepared before the dataset changed there and back', app, 'commit_blueprint_import_v1', beforeCatalog)
  await stack.sql(openWindow)

  const red = await c.create(b.session)
  const invite = await c.invite(b, red, a)
  await call('Crew view before accepting', app, 'get_crew_blueprint_view_v1', h.view(red, a1))
  await h.ok(a.session, 'respond_crew_invite_v1',
    { ...v1, p_operation_id: uuid7(), p_invite_id: invite, p_accept: true, p_game_account_ids: [a1] })
  await h.join(b.session, red, b.players[0])
  await call('Crew view of A-One after invitation and acceptance', app, 'get_crew_blueprint_view_v1', h.view(red, a1))
  const viewer = { token: b.session.token }
  await call('The same crew seen by B-One (web session): holder A-One only', viewer, 'get_crew_blueprint_view_v1', h.view(red, b.players[0]))
  await call('A-Two did not join', app, 'get_crew_blueprint_view_v1', h.view(red, a2))
  const blue = await c.create(a.session)
  await h.join(a.session, blue, a2)
  await call('Second crew with A-Two: nothing of the first crew', app, 'get_crew_blueprint_view_v1', h.view(blue, a2))

  await call('Sign-out of the desktop', app, 'end_desktop_session_v1', v1)
  await call('Any call after the sign-out', app, 'get_blueprint_state_v1', v1)
  const refresh = await desktop.renew(clientId, app.refresh)
  examples.push({ title: 'Renewing after the sign-out', request: { method: 'POST', path: '/auth/v1/oauth/token', body: { grant_type: 'refresh_token' } }, status: refresh.status, answer: refresh.body })

  return {
    note: 'Recorded from a local throw-away stack. All accounts, players, ids and pins are synthetic and no longer valid. Not a hosted project.',
    examples,
  }
}
