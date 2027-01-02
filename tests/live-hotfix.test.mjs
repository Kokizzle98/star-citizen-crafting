import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createSyncDriver, hotfixCheck, hotfixMigration, hotfixRollback, openRelease, publicationMigration, safeUpdateMigration, syncMigration, syncSwitchMigration,
  syncWindowMigration, withoutHotfix,
} from './blueprint-sync-fixture.mjs'
import { helpers } from './blueprint-sync-scenarios.mjs'
import { catalog, HOTFIX, hotfixHelpers, importCatalog, LIVE, LIVE_5, OTHER, scenarios, TWIN } from './live-hotfix-scenarios.mjs'

// Migration blueprints/007 in PGlite: H1 to H6, order, way back, check script.

async function start(t, migrations) {
  const d = await createSyncDriver(migrations)
  t.after(() => d.close())
  await importCatalog(d, LIVE_5, catalog)
  await openRelease(d.sql)
  const h = helpers(d)
  return { d, h, x: hotfixHelpers(d, h), check: async () => (await d.db.exec(hotfixCheck)).find(r => r.rows.length > 0).rows[0].state }
}
const structure = async d => JSON.stringify(await d.sql(`SELECT
  (SELECT json_agg(p.oid::regprocedure::text || md5(pg_get_functiondef(p.oid)) || coalesce(p.proacl::text, '') ORDER BY p.oid::regprocedure::text)
    FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace) AND p.prokind = 'f') AS functions,
  (SELECT json_agg(c.oid::regclass::text || coalesce(c.relacl::text, '') ORDER BY c.oid::regclass::text)
    FROM pg_class c WHERE c.relnamespace IN ('public'::regnamespace, 'private'::regnamespace)) AS relations,
  (SELECT json_agg(a.attrelid::regclass::text || '.' || a.attname ORDER BY 1::text, a.attrelid::regclass::text, a.attname) FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace IN ('public'::regnamespace, 'private'::regnamespace) AND a.attnum > 0 AND NOT a.attisdropped) AS columns,
  (SELECT json_agg(c.conname || pg_get_constraintdef(c.oid) ORDER BY c.conrelid::regclass::text, c.conname)
    FROM pg_constraint c WHERE c.connamespace IN ('public'::regnamespace, 'private'::regnamespace)) AS constraints,
  (SELECT json_agg(pg_get_triggerdef(g.oid) || g.tgenabled::text ORDER BY g.tgrelid::regclass::text, g.tgname)
    FROM pg_trigger g WHERE NOT g.tgisinternal) AS triggers`))
const refused = async (d, script, pattern) => {
  await assert.rejects(d.db.exec(script), pattern)
  await d.db.exec('ROLLBACK')
}

for (const [name, more] of [['without 006', []], ['with 006', [publicationMigration]], ['with 006 and 008', [publicationMigration, safeUpdateMigration]]]) test(`LIVE and HOTFIX, one state per player, ${name}`, async t => {
  const { d, h } = await start(t, [...withoutHotfix, ...more.slice(0, 1), hotfixMigration, ...more.slice(1)])
  for (const [name, run] of Object.entries(scenarios)) await t.test(name, () => run(d, h))
})

test('H1: a server without 007 names no sources, takes LIVE and refuses HOTFIX', async t => {
  const { d, h, x, check } = await start(t, withoutHotfix)
  const a = await h.account('A-One')
  for (const answer of [await h.state(a.desktop), await h.ok(a.desktop, 'prepare_blueprint_sync_v1', { p_contract_version: 1 })]) {
    assert.ok(!('supported_watcher_sources' in answer) && !('catalog_revision' in answer))
  }
  await x.refuse(a.desktop, await x.find(a.desktop, a.players[0], HOTFIX), 'INVALID_INPUT', 'NONE')
  assert.equal((await h.counts(a.user)).states, 0)

  // The server is updated between prepare and commit: prepare again, then as usual.
  const waiting = await x.find(a.desktop, a.players[0], LIVE)
  const generation = await h.generation(a.session)
  assert.equal(await check(), 'BEFORE_007')
  await d.db.exec(hotfixMigration)
  assert.equal(await check(), 'AFTER_007')
  assert.equal(await h.generation(a.session), generation, 'the migration moves no counter and touches no release')
  await x.refuse(a.desktop, waiting, 'CATALOG_MISMATCH', 'RELOAD')
  assert.equal((await x.book(a.desktop, a.players[0], LIVE)).effect, 'ADDED')
})

test('way back without HOTFIX entries: everything as before', async t => {
  const { d, check } = await start(t, withoutHotfix)
  const before = await structure(d)
  await refused(d, hotfixRollback, /HOTFIX_ROLLBACK_REFUSED: 007 is not applied/)
  await d.db.exec(hotfixMigration)
  assert.notEqual(await structure(d), before)
  await refused(d, hotfixMigration, /HOTFIX_ALREADY_APPLIED/)
  await d.db.exec(hotfixRollback)
  assert.equal(await structure(d), before)
  assert.equal(await check(), 'BEFORE_007')
})

test('way back with HOTFIX entries: they stay owned with their origin, no new ones, and forward again', async t => {
  const { d, h, x, check } = await start(t)
  const a = await h.account('A-One', 'A-Two')
  const c = await h.account('C-One')
  const crew = await h.crew('Way back', a, c)
  await h.join(a.session, crew, a.players[0])
  await h.join(c.session, crew, c.players[0])
  const booked = await x.find(a.desktop, a.players[0], HOTFIX)
  const answer = await x.send(a.desktop, booked)
  await x.book(a.desktop, a.players[1], LIVE)
  const rows = () => d.sql('SELECT s::text FROM public.player_blueprint_states s ORDER BY 1')
  const events = () => d.sql('SELECT e::text FROM public.blueprint_events e ORDER BY 1')
  const [states, history] = [await rows(), await events()]
  const waiting = await x.find(a.desktop, a.players[1], HOTFIX, catalog[1].source_guid)

  await d.db.exec(hotfixRollback)
  assert.equal(await check(), 'BACK_WITH_HOTFIX')
  assert.deepEqual([await rows(), await events()], [states, history])
  const state = await h.state(a.session)
  assert.ok(!('supported_watcher_sources' in state))
  assert.equal(state.entries.find(e => e.game_account_id === a.players[0]).technical_source, HOTFIX)
  assert.equal((await h.ok(c.session, 'get_crew_blueprint_view_v1', h.view(crew, c.players[0]))).blueprints[0].holders.length, 1)
  await x.refuse(a.desktop, waiting, 'INVALID_INPUT', 'NONE')
  assert.deepEqual(await x.send(a.desktop, booked), answer, 'a lost answer can still be fetched')
  assert.equal((await x.book(a.desktop, a.players[0], LIVE)).result, 'NO_CHANGE', 'LIVE does not take the entry over')
  assert.equal((await x.book(a.desktop, a.players[1], LIVE, catalog[1].source_guid)).effect, 'ADDED')

  await d.db.exec(hotfixMigration)
  assert.equal(await check(), 'AFTER_007')
  assert.equal((await x.entries(a.session, a.players[0]))[0].technical_source, HOTFIX)
  assert.equal((await x.book(a.desktop, a.players[0], HOTFIX)).result, 'NO_CHANGE')
})

test('way back after a correction of the same version: a waiting LIVE find is dropped, a new one is booked', async t => {
  const { d, h, x, check } = await start(t, [...withoutHotfix, publicationMigration, hotfixMigration])
  const a = await h.account('A-One')
  const booked = await x.find(a.desktop, a.players[0], HOTFIX)
  const answer = await x.send(a.desktop, booked)
  const direct = await x.find(a.desktop, a.players[0], LIVE, OTHER)
  await d.sql(`UPDATE public.scmdb_blueprint_catalog SET product_name = 'Synthetic corrected' WHERE product_name = 'Synthetic other'`)
  const imported = await x.find(a.desktop, a.players[0], LIVE, OTHER)
  // The name now belongs to TWIN; OTHER stays in the catalog, so 004 alone would book it.
  await importCatalog(d, LIVE_5, [...catalog, { ...catalog[1], source_guid: TWIN }])
  assert.equal((await h.state(a.session)).acquisition_window.status, 'OPEN')
  const rows = () => d.sql(`SELECT (SELECT json_agg(s) FROM public.player_blueprint_states s) AS states,
    (SELECT json_agg(e) FROM public.blueprint_events e) AS events, (SELECT json_agg(o) FROM public.blueprint_operations o) AS operations,
    (SELECT json_agg(p.consumed_at) FROM public.blueprint_read_pins p WHERE p.consumed_at IS NOT NULL) AS used`)
  const before = await rows()

  await d.db.exec(hotfixRollback)
  assert.equal(await check(), 'BACK_WITH_HOTFIX')
  assert.equal((await h.state(a.session)).acquisition_window.status, 'OPEN')
  for (const waiting of [direct, imported]) await x.refuse(a.desktop, waiting, 'SYNC_GENERATION_CHANGED', 'DISCARD')
  assert.deepEqual(await rows(), before, 'nothing stored has changed')
  assert.deepEqual(await x.send(a.desktop, booked), answer, 'a lost answer can still be fetched')
  assert.equal((await x.entries(a.session, a.players[0]))[0].technical_source, HOTFIX)
  assert.equal((await x.book(a.desktop, a.players[0], LIVE, TWIN)).effect, 'ADDED')

  // Forward again: a pin from the time in between and the old ones stay refused.
  const between = await x.find(a.desktop, a.players[0], LIVE, OTHER)
  await d.db.exec(hotfixMigration)
  await x.refuse(a.desktop, between, 'CATALOG_MISMATCH', 'RELOAD')
  await x.refuse(a.desktop, imported, 'SYNC_GENERATION_CHANGED', 'DISCARD')
  assert.equal((await x.book(a.desktop, a.players[0], HOTFIX, OTHER)).effect, 'ADDED')
})

test('the check notices a missing or disabled trigger of 007', async t => {
  const { d, check } = await start(t)
  for (const [table, trigger] of [['scmdb_blueprint_catalog', 'scmdb_blueprint_catalog_updated'], ['blueprints', 'blueprints_guid_changed']]) {
    await d.db.exec(`ALTER TABLE public.${table} DISABLE TRIGGER ${trigger}`)
    assert.equal(await check(), 'UNCLEAR', trigger)
    await d.db.exec(`ALTER TABLE public.${table} ENABLE TRIGGER ${trigger}`)
    assert.equal(await check(), 'AFTER_007')
  }
})

test('007 stops at anything it does not know, and so does its way back', async t => {
  const { d, check } = await start(t, withoutHotfix)
  const [{ definition }] = await d.sql(`SELECT pg_get_functiondef('public.prepare_blueprint_sync_v1(jsonb)'::regprocedure) AS definition`)
  const changed = definition.replace('BEGIN', 'BEGIN\n  -- changed')
  await d.db.exec(changed)
  assert.equal(await check(), 'UNCLEAR')
  await refused(d, hotfixMigration, /not as in blueprints\/004: public\.prepare_blueprint_sync_v1/)
  await d.db.exec(definition)
  await d.db.exec(`ALTER TABLE public.player_blueprint_states DROP CONSTRAINT player_blueprint_states_source_check`)
  await refused(d, hotfixMigration, /player_blueprint_states_source_check/)
  const early = await createSyncDriver([syncMigration, syncSwitchMigration])
  t.after(() => early.close())
  await refused(early, hotfixMigration, /HOTFIX_PRECONDITION_FAILED/)
  await early.db.exec(syncWindowMigration + hotfixMigration)
  await early.db.exec(changed)
  await refused(early, hotfixRollback, /a function was changed after 007/)
})

test('007 and 006 do not need each other, in either order', async t => {
  for (const order of [[publicationMigration, hotfixMigration], [hotfixMigration, publicationMigration]]) {
    const { d, h, x, check } = await start(t, [...withoutHotfix, ...order])
    assert.equal(await check(), 'AFTER_007')
    const a = await h.account('A-One')
    const before = await h.state(a.session)
    await importCatalog(d, LIVE_5, catalog.slice(0, 2))
    const after = await h.state(a.session)
    assert.notEqual(after.catalog_revision, before.catalog_revision)
    assert.equal(after.acquisition_window.status, 'OPEN', '006: a correction of the same version keeps the release')
    assert.equal((await x.book(a.desktop, a.players[0], HOTFIX)).effect, 'ADDED')
  }
})
