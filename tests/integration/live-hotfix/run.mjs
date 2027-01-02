// Migration blueprints/007 on PostgreSQL, Supabase Auth and PostgREST: H1 to H6
// with real sign-ins over HTTP, and what only shows at the same time. The
// programs are those of ../blueprint-sync/README.md. The desktop is simulated.
// SCMDB_NEXT_DIR (see ../scmdb-publish/run.mjs) adds MONDE-01 in the real 5.0 LIVE.

import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { prepareContent } from '../../../scripts/scmdb-publish/prepare.mjs'
import { hotfixRollback, openRelease, publicationMigration, safeUpdateMigration } from '../../blueprint-sync-fixture.mjs'
import { helpers } from '../../blueprint-sync-scenarios.mjs'
import { catalog, HOTFIX, hotfixHelpers, importCatalog, LIVE, LIVE_5, MONDE, OTHER, scenarios } from '../../live-hotfix-scenarios.mjs'
import { httpDriver } from '../blueprint-sync/driver.mjs'
import { startStack } from '../blueprint-sync/stack.mjs'

const nextDir = process.env.SCMDB_NEXT_DIR
const stacks = []
after(() => Promise.all(stacks.map(s => s.stop())))

async function start(options) {
  const stack = await startStack(options)
  stacks.push(stack)
  const { d, admin } = httpDriver(stack)
  const h = helpers(d)
  return { stack, d, admin, h, x: hotfixHelpers(d, h) }
}
const pause = () => new Promise(r => setTimeout(r, 400))

test('LIVE and HOTFIX over HTTP, with 006 and 008', async t => {
  const { stack, d, h, x } = await start()
  await stack.migrate(publicationMigration + safeUpdateMigration)
  await importCatalog(d, LIVE_5, catalog)
  await openRelease(d.sql)
  for (const [name, run] of Object.entries(scenarios)) await t.test(name, () => run(d, h))

  await t.test('H3: LIVE and HOTFIX at the same time add one entry', async () => {
    const first = new Set()
    for (let i = 0; i < 10; i++) {
      const a = await h.account('A-One')
      const second = await d.desktop(a.session)
      const add = async (session, source) => {
        for (;;) {
          const r = await d.rpc(session, 'commit_blueprint_import_v1', await x.find(session, a.players[0], source))
          if (r.data) return r.data.results[0].result
          assert.equal(r.error.code, 'REVISION_CONFLICT')
        }
      }
      const jobs = [() => add(a.desktop, LIVE), () => add(second, HOTFIX)]
      const results = await Promise.all((i % 2 ? jobs : jobs.reverse()).map(job => job()))
      assert.deepEqual(results.sort(), ['ACCEPTED', 'NO_CHANGE'])
      const counts = await h.counts(a.user)
      assert.deepEqual([counts.states, counts.events], [1, 1])
      first.add((await x.entries(a.session, a.players[0]))[0].technical_source)
    }
    t.diagnostic(`first origin seen: ${[...first].join(', ')}`)
  })

  await t.test('H4: a correction of the same version that overtakes a waiting commit is noticed', async () => {
    const a = await h.account('A-One')
    const request = await x.find(a.desktop, a.players[0], HOTFIX)
    const change = await stack.transaction(`SELECT public.sync_scmdb_blueprint_catalog('SCMDB', 'LIVE', $1, 'synthetic', 'synthetic', 1, 1, 0, 0, 0, $2::jsonb, '[]'::jsonb)`,
      [LIVE_5, JSON.stringify(catalog.slice(1, 2))])
    const waiting = d.rpc(a.desktop, 'commit_blueprint_import_v1', request)
    await pause()
    await change.end('COMMIT')
    assert.equal((await waiting).error.code, 'CATALOG_MISMATCH')
    assert.equal((await h.counts(a.user)).states, 0)
    await importCatalog(d, LIVE_5, catalog)
  })

  await t.test('H4: a catalog row written directly at the same time: the commit sees it or was complete before', async () => {
    const review = `UPDATE public.scmdb_blueprint_catalog c SET review_state = 'REVIEW_REQUIRED', issues = '{CIG_DATA_ERROR}'
      FROM public.blueprints b WHERE b.id = c.blueprint_id AND b.source_guid = '${OTHER}'`
    // The change is first: the commit waits for it and books nothing.
    const a = await h.account('A-One')
    const request = await x.find(a.desktop, a.players[0], HOTFIX, OTHER)
    const change = await stack.transaction(review)
    const waiting = d.rpc(a.desktop, 'commit_blueprint_import_v1', request)
    await pause()
    await change.end('COMMIT')
    assert.equal((await waiting).error.code, 'CATALOG_MISMATCH')
    assert.equal((await h.counts(a.user)).states, 0)
    assert.equal((await x.book(a.desktop, a.players[0], HOTFIX, OTHER)).reason, 'UNKNOWN_BLUEPRINT')
    await importCatalog(d, LIVE_5, catalog)

    // The change is withdrawn: the commit goes on.
    const again = await x.find(a.desktop, a.players[0], HOTFIX, OTHER)
    const withdrawn = await stack.transaction(review)
    const second = d.rpc(a.desktop, 'commit_blueprint_import_v1', again)
    await pause()
    await withdrawn.end('ROLLBACK')
    assert.equal((await second).data.results[0].effect, 'ADDED')

    // The commit is first: the change waits for it, so the booking belongs to the old content.
    const b = await h.account('B-One')
    const find = await x.find(b.desktop, b.players[0], LIVE, OTHER)
    const hold = await stack.transaction('LOCK TABLE public.player_blueprint_states IN SHARE MODE', [])
    const third = d.rpc(b.desktop, 'commit_blueprint_import_v1', find)
    await pause()
    let changed = false
    const later = d.sql(review).then(() => { changed = true })
    await pause()
    assert.equal(changed, false)
    await hold.end('COMMIT')
    assert.equal((await third).data.results[0].effect, 'ADDED')
    await later
    assert.equal((await x.entries(b.session, b.players[0])).length, 1)
    await importCatalog(d, LIVE_5, catalog)
  })

  await t.test('H1: support that ends while a commit is on its way: nothing is booked, LIVE goes on', async () => {
    const a = await h.account('A-One')
    const request = await x.find(a.desktop, a.players[0], HOTFIX)
    const hold = await stack.transaction('SELECT 1 FROM public.blueprint_accounts WHERE user_id = $1 FOR UPDATE', [a.user.id])
    const waiting = d.rpc(a.desktop, 'commit_blueprint_import_v1', request)
    await pause()
    const back = stack.migrate(hotfixRollback)
    await pause()
    await hold.end('COMMIT')
    await back
    // Either the commit was first and is complete, or it found the new state and wrote nothing.
    const result = await waiting
    assert.equal((await h.counts(a.user)).states, result.data ? 1 : 0)
    t.diagnostic(`waiting commit: ${result.data ? 'booked before the way back' : result.error.code}`)
    const state = await h.state(a.desktop)
    assert.ok(!('supported_watcher_sources' in state))
    await x.refuse(a.desktop, await x.find(a.desktop, a.players[0], HOTFIX, catalog[1].source_guid), 'INVALID_INPUT', 'NONE')
    assert.equal((await x.book(a.desktop, a.players[0], LIVE, catalog[1].source_guid)).effect, 'ADDED')
  })
})

test('H1: a server without 007 over HTTP', async () => {
  const { h, x } = await start({ hotfix: false })
  const a = await h.account('A-One')
  assert.ok(!('supported_watcher_sources' in await h.state(a.desktop)))
  await x.refuse(a.desktop, await x.find(a.desktop, a.players[0], HOTFIX), 'INVALID_INPUT', 'NONE')
  assert.equal((await h.commit(a.desktop, a.players[0])).results[0].effect, 'ADDED')
})

test('H2 and H3 with MONDE-01 in the real 5.0 LIVE catalog', { skip: nextDir ? false : 'SCMDB_NEXT_DIR is not set' }, async () => {
  const { d, admin, h, x } = await start({ seedCatalog: false, publication: true })
  const revision = '1'.repeat(40)
  const { content } = await prepareContent({ sourceDir: nextDir, revision, history: [revision], committedAt: '2026-12-19T09:02:53Z' })
  assert.equal((await admin.rpc('sync_scmdb_blueprint_catalog', JSON.parse(content).catalog)).error, null)
  await openRelease(d.sql)
  const a = await h.account('TestPilotA', 'TestPilotB')
  assert.equal((await h.state(a.desktop)).catalog.dataset, LIVE_5)
  assert.equal((await x.book(a.desktop, a.players[0], HOTFIX)).effect, 'ADDED')
  for (const source of [LIVE, HOTFIX]) assert.equal((await x.book(a.desktop, a.players[0], source)).result, 'NO_CHANGE')
  const [entry, ...others] = await x.entries(a.session, a.players[0])
  assert.deepEqual([entry.source_guid, entry.technical_source, others.length], [MONDE, HOTFIX, 0])
  assert.deepEqual(await x.entries(a.session, a.players[1]), [])
  assert.deepEqual((({ states, events }) => [states, events])(await h.counts(a.user)), [1, 1])
})
