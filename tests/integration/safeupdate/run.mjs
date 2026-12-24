// Migration blueprints/008 where the fault appeared: PostgreSQL 17 of the hosted
// image, PostgREST signing in as `authenticator`, safeupdate loaded into its
// sessions. Needs VECTOR_PG_IMAGE (../blueprint-sync/README.md). First the fault
// with 006 and 007, then the same calls with 008. The data is synthetic; the
// blueprints are a small part of the mirror.

import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createClient } from '../../../scripts/scmdb-publish/publish.mjs'
import {
  hotfixMigration, hotfixRollback, openRelease, publicationMigration, publicationRollback, safeUpdateCheck, safeUpdateMigration, safeUpdateRollback,
} from '../../blueprint-sync-fixture.mjs'
import { helpers } from '../../blueprint-sync-scenarios.mjs'
import { HOTFIX, hotfixHelpers, LIVE } from '../../live-hotfix-scenarios.mjs'
import { direct, extra, footprint, restore, run, setToken, state, status, token } from '../../scmdb-publication-scenarios.mjs'
import { httpDriver } from '../blueprint-sync/driver.mjs'
import { startStack } from '../blueprint-sync/stack.mjs'

const skip = process.env.VECTOR_PG_IMAGE ? false : 'VECTOR_PG_IMAGE is not set'
const stacks = []
after(() => Promise.all(stacks.map(s => s.stop())))

const OLD = '4.10.3-live.13220821'
const NEW = '5.0.0-live.13468618'
const [MINE, NEXT] = extra
// 004 counts the end of the old active dataset and the beginning of the new one.
const SWITCH = 2
const refused21000 = /(UPDATE|DELETE) requires a WHERE clause/

test('publication, way back and release with safeupdate', { skip }, async t => {
  const stack = await startStack({ seedCatalog: false })
  stacks.push(stack)
  const { d, admin } = httpDriver(stack)
  const h = helpers(d)
  const y = hotfixHelpers(d, h)
  const lines = []
  const x = { stack, d, sql: d.sql, h, rpc: (name, args, key = token) => createClient({ url: stack.url, key: stack.anonKey, token: key ?? '' })(name, args) }
  const one = async (text, params) => (await d.sql(text, params))[0]
  const importByHand = source => stack.migrate(`SELECT public.sync_scmdb_blueprint_catalog(${
    Object.entries(JSON.parse(source.content).catalog).map(([k, v]) =>
      `${k} => '${(typeof v === 'object' ? JSON.stringify(v) : String(v)).replaceAll("'", "''")}'`).join(', ')});`)
  const generation = async () => (await one('SELECT generation::int AS n FROM private.blueprint_release_counter')).n
  const documents = () => d.sql(`SELECT d.version, d.status, f.blueprint_document ->> 'version' AS blueprints, f.item_document ->> 'version' AS items
    FROM public.scmdb_fabricator_sources f JOIN public.scmdb_blueprint_datasets d ON d.id = f.dataset_id`)
  const contents = async () => new Map((await d.sql('SELECT dataset_id, content_id FROM private.blueprint_catalog_contents')).map(r => [r.dataset_id, r.content_id]))
  const identities = async () => JSON.stringify(await d.sql('SELECT id, source_guid FROM public.blueprints ORDER BY id'))
  const holdings = async () => JSON.stringify([await d.sql('SELECT s::text FROM public.player_blueprint_states s ORDER BY 1'),
    await d.sql('SELECT e::text FROM public.blueprint_events e ORDER BY 1'), await d.sql('SELECT o::text FROM public.blueprint_operations o ORDER BY 1')])
  const rights = async () => JSON.stringify(await d.sql(`SELECT
    (SELECT json_agg(p.oid::regprocedure::text || p.proowner || p.prosecdef || coalesce(p.proacl::text, '') ORDER BY p.oid::regprocedure::text)
      FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace)) AS functions,
    (SELECT json_agg(c.oid::regclass::text || c.relowner || c.relrowsecurity || coalesce(c.relacl::text, '') ORDER BY c.oid::regclass::text)
      FROM pg_class c WHERE c.relnamespace IN ('public'::regnamespace, 'private'::regnamespace) AND c.relkind = 'r' AND c.relname <> 'blueprint_before_008') AS tables,
    (SELECT json_agg(r::text ORDER BY r.rolname) FROM (SELECT rolname, rolsuper, rolbypassrls, rolconfig FROM pg_roles) r) AS roles`))
  const check = async () => (await stack.migrate(safeUpdateCheck)).split('|')[0].trim()
  const known = async () => {
    for (let i = 0; ; i++) {
      try { return await status(x) } catch (error) { if (i > 50) throw error }
      await new Promise(r => setTimeout(r, 100))
    }
  }

  // As on DEVELOP: 4.10.3 was imported by hand, then 006 and 007 were applied. An account with holdings and waiting finds.
  await importByHand(state(OLD))
  await stack.migrate(publicationMigration)
  await d.sql(setToken)
  await openRelease(d.sql)
  const a = await h.account('A-One')
  assert.equal((await y.book(a.desktop, a.players[0], HOTFIX, MINE)).effect, 'ADDED')
  const waiting = await Promise.all([LIVE, HOTFIX].map(source => y.find(a.desktop, a.players[0], source, NEXT)))
  const start = { ids: await identities(), holdings: await holdings(), rights: await rights() }
  const source = state(NEW)
  assert.equal((await known()).version, OLD)

  /** The statements that are not on the way of a normal publication, each alone. Everything is taken back. */
  const others = {
    'documents of the version before': `SELECT private.scmdb_activate(private.scmdb_content(id)) FROM public.scmdb_blueprint_datasets WHERE status = 'ACTIVE'`,
    'another GUID': `UPDATE public.blueprints SET source_guid = 'abcdef01-0000-4000-8000-0000000000a9' WHERE source_guid = '${NEXT}'`,
    TRUNCATE: 'TRUNCATE public.scmdb_blueprint_catalog CASCADE',
    'open a release': `SELECT private.blueprint_window_open('${OLD}', now() + interval '1 hour', 'test')`,
    'close a release': 'SELECT private.blueprint_window_close()',
    'withdraw the token': `SELECT private.scmdb_publisher_set('DEVELOP', NULL)`,
    'another active dataset': `SET ROLE service_role; UPDATE public.scmdb_blueprint_datasets SET status = 'SUPERSEDED' WHERE status = 'ACTIVE'`,
  }

  await t.test('safeupdate is really there: before 008 the publication ends with 21000 and changes nothing', async () => {
    assert.equal((await one(`SELECT rolconfig::text AS c FROM pg_roles WHERE rolname = 'authenticator'`)).c, '{session_preload_libraries=safeupdate}')
    assert.equal(await check(), 'BEFORE_008')
    const before = await footprint(x)
    await assert.rejects(run(x, source), /^Error: publish_scmdb_live_v1: 21000$/)
    assert.equal(await footprint(x), before)
    assert.equal((await admin.rpc('sync_scmdb_blueprint_catalog', JSON.parse(source.content).catalog)).error.code, '21000', 'the direct import as well')
    for (const [name, text] of Object.entries(others)) await assert.rejects(stack.guarded(`BEGIN; ${text}; ROLLBACK;`), refused21000, name)
    assert.deepEqual([await identities(), await holdings()], [start.ids, start.holdings])
  })

  await t.test('008 changes no right and no data, and safeupdate stays', async () => {
    const before = await footprint(x)
    await stack.migrate(safeUpdateMigration)
    assert.equal(await check(), 'AFTER_008')
    assert.deepEqual([await footprint(x), await rights(), await identities(), await holdings()], [before, start.rights, start.ids, start.holdings])
    for (const [name, text] of Object.entries(others)) await stack.guarded(`BEGIN; ${text}; ROLLBACK;`).catch(e => assert.fail(`${name}: ${e.message}`))
    await assert.rejects(stack.guarded('BEGIN; UPDATE public.blueprints SET first_seen_at = now(); ROLLBACK;'), refused21000)
  })

  await t.test('4.10.3 to 5.0: read back, the counter rises, the release ends, holdings and ids stay', async () => {
    const counter = await generation()
    const result = await run(x, source, { report: l => lines.push(l) })
    assert.deepEqual([result.result, result.version], ['PUBLISHED', NEW], lines.join('\n'))
    assert.ok(lines.includes(`PUBLISHED: ${NEW}, read back and equal`))
    assert.deepEqual(await documents(), [{ version: NEW, status: 'ACTIVE', blueprints: NEW, items: NEW }])
    assert.equal(await generation(), counter + SWITCH)
    assert.deepEqual([await identities(), await holdings()], [start.ids, start.holdings])
    assert.equal((await h.state(a.session)).acquisition_window, null)
    for (const request of waiting) await y.refuse(a.desktop, request, 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')
    for (const s of [LIVE, HOTFIX]) await y.refuse(a.desktop, await y.find(a.desktop, a.players[0], s, NEXT), 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')
    assert.equal(await holdings(), start.holdings)
  })

  await t.test('the same again writes nothing', async () => {
    const [print, counter] = [await footprint(x), await generation()]
    assert.equal((await run(x, source)).result, 'UNCHANGED')
    assert.deepEqual([await footprint(x), await generation()], [print, counter])
  })

  await t.test('back to 4.10.3, which has no documents, and 5.0 again', async () => {
    const counter = await generation()
    await restore(x, await status(x))
    assert.deepEqual([(await status(x)).version, await documents(), await generation()], [OLD, [], counter + SWITCH])
    assert.equal((await h.state(a.session)).acquisition_window?.status ?? 'NONE', 'REVOKED', 'the way back opens no release')
    await assert.rejects(run(x, source), /SCMDB_PUBLISH_RESTORED_BEFORE/)
    assert.equal((await run(x, source, { retryRestored: true })).result, 'PUBLISHED')
    assert.deepEqual([(await documents()).length, await generation()], [1, counter + 2 * SWITCH])
    assert.deepEqual([await identities(), await holdings()], [start.ids, start.holdings])
  })

  await t.test('documents of a version that a direct import replaced do not stay', async () => {
    const between = state('5.0.1-live.13500000')
    assert.equal((await admin.rpc('sync_scmdb_blueprint_catalog', JSON.parse(between.content).catalog)).error, null)
    assert.deepEqual((await documents()).map(r => [r.version, r.status !== 'ACTIVE']), [[NEW, true]])
    const next = await direct(x, state('5.0.2-live.13600000'))
    assert.deepEqual((await documents()).map(r => r.version), ['5.0.2-live.13600000'])
    await restore(x, next)
    assert.deepEqual([(await status(x)).version, await documents()], ['5.0.1-live.13500000', []])
  })

  await t.test('release and pins: open, another GUID, a direct change, close', async () => {
    const version = '5.0.1-live.13500000'
    const counter = await generation()
    const open = () => stack.guarded(`SELECT private.blueprint_window_open('${version}', now() + interval '1 hour', 'test');`)
    assert.equal((await open()).trim(), 'OPEN')
    assert.equal(await generation(), counter + 1)

    const orphan = '00000000-0000-4000-8000-0000000000ff'
    await d.sql('INSERT INTO private.blueprint_catalog_contents (dataset_id) VALUES ($1)', [orphan])
    const rename = (from, to) => stack.guarded(`UPDATE public.blueprints SET source_guid = '${to}' WHERE source_guid = '${from}';`)
    for (const s of [LIVE, HOTFIX]) {
      const request = await y.find(a.desktop, a.players[0], s, NEXT)
      const old = await contents()
      await rename(NEXT, 'abcdef01-0000-4000-8000-0000000000a9')
      const now = await contents()
      assert.ok(old.size > 3)
      for (const [id, content] of old) assert.equal(now.get(id) === content, id === orphan, 'every existing dataset has a new content')
      await y.refuse(a.desktop, request, 'CATALOG_MISMATCH', 'RELOAD')
      await rename('abcdef01-0000-4000-8000-0000000000a9', NEXT)
    }
    const truncated = await stack.guarded(`BEGIN; CREATE TEMP TABLE o AS SELECT * FROM private.blueprint_catalog_contents;
      TRUNCATE public.scmdb_blueprint_catalog CASCADE;
      SELECT count(*) FILTER (WHERE o.content_id = c.content_id) || ' ' || bool_and((o.content_id = c.content_id) = (c.dataset_id = '${orphan}'))
      FROM o JOIN private.blueprint_catalog_contents c USING (dataset_id); ROLLBACK;`)
    assert.equal(truncated.trim(), '1 true')

    const request = await y.find(a.desktop, a.players[0], LIVE, NEXT)
    const { error } = await admin.from('scmdb_blueprint_catalog').update({ product_name: 'Corrected' })
      .eq('blueprint_id', (await one('SELECT id FROM public.blueprints WHERE source_guid = $1', [NEXT])).id)
    assert.equal(error, null)
    await y.refuse(a.desktop, request, 'CATALOG_MISMATCH', 'RELOAD')
    assert.equal(await holdings(), start.holdings)
    assert.equal((await y.book(a.desktop, a.players[0], HOTFIX, NEXT)).effect, 'ADDED')

    const late = await y.find(a.desktop, a.players[0], LIVE, extra[2])
    assert.equal((await stack.guarded('SELECT private.blueprint_window_close();')).trim(), 'REVOKED')
    assert.equal(await generation(), counter + 2)
    await y.refuse(a.desktop, late, 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')
  })

  await t.test('way back of 008 keeps the data; 008, 007 and 006 go back in this order and fit again', async () => {
    const [print, held, counter] = [await footprint(x), await holdings(), await generation()]
    await stack.migrate(safeUpdateRollback)
    assert.equal(await check(), 'BEFORE_008')
    await assert.rejects(run(x, state('5.1.0-live.13700000')), /publish_scmdb_live_v1: 21000/)
    assert.deepEqual([await footprint(x), await holdings(), await rights(), await generation()], [print, held, start.rights, counter])
    await stack.migrate(hotfixRollback)
    await stack.migrate(publicationRollback)
    await stack.migrate(publicationMigration)
    await stack.migrate(hotfixMigration)
    await stack.migrate(safeUpdateMigration)
    await d.sql(setToken)
    assert.equal(await check(), 'AFTER_008')
    assert.equal((await known()).version, '5.0.1-live.13500000')
    assert.equal((await run(x, state('5.1.0-live.13700000'))).result, 'PUBLISHED')
    assert.deepEqual([(await documents()).length, await generation(), await holdings()], [1, counter + SWITCH, held])
  })

  await t.test('the token is replaced and withdrawn', async () => {
    await stack.guarded(`${setToken}; SELECT private.scmdb_publisher_set('DEVELOP', NULL);`)
    await assert.rejects(status(x), /42501 SCMDB_PUBLISH_NOT_ALLOWED/)
    await stack.guarded(`${setToken};`)
    assert.equal((await status(x)).version, '5.1.0-live.13700000')
  })
})
