// Migration blueprints/010 in PGlite: who gets an answer, its check and its way back.
// The same scenarios run over HTTP in integration/content-session/run.mjs.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  contentSessionCheck, contentSessionMigration, contentSessionRollback, createSyncDriver, hotfixCheck, hotfixMigration, indexCheck,
  indexMigration, publicationMigration, safeUpdateCheck, safeUpdateMigration, syncMigration, syncRollback, withoutHotfix,
} from './blueprint-sync-fixture.mjs'
import { helpers } from './blueprint-sync-scenarios.mjs'
import { contentHelpers, NAME, scenarios, workerStatus } from './content-session-scenarios.mjs'

const before010 = [...withoutHotfix, publicationMigration, hotfixMigration, safeUpdateMigration, indexMigration]
const read = async (d, file) => (await d.db.exec(file)).find(r => r.rows.length).rows[0]
const functions = d => d.sql(`SELECT p.oid::regprocedure::text AS f, md5(p.prosrc) AS source, p.proacl::text AS rights
  FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace) ORDER BY 1`)

test('CONTENT-02 in the database', async t => {
  const d = await createSyncDriver([...before010, contentSessionMigration])
  const h = helpers(d)
  for (const [name, run] of Object.entries(scenarios)) await t.test(name, () => run(d, h))

  await t.test('the session of another account, no session and no valid session in the token', async () => {
    const x = contentHelpers(d)
    const [a, b] = [await h.account(), await h.account()]
    await x.refused({ userId: a.user.id, sessionId: b.desktop.sessionId }, 'session of b')
    await x.refused({ userId: b.user.id, sessionId: a.desktop.sessionId }, 'session of a')
    for (const sessionId of [undefined, null, '', 'x', crypto.randomUUID()]) await x.refused({ userId: a.user.id, sessionId }, String(sessionId))
    await x.refused({ sessionId: a.desktop.sessionId }, 'no user')
    await x.allowed(a.desktop)
  })

  await t.test('only signed-in callers may call it', async () => {
    const { error } = await d.rpc(null, NAME)
    assert.deepEqual([error.sqlstate, error.code], ['42501', `permission denied for function ${NAME}`])
    assert.equal((await d.serverRpc(NAME, {})).error.sqlstate, '42501')
  })

  await t.test('it works in a read-only transaction', async () => {
    const a = await h.account()
    const answer = await d.db.transaction(async tx => {
      await tx.exec('SET TRANSACTION READ ONLY')
      await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: a.user.id, session_id: a.desktop.sessionId })])
      await tx.exec('SET LOCAL ROLE authenticated')
      return (await tx.query(`SELECT public.${NAME}() AS r`)).rows[0].r
    })
    assert.equal(answer, true)
  })
})

test('010 adds one function and nothing else; its way back leaves nothing', async () => {
  const d = await createSyncDriver(before010)
  const before = await functions(d)
  assert.equal((await read(d, contentSessionCheck)).state, 'BEFORE_010')
  await assert.rejects(d.db.exec(contentSessionRollback), /CONTENT_SESSION_ROLLBACK_REFUSED/)
  await d.db.exec('ROLLBACK')
  for (let round = 0; round < 2; round++) {
    await d.db.exec(contentSessionMigration)
    const after = await functions(d)
    assert.deepEqual(after.filter(f => !before.some(b => b.f === f.f)).map(f => f.f), [`${NAME}()`])
    assert.deepEqual(after.filter(f => f.f !== `${NAME}()`), before)
    for (const [check, expected] of [[contentSessionCheck, 'AFTER_010'], [indexCheck, 'AFTER_009'], [safeUpdateCheck, 'AFTER_008'], [hotfixCheck, 'AFTER_007']]) {
      assert.equal((await read(d, check)).state, expected)
    }
    await assert.rejects(d.db.exec(contentSessionMigration), /CONTENT_SESSION_ALREADY_APPLIED/)
    await d.db.exec('ROLLBACK')
    await d.db.exec(contentSessionRollback)
    assert.deepEqual(await functions(d), before)
    assert.equal((await read(d, contentSessionCheck)).state, 'BEFORE_010')
  }
})

test('the check of 010 notices other rights, another text and a changed chain', async () => {
  const d = await createSyncDriver([...before010, contentSessionMigration])
  const f = `public.${NAME}()`
  for (const change of [`GRANT EXECUTE ON FUNCTION ${f} TO anon`, `GRANT EXECUTE ON FUNCTION ${f} TO PUBLIC`,
    `REVOKE EXECUTE ON FUNCTION ${f} FROM authenticated`, `ALTER FUNCTION ${f} SECURITY INVOKER`, `ALTER FUNCTION ${f} VOLATILE`,
    `CREATE OR REPLACE FUNCTION ${f} RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS 'SELECT true'`,
    `CREATE FUNCTION public.${NAME}(p jsonb) RETURNS boolean LANGUAGE sql AS 'SELECT true'`,
    `CREATE OR REPLACE FUNCTION private.blueprint_session_valid(p_user uuid, p_session uuid, p_web_only boolean) RETURNS boolean
       LANGUAGE sql STABLE SET search_path = '' AS 'SELECT true'`]) {
    await d.db.exec(`BEGIN; ${change};`)
    assert.equal((await read(d, contentSessionCheck.replace(/^BEGIN.*$/m, '').replace(/^ROLLBACK;$/m, ''))).state, 'UNCLEAR', change)
    await d.db.exec('ROLLBACK')
  }
})

test('010 needs only 002; without it, it stops', async () => {
  const d = await createSyncDriver([syncMigration, contentSessionMigration])
  const user = await d.createUser('only_002')
  await contentHelpers(d).allowed(await d.desktop(await d.login(user)))
  // 002 cannot be taken away from under it.
  await assert.rejects(d.db.exec(syncRollback), /BLUEPRINT_SYNC_ROLLBACK_REFUSED/)
  await d.db.exec('ROLLBACK')

  await d.db.exec(contentSessionRollback)
  await d.db.exec('ALTER FUNCTION private.blueprint_desktop_actor() RENAME TO other_name')
  await assert.rejects(d.db.exec(contentSessionMigration), /CONTENT_SESSION_PRECONDITION_FAILED: missing private\.blueprint_desktop_actor/)
})

test('the worker delivers for exactly one answer', () => {
  assert.equal(workerStatus(200, true), 200)
  for (const body of [undefined, null, false, 'true', 1, {}, [true], { code: '42501', message: 'AUTH_REQUIRED' }]) assert.equal(workerStatus(200, body), 503)
  for (const status of [201, 204, 206, 301, 304, 400, 404, 429, 500, 503]) assert.equal(workerStatus(status, true), 503)
  assert.equal(workerStatus(403, { code: '42501', message: `permission denied for function ${NAME}` }), 503)
  assert.equal(workerStatus(401, { message: 'Invalid API key' }), 503)
})
