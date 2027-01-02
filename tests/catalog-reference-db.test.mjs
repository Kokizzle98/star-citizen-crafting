// blueprints/013 against PGlite, with the scripts of the run.

import assert from 'node:assert/strict'
import { readFile, rm } from 'node:fs/promises'
import { after, test } from 'node:test'
import { Refused } from '../scripts/scmdb-publish/publish.mjs'
import { catalogReferenceCheck, catalogReferenceMigration, catalogReferenceRollback, createSyncDriver, publicationMigration, publicationRollback, safeUpdateMigration, safeUpdateRollback } from './blueprint-sync-fixture.mjs'
import { label } from './catalog-reference-fixture.mjs'
import { go, referenced, scenarios, workFolder } from './catalog-reference-scenarios.mjs'
import { restore, run, setToken, state, status, token } from './scmdb-publication-scenarios.mjs'

const drivers = []
after(() => Promise.all([rm(workFolder, { recursive: true, force: true }), ...drivers.map(d => d.close())]))

async function start({ applied = true } = {}) {
  const d = await createSyncDriver()
  drivers.push(d)
  await d.db.exec(publicationMigration + safeUpdateMigration)
  if (applied) await d.db.exec(catalogReferenceMigration)
  await d.sql(setToken)
  const rpc = async (name, args, key = token) => {
    try {
      return await d.db.transaction(async tx => {
        await tx.query(`SELECT set_config('request.headers', $1, true)`, [JSON.stringify(key === null ? {} : { 'x-vector-publish-token': key })])
        await tx.exec('SET LOCAL ROLE anon')
        const names = Object.keys(args)
        return (await tx.query(`SELECT public.${name}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) AS r`, Object.values(args))).rows[0].r
      })
    } catch (error) {
      throw new Refused(error.message)
    }
  }
  return { d, sql: d.sql, rpc, public: () => rpc('get_catalog_reference_v1', {}, null) }
}

test('catalog reference', async t => {
  const x = await start()
  for (const [name, scenario] of Object.entries(scenarios)) await t.test(name, () => scenario(x))
})

const checked = async x => (await x.d.db.exec(catalogReferenceCheck)).find(r => r.rows?.[0]?.state).rows[0].state
const stored = x => x.sql('SELECT * FROM private.catalog_references ORDER BY activation_seq')
async function refused(x, text, pattern) {
  const before = await checked(x)
  await assert.rejects(x.d.db.exec(text), pattern)
  await x.d.db.exec('ROLLBACK')
  assert.equal(await checked(x), before)
}

test('before, after and way back: what was stored stays, and the same state answers again', async () => {
  const x = await start({ applied: false })
  assert.equal(await checked(x), 'BEFORE_013')
  await refused(x, catalogReferenceRollback, /CATALOG_REFERENCE_ROLLBACK_REFUSED: 013 is not applied/)
  assert.equal((await run(x, state('7.0.0-live.3000'))).result, 'PUBLISHED')
  await x.d.db.exec(catalogReferenceMigration)
  assert.equal(await checked(x), 'AFTER_013')
  await refused(x, catalogReferenceMigration, /CATALOG_REFERENCE_ALREADY_APPLIED/)
  assert.equal(await x.public(), null)
  await x.d.db.exec(catalogReferenceRollback)
  assert.equal(await checked(x), 'BEFORE_013', 'nothing stored, nothing left')
  await x.d.db.exec(catalogReferenceMigration)

  const source = state('7.1.0-live.3100')
  const first = await referenced(source, { edit: label('one') })
  await go(x, first)
  await go(x, await referenced(source, { edit: label('two') }))
  const [active, answer, rows] = [await status(x), await x.public(), await stored(x)]
  await x.d.db.exec(catalogReferenceRollback)
  assert.equal(await checked(x), 'BACK_WITH_REFERENCES')
  assert.deepEqual([await status(x), await stored(x)], [active, rows])
  await assert.rejects(x.public(), /does not exist/)
  await refused(x, catalogReferenceRollback, /013 is not applied/)
  await x.d.db.exec(catalogReferenceMigration)
  assert.equal(await checked(x), 'AFTER_013')
  assert.deepEqual([await x.public(), await stored(x)], [answer, rows])

  // A publication in between came without a reference; the numbers go on afterwards.
  await x.d.db.exec(catalogReferenceRollback)
  const plain = state('7.2.0-live.3200')
  assert.equal((await run(x, plain)).result, 'PUBLISHED')
  await x.d.db.exec(catalogReferenceMigration)
  assert.equal(await x.public(), null)
  await go(x, await referenced(plain))
  assert.ok((await x.public()).activation_seq > answer.activation_seq)
})

test('a publication taken back while 013 was away takes its stored reference along', async () => {
  const x = await start()
  await go(x, await referenced(state('7.0.0-live.3000')))
  await go(x, await referenced(state('7.1.0-live.3100')))
  await x.d.db.exec(catalogReferenceRollback)
  await restore(x, await status(x))
  await x.d.db.exec(catalogReferenceMigration)
  const rows = await stored(x)
  assert.deepEqual(rows.map(r => r.withdrawn_at !== null), [false, true])
  assert.equal(await x.public(), null, 'no answer until the next run')
  await go(x, await referenced(state('7.3.0-live.3300')))
  assert.equal((await x.public()).game_version, '7.3.0-live.3300')
})

test('006 taken back and applied again: a stored reference is not taken for that of a new publication', async () => {
  const x = await start()
  await go(x, await referenced(state('7.0.0-live.3000')))
  await x.d.db.exec(catalogReferenceRollback + safeUpdateRollback + publicationRollback)
  assert.equal(await checked(x), 'UNCLEAR', 'without 006 and 008')
  await refused(x, catalogReferenceMigration, /CATALOG_REFERENCE_PRECONDITION_FAILED: missing or changed: .*publish_scmdb_live_v1/)
  await x.d.db.exec(publicationMigration + safeUpdateMigration)
  await x.sql(setToken)
  // The new publication gets the number of the old one.
  await run(x, state('7.4.0-live.3400'))
  assert.equal((await status(x)).publication_id, (await stored(x))[0].publication_id)
  assert.equal(await checked(x), 'BACK_WITH_REFERENCES')
  await x.d.db.exec(catalogReferenceMigration)
  assert.deepEqual([(await stored(x))[0].publication_id, await x.public()], [null, null])
})

test('013 stops without a change on anything but the reviewed state, and the check names it', async () => {
  const x = await start({ applied: false })
  const cases = [
    [`ALTER FUNCTION private.scmdb_publication_lock() RENAME TO gone`, 'ALTER FUNCTION private.gone() RENAME TO scmdb_publication_lock', /missing or changed: private\.scmdb_publication_lock\(\)/],
    [`CREATE TABLE private.catalog_source_head (singleton boolean)`, 'DROP TABLE private.catalog_source_head', /does not exist|other tables/],
    [`CREATE TABLE private.catalog_references (activation_seq bigint PRIMARY KEY)`, 'DROP TABLE private.catalog_references', /does not exist|other tables/],
    [`CREATE FUNCTION public.get_catalog_reference_v1(p text) RETURNS text LANGUAGE sql AS 'SELECT p'`, 'DROP FUNCTION public.get_catalog_reference_v1(text)', /ALREADY_APPLIED/],
  ]
  for (const [change, undo, pattern] of cases) {
    await x.sql(change)
    assert.equal(await checked(x), 'UNCLEAR', change)
    await refused(x, catalogReferenceMigration, pattern)
    await x.sql(undo)
    assert.equal(await checked(x), 'BEFORE_013', undo)
  }
  // The text of the functions is unchanged in each of these.
  const publish = 'public.publish_scmdb_live_v1(text, text, text, timestamptz, text[], uuid, boolean)'
  for (const [name, change, undo] of [
    [publish, 'SECURITY INVOKER', 'SECURITY DEFINER'], [publish, 'RESET statement_timeout', "SET statement_timeout = '180s'"],
    [publish, 'SET search_path = public', "SET search_path = ''"], ['private.scmdb_active_publication()', 'VOLATILE', 'STABLE'],
    ['private.scmdb_publisher_check()', 'SECURITY DEFINER', 'SECURITY INVOKER'], ['private.scmdb_activate(jsonb)', 'RESET search_path', "SET search_path = ''"],
    ['private.blueprint_catalog_revision(public.scmdb_blueprint_datasets)', 'OWNER TO service_role', 'OWNER TO postgres'],
  ]) {
    const back = undo.startsWith('SET search_path') || undo.startsWith('SET statement_timeout') ? ['RESET ALL', "SET search_path = ''", ...(name === publish ? ["SET statement_timeout = '180s'"] : [])] : [undo]
    await x.sql(`ALTER FUNCTION ${name} ${change}`)
    assert.equal(await checked(x), 'UNCLEAR', `${name} ${change}`)
    await refused(x, catalogReferenceMigration, /CATALOG_REFERENCE_PRECONDITION_FAILED: missing or changed: /)
    for (const text of back) await x.sql(`ALTER FUNCTION ${name} ${text}`)
    assert.equal(await checked(x), 'BEFORE_013', `${name} ${undo}`)
  }
  for (const [change, undo] of [
    [`GRANT EXECUTE ON FUNCTION ${publish} TO authenticated`, `REVOKE EXECUTE ON FUNCTION ${publish} FROM authenticated`],
    [`REVOKE EXECUTE ON FUNCTION ${publish} FROM anon`, `GRANT EXECUTE ON FUNCTION ${publish} TO anon`],
    ['GRANT EXECUTE ON FUNCTION private.scmdb_activate(jsonb) TO PUBLIC', 'REVOKE EXECUTE ON FUNCTION private.scmdb_activate(jsonb) FROM PUBLIC'],
  ]) {
    await x.sql(change)
    assert.equal(await checked(x), 'UNCLEAR', change)
    await refused(x, catalogReferenceMigration, /missing or changed: /)
    await x.sql(undo)
    assert.equal(await checked(x), 'BEFORE_013', undo)
  }
  // 008 missing: the function is there, but still that of 006.
  await x.d.db.exec(safeUpdateRollback)
  await refused(x, catalogReferenceMigration, /missing or changed: private\.scmdb_activate\(jsonb\)/)
  await x.d.db.exec(safeUpdateMigration + catalogReferenceMigration)
  assert.equal(await checked(x), 'AFTER_013')
  for (const [change, undo] of [
    ['GRANT SELECT (release_id) ON private.catalog_references TO service_role', 'REVOKE SELECT (release_id) ON private.catalog_references FROM service_role'],
    ['GRANT UPDATE (revision) ON private.catalog_source_head TO PUBLIC', 'REVOKE UPDATE (revision) ON private.catalog_source_head FROM PUBLIC'],
    ['GRANT SELECT ON private.catalog_references TO authenticated', 'REVOKE SELECT ON private.catalog_references FROM authenticated'],
    ['GRANT EXECUTE ON FUNCTION public.get_catalog_reference_v1() TO authenticated', 'REVOKE EXECUTE ON FUNCTION public.get_catalog_reference_v1() FROM authenticated'],
    ['REVOKE EXECUTE ON FUNCTION public.get_catalog_reference_v1() FROM anon', 'GRANT EXECUTE ON FUNCTION public.get_catalog_reference_v1() TO anon'],
    ['ALTER TABLE private.catalog_references DISABLE ROW LEVEL SECURITY', 'ALTER TABLE private.catalog_references ENABLE ROW LEVEL SECURITY'],
    ['ALTER TABLE private.scmdb_publications DISABLE TRIGGER catalog_reference_follows', 'ALTER TABLE private.scmdb_publications ENABLE TRIGGER catalog_reference_follows'],
    ['ALTER FUNCTION public.get_catalog_reference_v1() SECURITY INVOKER', 'ALTER FUNCTION public.get_catalog_reference_v1() SECURITY DEFINER'],
    ['ALTER TABLE private.catalog_references ADD COLUMN note text', 'ALTER TABLE private.catalog_references DROP COLUMN note'],
  ]) {
    await x.sql(change)
    assert.equal(await checked(x), 'UNCLEAR', change)
    await x.sql(undo)
    assert.equal(await checked(x), 'AFTER_013', undo)
  }
})

test('publisher withdrawn: no answer instead of one without an environment; entered again, the same answer', async () => {
  const x = await start()
  await go(x, await referenced(state('7.0.0-live.3000')))
  const answer = await x.public()
  await x.sql(`SELECT private.scmdb_publisher_set('DEVELOP', NULL)`)
  assert.equal(await x.public(), null)
  await assert.rejects(go(x, await referenced(state('7.1.0-live.3100'))), /SCMDB_PUBLISH_NOT_ALLOWED/)
  await x.sql(setToken)
  assert.deepEqual(await x.public(), answer)
})

test('nobody reads or writes the private tables', async () => {
  const x = await start()
  const [r] = await x.sql(`SELECT bool_or(has_table_privilege(u.r, 'private.' || t.n, 'SELECT,INSERT,UPDATE,DELETE')) AS any
    FROM (VALUES ('anon'), ('authenticated'), ('service_role')) u(r), (VALUES ('catalog_references'), ('catalog_source_head')) t(n)`)
  assert.equal(r.any, false)
})

test('the migration and its check compare the same things, bound to the Production package', async () => {
  const part = (text, from, to) => text.slice(text.indexOf(from), text.indexOf(to))
  const open = text => part(text, '-- >>> who else', '-- <<< who else')
  assert.ok(open(catalogReferenceMigration).length > 1000)
  assert.equal(open(catalogReferenceMigration), open(catalogReferenceCheck))
  const list = text => [...text.matchAll(/\('((?:public|private)\.[^']+\))', '([0-9a-f]{32})', (?:NULL|'(anon)')\)/g)].map(m => [m[1].replaceAll('timestamptz', 'timestamp with time zone'), m[2], m[3]])
  const needed = list(catalogReferenceMigration)
  assert.equal(needed.length, 7)
  assert.deepEqual(list(catalogReferenceCheck).slice(0, 7), needed)
  const { objects } = JSON.parse(await readFile(new URL('../database/packages/release-01-production/expected-structure.json', import.meta.url), 'utf8'))
  const granted = objects.filter(o => o.name.startsWith('grant function '))
  for (const [name, definition, caller] of needed) {
    assert.equal(objects.find(o => o.name === `function ${name}`).md5, definition, name)
    assert.deepEqual(granted.filter(o => o.name.startsWith(`grant function ${name} to `)).map(o => o.name.split(' to ')[1]), caller ? [caller] : [], name)
  }
})
