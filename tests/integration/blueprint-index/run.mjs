// Migration blueprints/009 on PostgreSQL, Supabase Auth and PostgREST: GUID-01 with
// real sign-ins over HTTP, and what only shows there. The programs are those of
// ../blueprint-sync/README.md. The desktop is simulated. SCMDB_NEXT_DIR (see
// ../scmdb-publish/run.mjs) adds MONDE-01 in a complete 5.0 LIVE catalog.

import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { prepareContent } from '../../../scripts/scmdb-publish/prepare.mjs'
import { indexHash, indexHelpers, scenarios, SERVER } from '../../blueprint-index-scenarios.mjs'
import { indexMigration, indexRollback, openRelease } from '../../blueprint-sync-fixture.mjs'
import { helpers } from '../../blueprint-sync-scenarios.mjs'
import { catalog, HOTFIX, importCatalog, LIVE, LIVE_5, MONDE } from '../../live-hotfix-scenarios.mjs'
import { httpDriver } from '../blueprint-sync/driver.mjs'
import { startStack } from '../blueprint-sync/stack.mjs'

const nextDir = process.env.SCMDB_NEXT_DIR
const v1 = { p_contract_version: 1 }
const stacks = []
after(() => Promise.all(stacks.map(s => s.stop())))

async function start(options) {
  const stack = await startStack(options)
  stacks.push(stack)
  const { d } = httpDriver(stack)
  const h = helpers(d)
  return { stack, d, h, x: indexHelpers(d, h) }
}

test('GUID-01 over HTTP', async t => {
  const { stack, d, h, x } = await start({ index: true })
  t.diagnostic(`safeupdate in the sessions of PostgREST: ${stack.safeUpdate}`)
  await importCatalog(d, SERVER, catalog)
  await openRelease(d.sql)
  for (const [name, run] of Object.entries(scenarios)) await t.test(name, () => run(d, h))

  await t.test('no sign-in and another OAuth client get no index', async () => {
    const a = await h.account('A-One')
    await h.fails(await d.desktop(a.session, { foreign: true }), 'get_blueprint_index_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
    const { error } = await d.rpc(null, 'get_blueprint_index_v1', v1)
    assert.deepEqual([error.status, error.sqlstate], [401, '42501'])
  })

  await t.test('while the catalog is replaced, every answer is one complete version', async () => {
    const a = await h.account('A-One')
    const versions = { [SERVER]: catalog, '5.0.1-live.1': catalog.slice(0, 2), '5.0.2-live.1': catalog.slice(1) }
    let running = true
    const seen = new Set()
    const readers = Array.from({ length: 4 }, async () => {
      while (running) {
        const index = await x.index(a.desktop)
        assert.equal(index.sha256, indexHash(index))
        assert.deepEqual(index.entries.map(e => e.source_guid), versions[index.dataset].map(e => e.source_guid).sort())
        seen.add(index.dataset)
      }
    })
    try {
      for (let i = 0; i < 6; i++) for (const [version, rows] of Object.entries(versions)) await importCatalog(d, version, rows)
    } finally {
      running = false
      await Promise.all(readers)
      await importCatalog(d, SERVER, catalog)
      await openRelease(d.sql)
    }
    assert.equal(seen.size, 3)
  })
})

test('GUID-01/4: a server without 009 says so and books as before; 009 can come and go while it runs', async () => {
  const { stack, d, h, x } = await start({ publication: true })
  await importCatalog(d, SERVER, catalog)
  await openRelease(d.sql)
  const a = await h.account('A-One')
  const missing = async () => {
    const { error } = await d.rpc(a.desktop, 'get_blueprint_index_v1', v1)
    assert.deepEqual([error.status, error.sqlstate], [404, 'PGRST202'])
  }
  const until = async check => {
    for (let i = 0; ; i++) {
      try { return await check() } catch (error) { if (i > 50) throw error }
      await new Promise(r => setTimeout(r, 100))
    }
  }
  await missing()
  await stack.migrate(indexMigration)
  assert.equal((await until(() => x.index(a.desktop))).count, 3)
  await stack.migrate(indexRollback)
  await until(missing)
  assert.equal((await x.book(a.desktop, a.players[0], LIVE)).effect, 'ADDED')
})

test('MONDE-01 in a complete 5.0 LIVE catalog', { skip: nextDir ? false : 'SCMDB_NEXT_DIR is not set' }, async t => {
  const { stack, d, h, x } = await start({ seedCatalog: false, index: true })
  const revision = '1'.repeat(40)
  const { content } = await prepareContent({ sourceDir: nextDir, revision, history: [revision], committedAt: '2026-12-19T09:02:53Z' })
  // The real rows of the version in the folder; only the name of the version is that of the server in GUID-01.
  const next = JSON.parse(content)
  next.catalog.p_version = SERVER
  await d.sql('SELECT private.scmdb_activate($1::jsonb)', [JSON.stringify(next)])
  await openRelease(d.sql)
  const a = await h.account('TestPilotA', 'TestPilotB')
  const fabricator = async () => (await d.select(a.session, 'scmdb_fabricator_sources')).data
  const before = await fabricator()
  assert.equal(before.length, 1)

  const started = performance.now()
  const index = await x.index(a.desktop)
  t.diagnostic(`${index.count} entries, ${Buffer.byteLength(JSON.stringify(index))} bytes, ${Math.round(performance.now() - started)} ms`)
  assert.deepEqual([index.dataset, index.count, index.entries.length], [SERVER, next.catalog.p_blueprint_total, next.catalog.p_blueprint_total])
  assert.equal(index.sha256, indexHash(index))
  const small = await x.index(a.desktop, index.catalog_revision)
  t.diagnostic(`unchanged: ${Buffer.byteLength(JSON.stringify(small))} bytes`)
  // Why there is a function: the table itself is cut at the row limit, without an error.
  assert.equal((await d.select(a.session, 'scmdb_blueprint_catalog')).data.length, 1000)

  const monde = index.entries.filter(e => e.product_name === 'Monde Legs Delta Camo')
  assert.deepEqual(monde.map(e => [e.source_guid, e.review_state]), [[MONDE, 'VALID']])
  assert.notEqual(index.dataset, LIVE_5)
  assert.equal((await x.book(a.desktop, a.players[0], HOTFIX)).effect, 'ADDED')
  for (const source of [LIVE, HOTFIX]) assert.equal((await x.book(a.desktop, a.players[0], source)).result, 'NO_CHANGE')
  assert.deepEqual((({ states, events }) => [states, events])(await h.counts(a.user)), [1, 1])
  assert.deepEqual(await fabricator(), before)
  assert.equal(stack.safeUpdate, Boolean(process.env.VECTOR_PG_IMAGE))
})
