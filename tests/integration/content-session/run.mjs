// Migration blueprints/010 on PostgreSQL, Supabase Auth and PostgREST: CONTENT-02 with
// real sign-ins over HTTP, asked as the content worker asks. The programs are those of
// ../blueprint-sync/README.md. Worker and desktop are simulated.
// VECTOR_CONTENT_EXAMPLES=<file> writes the observed answers, without any token.

import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { after, test } from 'node:test'
import { contentSessionMigration, contentSessionRollback } from '../../blueprint-sync-fixture.mjs'
import { helpers } from '../../blueprint-sync-scenarios.mjs'
import { contentHelpers, NAME, scenarios, workerStatus } from '../../content-session-scenarios.mjs'
import { httpDriver } from '../blueprint-sync/driver.mjs'
import { startStack } from '../blueprint-sync/stack.mjs'

const stacks = []
const examples = []
after(async () => {
  await Promise.all(stacks.map(s => s.stop()))
  if (process.env.VECTOR_CONTENT_EXAMPLES) await writeFile(process.env.VECTOR_CONTENT_EXAMPLES, `${JSON.stringify(examples, null, 2)}\n`)
})

async function start(options) {
  const stack = await startStack(options)
  stacks.push(stack)
  const http = httpDriver(stack)
  const h = helpers(http.d)
  /** One question of the worker; `token` null sends no Authorization at all. */
  const ask = async (token, { body = '{}', path = `/rest/v1/rpc/${NAME}` } = {}) => {
    const response = await fetch(stack.url + path, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(20_000),
      headers: { apikey: stack.anonKey, 'content-type': 'application/json', accept: 'application/json', ...token && { authorization: `Bearer ${token}` } },
      body,
    })
    const text = await response.text()
    let json
    try { json = JSON.parse(text) } catch { /* no JSON */ }
    return { status: response.status, type: response.headers.get('content-type'), text, json, worker: workerStatus(response.status, json) }
  }
  /** Asks, compares and keeps the answer as an example. */
  const expect = async (name, token, [status, worker, code], options) => {
    const r = await ask(token, options)
    assert.deepEqual([r.status, r.worker, r.json?.code], [status, worker, code], `${name}: ${r.text}`)
    examples.push({ case: name, supabase: { status: r.status, content_type: r.type, body: r.json ?? r.text }, worker: r.worker })
    return r
  }
  return { stack, ...http, h, x: contentHelpers(http.d), ask, expect }
}

const until = async check => {
  for (let i = 0; ; i++) {
    try { return await check() } catch (error) { if (i > 50) throw error }
    await new Promise(r => setTimeout(r, 100))
  }
}

test('CONTENT-02 over HTTP', async t => {
  const { stack, d, h, x, claims, admin, ask, expect } = await start({ content: true })
  for (const [name, run] of Object.entries(scenarios)) await t.test(name, () => run(d, h))

  await t.test('the exact answers', async () => {
    const a = await h.account()
    const r = await expect('desktop session', a.desktop.token, [200, 200, undefined])
    assert.deepEqual([r.text, r.type], ['true', 'application/json; charset=utf-8'])
    await expect('web session', a.session.token, [403, 401, '42501'])
    await expect('other OAuth client', (await d.desktop(a.session, { foreign: true })).token, [403, 401, '42501'])
    await expect('no Authorization header', null, [401, 401, '42501'])
    await expect('publishable key as the token', stack.anonKey, [401, 401, '42501'])
    await expect('service key as the token', stack.serviceKey, [403, 503, '42501'])
  })

  await t.test('a token that is expired, changed, foreign or lacks the session', async () => {
    const [a, b] = [await h.account(), await h.account()]
    const own = claims(a.desktop.token)
    const now = Math.floor(Date.now() / 1000)
    assert.equal((await ask(stack.sign(own))).worker, 200, 'the signed copy itself is good')
    await expect('expired access token', stack.sign({ ...own, iat: now - 7200, exp: now - 3600 }), [401, 401, 'PGRST303'])
    const [head, body] = a.desktop.token.split('.')
    await expect('wrong signature or other environment', `${head}.${body}.${'A'.repeat(43)}`, [401, 401, 'PGRST301'])
    await expect('no JWT', 'synthetic-no-token', [401, 401, 'PGRST301'])
    const { session_id: _, ...without } = own
    await expect('token without session_id', stack.sign(without), [403, 401, '42501'])
    await expect('session of another account', stack.sign({ ...own, session_id: claims(b.desktop.token).session_id }), [403, 401, '42501'])
    assert.equal((await ask(stack.sign({ ...own, sub: b.user.id }))).worker, 401, 'the other way round')
  })

  await t.test('the way out between two requests, with the same token', async () => {
    const ends = {
      'desktop signs out': a => h.ok(a.desktop, 'end_desktop_session_v1', { p_contract_version: 1 }),
      'consent withdrawn in the web': async a => assert.equal((await a.session.supabase.auth.oauth.revokeGrant({ clientId: a.desktop.clientId })).error, null),
      'signed out on all devices': async a => assert.equal((await a.session.supabase.auth.signOut({ scope: 'global' })).error, null),
      'account banned': async a => assert.equal((await admin.auth.admin.updateUserById(a.user.id, { ban_duration: '24h' })).error, null),
      'account deleted': async a => assert.equal((await admin.auth.admin.deleteUser(a.user.id)).error, null),
      'account soft-deleted': async a => assert.equal((await admin.auth.admin.deleteUser(a.user.id, true)).error, null),
    }
    for (const [name, end] of Object.entries(ends)) {
      const a = await h.account()
      assert.equal((await ask(a.desktop.token)).worker, 200, name)
      await end(a)
      await expect(name, a.desktop.token, [403, 401, '42501'])
    }
  })

  await t.test('a renewed token works, and the request changes nothing', async () => {
    const a = await h.account()
    const rows = () => stack.sql('SELECT to_jsonb(s) AS s, s.xmin::text FROM auth.sessions s ORDER BY id')
    const before = await rows()
    for (let i = 0; i < 3; i++) await x.allowed(a.desktop)
    await x.refused(a.session)
    assert.deepEqual(await rows(), before, 'asking does not prolong a session')
    const renewed = await fetch(`${stack.url}/auth/v1/oauth/token`, {
      method: 'POST', headers: { apikey: stack.anonKey, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: a.desktop.clientId, refresh_token: a.desktop.refresh }),
    })
    assert.equal((await ask((await renewed.json()).access_token)).worker, 200)
  })

  await t.test('a request that names a user or session finds no function', async () => {
    const a = await h.account()
    for (const key of ['user_id', 'p_user_id', 'session_id', 'p_game_account_id']) {
      assert.equal((await ask(a.desktop.token, { body: JSON.stringify({ [key]: a.user.id }) })).worker, 503)
    }
    await expect('parameter in the body', a.desktop.token, [404, 503, 'PGRST202'], { body: '{"p_user_id":"00000000-0000-4000-8000-000000000000"}' })
  })

  await t.test('faults of the service never open the way', async () => {
    const a = await h.account()
    // Longer than the time limit of the database for a signed-in caller.
    await stack.sql(`ALTER ROLE authenticated SET statement_timeout = '300ms'`)
    await stack.sql(`NOTIFY pgrst, 'reload config'`)
    const lock = await stack.transaction('LOCK TABLE auth.sessions IN ACCESS EXCLUSIVE MODE')
    try {
      await until(async () => assert.equal((await ask(a.desktop.token)).json?.code, '57014'))
      await expect('time limit of the database', a.desktop.token, [500, 503, '57014'])
    } finally { await lock.end('ROLLBACK') }
    await stack.sql('ALTER ROLE authenticated RESET statement_timeout')

    await stack.sql(`REVOKE EXECUTE ON FUNCTION public.${NAME}() FROM authenticated`)
    await expect('right to call is missing', a.desktop.token, [403, 503, '42501'])
    await stack.sql(`GRANT EXECUTE ON FUNCTION public.${NAME}() TO authenticated`)
    assert.equal((await ask(a.desktop.token)).worker, 200)

    await stack.sql('ALTER ROLE authenticator NOLOGIN')
    await stack.sql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'authenticator'`)
    const down = await ask(a.desktop.token)
    assert.ok(down.status >= 500, down.text)
    assert.equal(down.worker, 503)
    examples.push({ case: 'database unreachable (local observation)', supabase: { status: down.status, content_type: down.type, body: down.json ?? down.text }, worker: down.worker })
    await stack.sql('ALTER ROLE authenticator LOGIN')
    await until(async () => assert.equal((await ask(a.desktop.token)).worker, 200))
  })
})

test('a server without 010 keeps the account way closed; 010 can come and go while it runs', async () => {
  const { stack, h, ask, expect } = await start({ index: true })
  const a = await h.account()
  await expect('server without 010', a.desktop.token, [404, 503, 'PGRST202'])
  await stack.migrate(contentSessionMigration)
  await until(async () => assert.equal((await ask(a.desktop.token)).worker, 200))
  await stack.migrate(contentSessionRollback)
  await until(async () => assert.equal((await ask(a.desktop.token)).status, 404))
  assert.equal((await ask(a.desktop.token)).worker, 503)
  await h.state(a.desktop)
})
