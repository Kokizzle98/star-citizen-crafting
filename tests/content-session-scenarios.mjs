// check_content_session_v1 (migration blueprints/010), written once and run twice:
//   - tests/content-session.test.mjs: in PGlite (npm test);
//   - tests/integration/content-session/run.mjs: real sign-ins over HTTP.
// All accounts are synthetic.

import assert from 'node:assert/strict'
import { uuid7 } from './blueprint-sync-fixture.mjs'

export const NAME = 'check_content_session_v1'

/**
 * How the content worker translates one answer, as in CONTENT_SESSION_V1.md: 200 means deliver, everything else is the
 * status for the desktop. `body` is the parsed JSON, or undefined when it was none. No answer at all is 503 as well.
 */
export function workerStatus(status, body) {
  if (status === 200 && body === true) return 200
  if (status === 403 && body?.code === '42501' && body.message === 'AUTH_REQUIRED') return 401
  if (status === 401 && ['PGRST301', 'PGRST302', 'PGRST303', '42501'].includes(body?.code)) return 401
  return 503
}

const sessionIdOf = session => session.sessionId
  ?? JSON.parse(Buffer.from(session.token.split('.')[1], 'base64url')).session_id

export function contentHelpers(d) {
  return {
    allowed: async (session, why) => assert.deepEqual(await d.rpc(session, NAME), { data: true }, why),
    /** Every refusal of a signed-in caller looks the same and names no reason. */
    async refused(session, why) {
      const { data, error } = await d.rpc(session, NAME)
      assert.equal(data, undefined, why)
      assert.deepEqual([error.code, error.hint, error.details, error.sqlstate], ['AUTH_REQUIRED', 'RELOGIN', '{}', '42501'], why)
      if ('status' in error) assert.equal(error.status, 403, why)
    },
    change: (session, set) => d.sql(`UPDATE auth.sessions SET ${set} WHERE id = $1`, [sessionIdOf(session)]),
  }
}

export const scenarios = {
  async 'a desktop session is enough: no player, no crew, no check, no device link, takeover off'(d, h) {
    const x = contentHelpers(d)
    const a = await h.account()
    await h.ok(a.session, 'set_blueprint_sync_v1', { p_contract_version: 1, p_operation_id: uuid7(), p_enabled: false })
    const state = await h.state(a.session)
    assert.deepEqual([state.players, state.sync_areas.BLUEPRINTS], [[], false])
    await x.allowed(a.desktop)
    await x.allowed(a.desktop, 'a second request')
  },

  async 'a web session and another OAuth client are refused'(d, h) {
    const x = contentHelpers(d)
    const a = await h.account()
    await x.refused(a.session, 'web')
    await x.refused(await d.desktop(a.session, { foreign: true }), 'another client')
    await x.allowed(a.desktop)
  },

  async 'an ended session is refused at the next request, although the token still runs'(d, h) {
    const x = contentHelpers(d)
    const a = await h.account()
    const second = await d.desktop(a.session)
    await x.allowed(a.desktop)
    await h.ok(a.desktop, 'end_desktop_session_v1', { p_contract_version: 1 })
    await x.refused(a.desktop)
    await x.allowed(second, 'the other device stays signed in')
    await d.logout(a.session)
    await x.allowed(second, 'signing out in the browser is another session')
  },

  async 'end, maximum age and inactivity'(d, h) {
    const x = contentHelpers(d)
    const a = await h.account()
    for (const [set, ok] of [
      [`not_after = now() + interval '1 minute'`, true],
      [`not_after = now() - interval '1 second'`, false],
      [`not_after = NULL, created_at = now() - interval '89 days', refreshed_at = now() AT TIME ZONE 'UTC'`, true],
      [`created_at = now() - interval '91 days'`, false],
      [`created_at = now() - interval '40 days', refreshed_at = (now() - interval '29 days') AT TIME ZONE 'UTC'`, true],
      [`refreshed_at = (now() - interval '31 days') AT TIME ZONE 'UTC'`, false],
      [`refreshed_at = NULL, updated_at = now() - interval '31 days'`, false],
    ]) {
      await x.change(a.desktop, set)
      await (ok ? x.allowed : x.refused)(a.desktop, set)
    }
  },

  async 'a banned account is refused until the ban ends'(d, h) {
    const x = contentHelpers(d)
    const [a, b] = [await h.account(), await h.account()]
    const ban = until => d.sql(`UPDATE auth.users SET banned_until = ${until} WHERE id = $1`, [a.user.id])
    await ban(`now() + interval '1 day'`)
    await x.refused(a.desktop)
    await x.allowed(b.desktop, 'another account')
    await ban(`now() - interval '1 second'`)
    await x.allowed(a.desktop)
  },

  async 'a server without a registered desktop client refuses everyone'(d, h) {
    const x = contentHelpers(d)
    const a = await h.account()
    const [{ client_id: id }] = await d.sql('SELECT client_id FROM private.blueprint_desktop_client')
    await d.sql('DELETE FROM private.blueprint_desktop_client')
    try { await x.refused(a.desktop) } finally {
      await d.sql('INSERT INTO private.blueprint_desktop_client (client_id) VALUES ($1)', [id])
    }
    await x.allowed(a.desktop)
  },
}
