import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createSyncDriver, hotfixCheck, hotfixMigration, hotfixRollback, publicationMigration, publicationRollback, safeUpdateCheck, safeUpdateMigration,
  safeUpdateRollback, withoutHotfix,
} from './blueprint-sync-fixture.mjs'

// Migration blueprints/008 in PGlite: what it changes, its way back and its check.
// PGlite has no safeupdate; the real one runs in integration/safeupdate/run.mjs.

const before = [...withoutHotfix, publicationMigration, hotfixMigration]
async function start(t, migrations) {
  const d = await createSyncDriver(migrations)
  t.after(() => d.close())
  const state = async script => (await d.db.exec(script)).find(r => r.rows.length > 0).rows[0].state
  return { d, check: () => state(safeUpdateCheck), check007: () => state(hotfixCheck) }
}
const refused = async (d, script, pattern) => {
  await assert.rejects(d.db.exec(script), pattern)
  await d.db.exec('ROLLBACK')
}
const functions = async d => new Map((await d.sql(`SELECT p.oid::regprocedure::text AS name, p.prosrc AS source, pg_get_functiondef(p.oid) AS definition,
    p.proowner::text || coalesce(p.proacl::text, '') AS rights
  FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace) AND p.prokind = 'f'`)).map(r => [r.name, r]))
const everything = async d => JSON.stringify([[...await functions(d)].sort(), await d.sql(`SELECT
  (SELECT json_agg(c.oid::regclass::text || coalesce(c.relacl::text, '') ORDER BY c.oid::regclass::text)
    FROM pg_class c WHERE c.relnamespace IN ('public'::regnamespace, 'private'::regnamespace)) AS relations,
  (SELECT json_agg(pg_get_triggerdef(g.oid) || g.tgenabled::text ORDER BY g.tgrelid::regclass::text, g.tgname)
    FROM pg_trigger g WHERE NOT g.tgisinternal) AS triggers`)])

/** Every UPDATE and DELETE of a function body whose own level has no WHERE, as safeupdate sees it. */
function unbounded(source) {
  const text = source.replaceAll(/--[^\n]*/g, '').replaceAll(/'(?:[^']|'')*'/g, "''")
  return [...text.matchAll(/\b(?:UPDATE\s+(?:ONLY\s+)?[\w.]+(?:\s+(?:AS\s+)?\w+)?\s+SET|DELETE\s+FROM)\b/gi)].filter(m => {
    let depth = 0, own = ''
    for (const c of text.slice(m.index)) {
      if (c === '(') depth++
      else if (c === ')') { if (--depth < 0) break }
      else if (c === ';' && depth === 0) break
      else if (depth === 0) own += c
    }
    return !/\bWHERE\b/i.test(own)
  }).length
}
const SIX = ['private.blueprint_catalog_changed()', 'private.blueprint_count_dataset()', 'private.blueprint_window_close()',
  'private.blueprint_window_open(text,timestamp with time zone,text,timestamp with time zone)', 'private.scmdb_activate(jsonb)',
  'private.scmdb_publisher_set(text,text)']

test('008 changes exactly the six functions with an UPDATE or DELETE without WHERE, and no right', async t => {
  const { d, check, check007 } = await start(t, before)
  const old = await functions(d)
  assert.deepEqual([...old].filter(([, f]) => unbounded(f.source)).map(([name]) => name).sort(), SIX)
  assert.equal(await check(), 'BEFORE_008')
  await d.db.exec(safeUpdateMigration)
  assert.deepEqual([await check(), await check007()], ['AFTER_008', 'AFTER_007'])
  const now = await functions(d)
  assert.deepEqual([...now].filter(([, f]) => unbounded(f.source)), [])
  assert.deepEqual([...now.keys()].sort(), [...old.keys()].sort())
  assert.deepEqual([...now].filter(([name, f]) => f.definition !== old.get(name).definition).map(([name]) => name).sort(), SIX)
  for (const [name, f] of now) assert.equal(f.rights, old.get(name).rights, name)
  assert.doesNotMatch(safeUpdateMigration.replaceAll(/--[^\n]*/g, ''), /safeupdate\.|preload|WHERE true|GRANT/i, 'the protection and the rights are not touched')
  const [table] = await d.sql(`SELECT relrowsecurity AS rls, has_table_privilege('service_role', oid, 'SELECT') OR has_table_privilege('authenticated', oid, 'SELECT')
    OR has_table_privilege('anon', oid, 'SELECT') AS readable FROM pg_class WHERE oid = 'private.blueprint_before_008'::regclass`)
  assert.deepEqual(table, { rls: true, readable: false })
})

test('way back of 008: word for word, again and again', async t => {
  const { d, check } = await start(t, before)
  const old = await everything(d)
  await refused(d, safeUpdateRollback, /SAFEUPDATE_ROLLBACK_REFUSED: 008 is not applied/)
  for (let i = 0; i < 2; i++) {
    await d.db.exec(safeUpdateMigration)
    await refused(d, safeUpdateMigration, /SAFEUPDATE_ALREADY_APPLIED/)
    await d.db.exec(safeUpdateRollback)
    assert.equal(await everything(d), old)
    assert.equal(await check(), 'BEFORE_008')
  }
})

test('008 needs 004, 006 and 007, and stops at a function it does not know', async t => {
  for (const missing of [publicationMigration, hotfixMigration]) {
    const { d, check } = await start(t, before.filter(m => m !== missing))
    await refused(d, safeUpdateMigration, /SAFEUPDATE_PRECONDITION_FAILED: .*(scmdb_activate|blueprint_catalog_changed)/)
    assert.equal(await check(), 'UNCLEAR')
  }
  const { d, check } = await start(t, before)
  const changed = (await functions(d)).get('private.scmdb_activate(jsonb)').definition.replace('BEGIN', 'BEGIN\n  -- changed')
  await d.db.exec(changed)
  await refused(d, safeUpdateMigration, /SAFEUPDATE_PRECONDITION_FAILED: .*: private\.scmdb_activate\(jsonb\)$/)
  const later = await start(t, [...before, safeUpdateMigration])
  await later.d.db.exec(changed)
  await refused(later.d, safeUpdateRollback, /SAFEUPDATE_ROLLBACK_REFUSED: changed after 008: private\.scmdb_activate/)
  assert.deepEqual([await check(), await later.check()], ['UNCLEAR', 'UNCLEAR'])
  await d.db.exec('GRANT EXECUTE ON FUNCTION private.scmdb_activate(jsonb) TO anon')
  assert.equal(await check(), 'UNCLEAR')
})

test('006 or 007 taken back before 008: its way back only cleans up, then all of them fit again', async t => {
  for (const [back, again] of [[publicationRollback, publicationMigration], [hotfixRollback, hotfixMigration]]) {
    const { d, check } = await start(t, before)
    const old = await everything(d)
    await d.db.exec(safeUpdateMigration)
    await d.db.exec(back)
    assert.equal(await check(), 'UNCLEAR')
    await d.db.exec(again)
    assert.equal(await check(), 'UNCLEAR', 'the old functions are back')
    await d.db.exec(safeUpdateRollback)
    assert.equal(await everything(d), old)
    await d.db.exec(safeUpdateMigration)
    assert.equal(await check(), 'AFTER_008')
    // And without applying it again in between.
    await d.db.exec(back)
    await d.db.exec(safeUpdateRollback)
    assert.equal((await d.sql(`SELECT to_regclass('private.blueprint_before_008') AS t`))[0].t, null)
  }
})
