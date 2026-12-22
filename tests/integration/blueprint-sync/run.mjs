// Local integration test of the blueprint sync, own players and the desktop
// sign-in: real password sign-ins, real access tokens and real HTTP against
// local PostgreSQL, Supabase Auth and PostgREST. Start: see README.md.

import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import ts from 'typescript'
import { createClient } from '@supabase/supabase-js'
import { acquisition, guids, syncMigration, syncRollback, uuid7 } from '../../blueprint-sync-fixture.mjs'
import { helpers, scenarios } from '../../blueprint-sync-scenarios.mjs'
import { LONG_ON, verificationHelpers, verificationScenarios } from '../../rsi-verification-scenarios.mjs'
import { startStack } from './stack.mjs'

// The sign-out exactly as the web route uses it.
const compiled = new URL('./.sign-out.compiled.mjs', import.meta.url)
await writeFile(compiled, ts.transpileModule(await readFile(new URL('../../../lib/auth/sign-out.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText)
const { signOut } = await import(compiled)
await rm(compiled)

const callback = 'http://127.0.0.1:8950/oauth/callback'
const v1 = { p_contract_version: 1 }
const desktopCallbacks = [8950, 8951, 8952, 8953].map(port => `http://127.0.0.1:${port}/oauth/callback`)
const password = randomBytes(18).toString('base64url')
let stack, d, h, admin

const client = () => createClient(stack.url, stack.anonKey, { auth: { persistSession: false, autoRefreshToken: false } })
const claims = token => JSON.parse(Buffer.from(token.split('.')[1], 'base64url'))

async function post(path, body, token, extra = {}) {
  const response = await fetch(stack.url + path, {
    method: 'POST', redirect: 'manual',
    headers: { apikey: stack.anonKey, authorization: `Bearer ${token ?? stack.anonKey}`, 'content-type': 'application/json', ...extra },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : null }
}

before(async () => {
  stack = await startStack()
  admin = createClient(stack.url, stack.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
  d = {
    sql: stack.sql,
    async createUser(nickname) {
      const email = `${nickname}@example.invalid`
      const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
      assert.equal(error, null)
      await stack.sql('INSERT INTO public.profiles (id, nickname) VALUES ($1, $2)', [data.user.id, nickname])
      return { id: data.user.id, email }
    },
    async login(user) {
      const supabase = client()
      const { data, error } = await supabase.auth.signInWithPassword({ email: user.email, password })
      assert.equal(error, null)
      return { supabase, token: data.session.access_token, refresh: data.session.refresh_token, sessionId: claims(data.session.access_token).session_id }
    },
    async logout(session) {
      const { error } = await session.supabase.auth.signOut({ scope: 'local' })
      assert.equal(error, null)
    },
    async rpc(session, name, params = {}) {
      const { status, body } = await post(`/rest/v1/rpc/${name}`, params, session?.token)
      return status < 300 ? { data: body }
        : { error: { code: body.message, hint: body.hint, details: body.details, sqlstate: body.code, status } }
    },
    async serverRpc(name, params) {
      const { data, error } = await admin.rpc(name, params)
      return error ? { error: { code: error.message, hint: error.hint, sqlstate: error.code } } : { data }
    },
    async select(session, table) {
      const response = await fetch(`${stack.url}/rest/v1/${table}?select=*`,
        { headers: { apikey: stack.anonKey, authorization: `Bearer ${session.token}` } })
      const body = await response.json()
      return response.ok ? { data: body } : { error: { sqlstate: body.code, status: response.status } }
    },
  }
  h = helpers(d)
})
after(() => stack?.stop())

test('same behaviour as the database contract, with real sign-ins', async t => {
  for (const [name, run] of Object.entries(scenarios)) await t.test(name, () => run(d, h))
})

test('parallel requests, lost answers and hard aborts', async t => {
  await t.test('two finds at the same time: one is stored, the other must read again', async () => {
    const a = await h.account('A-One', 'A-Two')
    const pins = [await h.pin(a.session), await h.pin(a.session)]
    const results = await Promise.all(pins.map((pin, i) =>
      d.rpc(a.session, 'commit_blueprint_import_v1', acquisition(pin, a.players[i]))))
    assert.equal(results.filter(r => r.data?.results[0].effect === 'ADDED').length, 1)
    assert.equal(results.filter(r => r.error?.code === 'REVISION_CONFLICT').length, 1)
    const counts = await h.counts(a.user)
    assert.deepEqual([counts.states, counts.events, counts.answers, counts.used_pins], [1, 1, 1, 1])
  })

  await t.test('the same request eight times in parallel is stored once', async () => {
    const a = await h.account('A-One')
    const request = acquisition(await h.pin(a.session), a.players[0])
    const before = await h.revision(a.session)
    const results = await Promise.all(Array.from({ length: 8 }, () => h.ok(a.session, 'commit_blueprint_import_v1', request)))
    for (const result of results) assert.deepEqual(result, results[0])
    const counts = await h.counts(a.user)
    assert.deepEqual([counts.states, counts.events, counts.answers, counts.revision], [1, 1, 1, before + 1])
  })

  await t.test('two devices of one account never lose a change', async () => {
    const a = await h.account('A-One')
    const second = await d.login(a.user)
    const add = async (session, guid) => {
      for (;;) {
        const r = await d.rpc(session, 'commit_blueprint_import_v1', acquisition(await h.pin(session), a.players[0], guid))
        if (r.data) return r.data
        assert.equal(r.error.code, 'REVISION_CONFLICT')
      }
    }
    await Promise.all([add(a.session, guids.X), add(second, guids.Y), add(a.session, guids.Z)])
    const counts = await h.counts(a.user)
    assert.deepEqual([counts.states, counts.events], [3, 3])
  })

  await t.test('the same entry assigned to two players at the same time reaches exactly one', async () => {
    const a = await h.account()
    const x = await h.blueprint('X')
    await h.ok(a.session, 'set_blueprint_state_v1', await h.set(a.session, 'UNASSIGNED', x, 'OWNED'))
    const players = [await h.addPlayer(a.session, 'A-One'), await h.addPlayer(a.session, 'A-Two')]
    const revision = await h.revision(a.session)
    const results = await Promise.all(players.map(player => d.rpc(a.session, 'move_blueprint_state_v1', {
      ...v1, p_operation_id: uuid7(), p_expected_revision: revision, p_from_game_account_id: 'UNASSIGNED',
      p_to_game_account_id: player, p_blueprint_ids: [x] })))
    const winner = results.findIndex(r => r.data)
    assert.equal(results[winner].data.counts.accepted, 1)
    assert.equal(results[1 - winner].error.code, 'REVISION_CONFLICT')
    assert.deepEqual((await h.state(a.session)).entries.map(e => [e.blueprint_id, e.game_account_id]), [[x, players[winner]]])
  })

  await t.test('a lost answer is repeated from the store', async () => {
    const a = await h.account('A-One')
    const request = acquisition(await h.pin(a.session), a.players[0])
    stack.control.dropNext = 'commit_blueprint_import_v1'
    await assert.rejects(d.rpc(a.session, 'commit_blueprint_import_v1', request), 'the client gets no answer')
    const stored = await h.counts(a.user)
    assert.equal(stored.states, 1, 'the server has committed')
    const answer = await h.ok(a.session, 'commit_blueprint_import_v1', request)
    assert.equal(answer.results[0].effect, 'ADDED')
    assert.deepEqual(await h.counts(a.user), stored)
  })

  await t.test('a catalog switch that overtakes a waiting commit is noticed', async () => {
    const a = await h.account('A-One')
    const request = acquisition(await h.pin(a.session), a.players[0])
    const change = await stack.transaction(`UPDATE public.scmdb_blueprint_datasets SET status = 'SUPERSEDED' WHERE status = 'ACTIVE'`)
    const waiting = d.rpc(a.session, 'commit_blueprint_import_v1', request)
    await new Promise(r => setTimeout(r, 300))
    await change.end('COMMIT')
    assert.equal((await waiting).error.code, 'CATALOG_MISMATCH')
    await stack.sql(`UPDATE public.scmdb_blueprint_datasets SET status = 'ACTIVE' WHERE status = 'SUPERSEDED'`)
    assert.equal((await h.counts(a.user)).states, 0)
  })

  await t.test('a revocation that overtakes a waiting commit is noticed', async () => {
    const a = await h.account('A-One')
    const request = acquisition(await h.pin(a.session), a.players[0])
    const change = await stack.transaction(
      `UPDATE public.game_accounts SET revoked_at = now(), verification_status = 'REVOKED' WHERE id = $1`, [a.players[0]])
    const waiting = d.rpc(a.session, 'commit_blueprint_import_v1', request)
    await new Promise(r => setTimeout(r, 300))
    await change.end('COMMIT')
    assert.equal((await waiting).error.code, 'LINK_REVOKED')
    assert.equal((await h.counts(a.user)).states, 0)
  })

  await t.test('a database connection killed inside the transaction leaves nothing', async () => {
    const a = await h.account('A-One')
    const request = acquisition(await h.pin(a.session), a.players[0])
    const untouched = await h.counts(a.user)
    await stack.sql(`CREATE FUNCTION private.test_stall() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN PERFORM pg_sleep(20); RETURN NEW; END $$`)
    await stack.sql(`CREATE TRIGGER test_stall BEFORE INSERT ON public.blueprint_operations
      FOR EACH ROW EXECUTE FUNCTION private.test_stall()`)
    const waiting = d.rpc(a.session, 'commit_blueprint_import_v1', request)
    try {
      let killed = 0
      for (let i = 0; i < 50 && killed === 0; i++) {
        await new Promise(r => setTimeout(r, 100))
        killed = (await stack.sql(`SELECT pg_terminate_backend(pid) AS ok FROM pg_stat_activity
          WHERE wait_event = 'PgSleep' AND usename = 'authenticator'`)).length
      }
      assert.equal(killed, 1)
      assert.ok((await waiting).error)
    } finally {
      await stack.sql('DROP TRIGGER test_stall ON public.blueprint_operations')
      await stack.sql('DROP FUNCTION private.test_stall()')
    }
    assert.deepEqual(await h.counts(a.user), untouched)
    assert.equal((await h.ok(a.session, 'commit_blueprint_import_v1', request)).results[0].effect, 'ADDED')
  })
})

test('RSI profile check with real sign-ins', async t => {
  const v = verificationHelpers(d, h)
  await v.since(LONG_ON)
  for (const [name, run] of Object.entries(verificationScenarios)) await t.test(name, () => run(d, h, v))

  await t.test('two checks at the same time confirm once', async () => {
    const a = await h.account('Synth-Parallel')
    const request = await v.start(a.session, a.players[0])
    await v.technical(a, request)
    await h.ok(a.session, 'request_manual_verification_v1', { ...v1, p_request_id: request.request_id })
    const reviewer = await v.reviewer()
    await v.waitForNextAttempt(request)
    await v.begin(a, request)
    const results = await Promise.all([
      v.finish(a, request, 'Synth-Parallel', [request.code]),
      d.rpc(reviewer.session, 'decide_manual_verification_v1', {
        ...v1, p_request_id: request.request_id, p_profile_handle: 'Synth-Parallel', p_line: request.code }),
    ])
    assert.deepEqual(results.map(r => r.data?.result ?? r.error.code).sort(), ['VERIFICATION_CLOSED', 'VERIFIED'])
    assert.equal((await v.events(a.players[0])).length, 1)
  })

  await t.test('two accounts prove the same name at the same time: nobody wins by speed', async () => {
    const a = await h.account('Synth-Race')
    const b = await h.account('Synth-Race')
    const [ra, rb] = [await v.start(a.session, a.players[0]), await v.start(b.session, b.players[0])]
    await v.begin(a, ra)
    await v.begin(b, rb)
    const results = await Promise.all([v.finish(a, ra, 'Synth-Race', [ra.code]), v.finish(b, rb, 'Synth-Race', [rb.code])])
    assert.deepEqual(results.map(r => r.data.result).sort(), ['RECHECK', 'VERIFIED'])
    for (const account of [a, b]) assert.equal((await v.row(account.players[0])).status, 'CONFLICT')
    const again = await Promise.all([v.prove(a), v.prove(b)])
    assert.deepEqual(again.sort(), ['CLARIFICATION', 'PROOF_RECORDED'])
    for (const account of [a, b]) assert.equal((await v.row(account.players[0])).status, 'CONFLICT')
  })
})

test('sessions', async t => {
  await t.test('signing out one device ends only that session, all devices ends every session', async () => {
    const a = await h.account('A-One')
    const second = await d.login(a.user)
    const third = await d.login(a.user)
    await second.supabase.auth.signOut({ scope: 'local' })
    await h.fails(second, 'get_blueprint_state_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
    await h.state(a.session)
    await h.state(third)
    // Outside this contract an access token keeps working until it expires.
    assert.equal((await d.select(second, 'game_accounts')).data.length, 1)
    assert.ok(claims(second.token).exp > Date.now() / 1000)

    await a.session.supabase.auth.signOut({ scope: 'global' })
    for (const session of [a.session, third]) {
      await h.fails(session, 'prepare_blueprint_sync_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
      assert.notEqual((await post('/auth/v1/token?grant_type=refresh_token', { refresh_token: session.refresh })).status, 200)
    }
  })

  await t.test('a web sign-out without a confirmed answer keeps the session and works at the next try', async () => {
    for (const scope of ['local', 'global']) {
      const a = await h.account('A-One')
      const other = await d.login(a.user)
      const { supabase } = a.session
      stack.control.refuse = '/logout'
      try { assert.equal(await signOut(supabase, scope), 'FAILED') } finally { stack.control.refuse = null }
      assert.ok((await supabase.auth.getSession()).data.session, 'still signed in, so it can be repeated')
      for (const session of [a.session, other]) await h.state(session)

      assert.equal(await signOut(supabase, scope), 'DONE')
      assert.equal((await supabase.auth.getSession()).data.session, null)
      await h.fails(a.session, 'get_blueprint_state_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
      if (scope === 'local') await h.state(other)
      else await h.fails(other, 'get_blueprint_state_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
    }
  })

  await t.test('a session that ended elsewhere cannot claim to have signed out the other devices', async () => {
    for (const [scope, expected] of [['local', 'DONE'], ['global', 'ENDED']]) {
      const a = await h.account('A-One')
      const other = await d.login(a.user)
      await stack.sql('DELETE FROM auth.sessions WHERE id = $1', [a.session.sessionId])
      assert.equal(await signOut(a.session.supabase, scope), expected)
      assert.equal((await a.session.supabase.auth.getSession()).data.session, null)
      await h.state(other)
    }
  })

  await t.test('a pin prepared before sign-out works in the next session of the same account', async () => {
    const a = await h.account('A-One')
    const request = acquisition(await h.pin(a.session), a.players[0])
    await d.logout(a.session)
    await h.fails(a.session, 'commit_blueprint_import_v1', request, 'AUTH_REQUIRED', 'RELOGIN')
    assert.equal((await h.ok(await d.login(a.user), 'commit_blueprint_import_v1', request)).results[0].effect, 'ADDED')
  })

  await t.test('a ban works at the next call', async () => {
    const a = await h.account('A-One')
    assert.equal((await admin.auth.admin.updateUserById(a.user.id, { ban_duration: '24h' })).error, null)
    await h.fails(a.session, 'get_blueprint_state_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
  })

  await t.test('an asset token, a changed token and no token are no session', async () => {
    const a = await h.account('A-One')
    const [head, body, signature] = a.session.token.split('.')
    const forged = Buffer.from(JSON.stringify({ ...claims(a.session.token), sub: crypto.randomUUID() })).toString('base64url')
    for (const token of [randomBytes(32).toString('base64url'), `${head}.${forged}.${signature}`, `${head}.${body}.x`]) {
      for (const [name, params] of [['get_blueprint_state_v1', v1], ['prepare_blueprint_sync_v1', v1],
        ['commit_blueprint_import_v1', acquisition('bp1_' + '0'.repeat(32), a.players[0])]]) {
        assert.equal((await post(`/rest/v1/rpc/${name}`, params, token)).status, 401, name)
      }
    }
    assert.equal((await h.counts(a.user)).states, 0)
  })
})

test('desktop sign-in with OAuth 2.1 and PKCE', async t => {
  const register = async (name, uris) => {
    const { data, error } = await admin.auth.admin.oauth.createClient({
      client_name: name, redirect_uris: uris, client_type: 'public', token_endpoint_auth_method: 'none' })
    assert.equal(error, null, error?.message)
    assert.equal(data.client_secret ?? null, null, 'a public client has no secret')
    return data.client_id
  }
  const pkce = () => {
    const verifier = randomBytes(32).toString('base64url')
    return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
  }
  const authorize = async (clientId, { challenge, uri = callback, method = 'S256', scope = 'email', state = 'state-1' }) => {
    const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: uri, scope, state })
    if (challenge) { query.set('code_challenge', challenge); query.set('code_challenge_method', method) }
    const response = await fetch(`${stack.url}/auth/v1/oauth/authorize?${query}`, { redirect: 'manual', headers: { apikey: stack.anonKey } })
    const location = response.headers.get('location')
    return { status: response.status, location, id: location && new URL(location).searchParams.get('authorization_id') }
  }
  const token = async params => {
    const response = await fetch(`${stack.url}/auth/v1/oauth/token`, {
      method: 'POST', headers: { apikey: stack.anonKey, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
    })
    return { status: response.status, body: await response.json() }
  }
  const exchange = (clientId, code, verifier, uri = callback) =>
    token({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: uri })
  const renew = refresh => token({ grant_type: 'refresh_token', client_id: desktopClient, refresh_token: refresh })
  /** The whole way a desktop client takes; `web` is the signed-in browser. */
  const signIn = async (web, clientId) => {
    const { verifier, challenge } = pkce()
    const { id } = await authorize(clientId, { challenge })
    const details = await web.supabase.auth.oauth.getAuthorizationDetails(id)
    assert.equal(details.error, null, details.error?.message)
    let target = details.data.redirect_url
    if (!target) {
      const approved = await web.supabase.auth.oauth.approveAuthorization(id, { skipBrowserRedirect: true })
      assert.equal(approved.error, null, approved.error?.message)
      target = approved.data.redirect_url
    }
    const back = new URL(target)
    assert.equal(back.origin + back.pathname, callback)
    assert.equal(back.searchParams.get('state'), 'state-1')
    const { status, body } = await exchange(clientId, back.searchParams.get('code'), verifier)
    assert.equal(status, 200, JSON.stringify(body))
    return { token: body.access_token, refresh: body.refresh_token, code: back.searchParams.get('code'), verifier, details: details.data }
  }

  const desktopClient = await register('VECTOR Desktop', desktopCallbacks)
  const otherClient = await register('Other', [callback])

  await t.test('without the server setting no OAuth client is accepted', async () => {
    const a = await h.account('A-One')
    const desktop = await signIn(a.session, desktopClient)
    await h.fails(desktop, 'get_blueprint_state_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
  })
  await stack.sql('INSERT INTO private.blueprint_desktop_client (client_id) VALUES ($1)', [desktopClient])

  await t.test('sign-in, own players, automatic acquisition, renewal', async () => {
    const a = await h.account('A-One', 'A-Two')
    const desktop = await signIn(a.session, desktopClient)
    assert.equal(desktop.details.client.name, 'VECTOR Desktop')
    assert.equal(claims(desktop.token).client_id, desktopClient)
    assert.deepEqual((await h.state(desktop)).players.map(p => p.game_account_id), a.players)
    assert.equal((await h.commit(desktop, a.players[0])).results[0].effect, 'ADDED')

    await h.revoke(a.session, a.players[0])
    await h.fails(desktop, 'commit_blueprint_import_v1', acquisition(await h.pin(desktop), a.players[0]), 'LINK_REVOKED')
    assert.equal((await h.commit(desktop, a.players[1])).results[0].effect, 'ADDED')

    for (const [name, params] of [
      ['create_player_v1', { ...v1, p_operation_id: uuid7(), p_handle: 'x' }],
      ['set_blueprint_state_v1', await h.set(a.session, a.players[1], await h.blueprint('X'), 'REMOVED_BY_USER')],
    ]) await h.fails(desktop, name, params, 'AUTH_REQUIRED')

    const { status, body } = await renew(desktop.refresh)
    assert.equal(status, 200, JSON.stringify(body))
    assert.equal(claims(body.access_token).session_id, claims(desktop.token).session_id)
    await h.state({ token: body.access_token })
  })

  await t.test('another registered client gets no access to this contract', async () => {
    const a = await h.account('A-One')
    await h.fails(await signIn(a.session, otherClient), 'get_blueprint_state_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
  })

  await t.test('web and desktop end separately; withdrawing the consent ends the desktop', async () => {
    const a = await h.account('A-One')
    const web2 = await d.login(a.user)
    const desktop = await signIn(a.session, desktopClient)
    await d.logout(a.session)
    await h.state(desktop)

    const second = await signIn(web2, desktopClient)
    assert.equal((await post('/auth/v1/logout?scope=local', {}, second.token)).status, 403, 'refused by Supabase Auth')
    await h.ok(second, 'end_desktop_session_v1', v1)
    assert.notEqual((await renew(second.refresh)).status, 200)
    await h.fails(second, 'get_blueprint_state_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
    await h.state(desktop)
    await h.state(web2)

    const grants = await web2.supabase.auth.oauth.listGrants()
    assert.deepEqual(grants.data.map(g => g.client.id), [desktopClient])
    assert.equal((await web2.supabase.auth.oauth.revokeGrant({ clientId: desktopClient })).error, null)
    await h.fails(desktop, 'get_blueprint_state_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
    await h.state(web2)

    const third = await signIn(web2, desktopClient)
    await web2.supabase.auth.signOut({ scope: 'global' })
    await h.fails(third, 'get_blueprint_state_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
  })

  await t.test('only the exact registered address, S256 and the right verifier work', async () => {
    const a = await h.account('A-One')
    const { verifier, challenge } = pkce()
    for (const uri of ['http://127.0.0.1:8942/oauth/callback', 'http://127.0.0.1:8954/oauth/callback',
      'http://localhost:8950/oauth/callback', 'http://[::1]:8950/oauth/callback', 'http://127.0.0.1:8950/auth/callback', `${callback}/`, `${callback}?x=1`, 'https://example.invalid/oauth/callback']) {
      const r = await authorize(desktopClient, { challenge, uri })
      assert.equal(r.id ?? null, null, `${uri} must not be accepted`)
      assert.ok(!r.location || !r.location.startsWith(uri), 'and never be a redirect target')
    }
    for (const uri of desktopCallbacks) assert.ok((await authorize(desktopClient, { challenge, uri })).id, uri)
    assert.equal((await authorize(desktopClient, {})).id ?? null, null, 'no challenge')
    const { id } = await authorize(desktopClient, { challenge })
    await a.session.supabase.auth.oauth.getAuthorizationDetails(id) // binds the request to this user
    const approved = await a.session.supabase.auth.oauth.approveAuthorization(id, { skipBrowserRedirect: true })
    const code = new URL(approved.data.redirect_url).searchParams.get('code')
    assert.notEqual((await exchange(desktopClient, code, pkce().verifier)).status, 200, 'wrong verifier')
    assert.notEqual((await exchange(otherClient, code, verifier)).status, 200, 'other client')
  })

  await t.test('a code works once', async () => {
    const a = await h.account('A-One')
    const desktop = await signIn(a.session, desktopClient)
    assert.notEqual((await exchange(desktopClient, desktop.code, desktop.verifier)).status, 200)
  })

  await t.test('declining gives no code; a request belongs to the user who opened it', async () => {
    const a = await h.account('A-One')
    const b = await h.account('B-One')
    const { challenge } = pkce()
    const { id } = await authorize(desktopClient, { challenge })
    assert.equal((await a.session.supabase.auth.oauth.getAuthorizationDetails(id)).error, null)
    assert.notEqual((await b.session.supabase.auth.oauth.approveAuthorization(id, { skipBrowserRedirect: true })).error, null)
    const denied = await a.session.supabase.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: true })
    const back = new URL(denied.data.redirect_url)
    assert.deepEqual([back.searchParams.get('error'), back.searchParams.get('code')], ['access_denied', null])
    assert.notEqual((await a.session.supabase.auth.oauth.approveAuthorization(id, { skipBrowserRedirect: true })).error, null)
  })

  await t.test('the desktop token cannot manage the account and sees no blueprint table', async () => {
    const a = await h.account('A-One')
    const desktop = await signIn(a.session, desktopClient)
    const headers = { apikey: stack.anonKey, authorization: `Bearer ${desktop.token}`, 'content-type': 'application/json' }
    for (const [method, path, body] of [['PUT', '/user', '{"password":"changed-by-desktop"}'], ['GET', '/user/oauth/grants'],
      ['POST', '/logout?scope=global', '{}']]) {
      assert.equal((await fetch(`${stack.url}/auth/v1${path}`, { method, headers, body })).status, 403, path)
    }
    // It keeps the ordinary signed-in role for tables outside this contract.
    assert.equal(claims(desktop.token).role, 'authenticated')
    assert.equal((await d.select(desktop, 'game_accounts')).data.length, 1)
    assert.equal((await d.select(desktop, 'player_blueprint_states')).error.sqlstate, '42501')
  })
})

test('the switch from the previous version, live behind PostgREST', async t => {
  const old = await startStack({ previous: true })
  t.after(() => old.stop())
  const server = createClient(old.url, old.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
  const { data: { user } } = await server.auth.admin.createUser({ email: 'old@example.invalid', password, email_confirm: true })
  await old.sql('INSERT INTO public.profiles (id, nickname) VALUES ($1, $2)', [user.id, 'Synth-Old'])
  const web = createClient(old.url, old.anonKey, { auth: { persistSession: false, autoRefreshToken: false } })
  assert.equal((await web.auth.signInWithPassword({ email: 'old@example.invalid', password })).error, null)
  const blueprints = await old.sql('SELECT id FROM public.blueprints')
  const [x, y] = blueprints.map(b => b.id)
  const mark = id => web.rpc('mark_blueprint_owned', { p_blueprint_id: id })
  const read = () => web.from('user_blueprint_ownership').select('blueprint_id')
  assert.equal((await mark(x)).error, null)
  assert.equal((await read()).data.length, 1)

  // A previous write is still open: the switch gives up and leaves everything as it was.
  const writing = await old.transaction(
    `INSERT INTO public.user_blueprint_ownership (user_id, blueprint_id, provenance) VALUES ($1, $2, 'MANUAL')`, [user.id, y])
  await assert.rejects(old.migrate(syncMigration), /lock timeout/)
  await writing.end('COMMIT')
  assert.equal((await read()).data.length, 2)
  assert.ok((await web.rpc('get_blueprint_state_v1', v1)).error)

  // The previous web writes all the time while the switch runs. Whatever it was
  // told is true: confirmed writes are in the previous rows, later ones refused.
  let running = true, confirmed = 2
  const answers = []
  const busy = (async () => {
    while (running) {
      const { error } = await web.rpc(confirmed === 2 ? 'unmark_blueprint_owned' : 'mark_blueprint_owned', { p_blueprint_id: y })
      if (!error) confirmed = confirmed === 2 ? 1 : 2
      answers.push(error?.message ?? 'ok')
    }
  })()
  await new Promise(r => setTimeout(r, 200))
  await old.migrate(syncMigration)
  await new Promise(r => setTimeout(r, 200))
  running = false
  await busy
  const rows = async () => (await old.sql('SELECT blueprint_id FROM public.user_blueprint_ownership')).length
  assert.equal(await rows(), confirmed)
  const firstRefusal = answers.findIndex(a => a !== 'ok')
  assert.ok(firstRefusal > 0)
  assert.deepEqual([...new Set(answers.slice(firstRefusal))], ['CLIENT_UPGRADE_REQUIRED'])
  assert.equal((await read()).error.code, '42501')

  // PostgREST learns the new functions without a restart; the new state is empty.
  await new Promise(r => setTimeout(r, 1000))
  const state = await web.rpc('get_blueprint_state_v1', v1)
  assert.deepEqual([state.error, state.data?.entries], [null, []])

  await old.migrate(syncRollback)
  assert.equal((await read()).data.length, confirmed)
  await old.migrate(syncMigration)
  await new Promise(r => setTimeout(r, 1000))
  const set = await web.rpc('set_blueprint_state_v1', { ...v1, p_operation_id: uuid7(), p_expected_revision: 0,
    p_target_game_account_id: 'UNASSIGNED', p_blueprint_id: x, p_state: 'OWNED', p_readd: false })
  assert.equal(set.error, null)
  await assert.rejects(old.migrate(syncRollback), /ROLLBACK_REFUSED: the new state is in use/)
  assert.equal((await web.rpc('get_blueprint_state_v1', v1)).data.entries.length, 1)
})
