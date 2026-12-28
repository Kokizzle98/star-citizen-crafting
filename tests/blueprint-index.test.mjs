// Migration blueprints/009 in PGlite: the scenarios of GUID-01, its check and its
// way back. The same scenarios run over HTTP in integration/blueprint-index/run.mjs.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createSyncDriver, hotfixCheck, hotfixMigration, hotfixRollback, indexCheck, indexMigration, indexRollback, openRelease,
  publicationMigration, safeUpdateCheck, safeUpdateMigration, safeUpdateRollback, withoutHotfix,
} from './blueprint-sync-fixture.mjs'
import { helpers } from './blueprint-sync-scenarios.mjs'
import { catalog, importCatalog } from './live-hotfix-scenarios.mjs'
import { scenarios, SERVER } from './blueprint-index-scenarios.mjs'

const before009 = [...withoutHotfix, publicationMigration, hotfixMigration, safeUpdateMigration]
const v1 = { p_contract_version: 1 }

const read = async (d, file) => (await d.db.exec(file)).find(r => r.rows.length).rows[0]
const functions = async d => (await d.sql(`SELECT p.oid::regprocedure::text AS f, md5(p.prosrc) AS source, p.proacl::text AS rights
  FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace) ORDER BY 1`))

test('GUID-01 in the database', async t => {
  const d = await createSyncDriver([...before009, indexMigration])
  await importCatalog(d, SERVER, catalog)
  await openRelease(d.sql)
  const h = helpers(d)
  for (const [name, run] of Object.entries(scenarios)) await t.test(name, () => run(d, h))
})

test('009 adds one function and nothing else; its way back leaves nothing', async () => {
  const d = await createSyncDriver(before009)
  const h = helpers(d)
  const a = await h.account('A-One')
  const before = await functions(d)
  assert.equal((await read(d, indexCheck)).state, 'BEFORE_009')
  await assert.rejects(d.db.exec(indexRollback), /BLUEPRINT_INDEX_ROLLBACK_REFUSED/)
  await d.db.exec('ROLLBACK')
  const request = { ...v1, p_known_revision: null }
  const state = await h.state(a.desktop)
  for (let round = 0; round < 2; round++) {
    await d.db.exec(indexMigration)
    const added = (await functions(d)).filter(f => !before.some(b => b.f === f.f))
    assert.deepEqual(added.map(f => f.f), ['get_blueprint_index_v1(jsonb,jsonb)'])
    assert.deepEqual((await functions(d)).filter(f => f.f !== added[0].f), before)
    for (const [check, expected] of [[indexCheck, 'AFTER_009'], [safeUpdateCheck, 'AFTER_008'], [hotfixCheck, 'AFTER_007']]) {
      assert.equal((await read(d, check)).state, expected)
    }
    await assert.rejects(d.db.exec(indexMigration), /BLUEPRINT_INDEX_ALREADY_APPLIED/)
    await d.db.exec('ROLLBACK')
    assert.equal((await h.ok(a.desktop, 'get_blueprint_index_v1', request)).catalog_revision, state.catalog_revision)
    await d.db.exec(indexRollback)
    assert.deepEqual(await functions(d), before)
    assert.equal((await read(d, indexCheck)).state, 'BEFORE_009')
  }
})

test('the check of 009 notices other rights and another text', async () => {
  const d = await createSyncDriver([...before009, indexMigration])
  const f = 'public.get_blueprint_index_v1(jsonb, jsonb)'
  for (const change of [`GRANT EXECUTE ON FUNCTION ${f} TO anon`, `GRANT EXECUTE ON FUNCTION ${f} TO PUBLIC`,
    `REVOKE EXECUTE ON FUNCTION ${f} FROM authenticated`, `ALTER FUNCTION ${f} SECURITY INVOKER`, `ALTER FUNCTION ${f} VOLATILE`,
    `CREATE OR REPLACE FUNCTION ${f.replace('jsonb, jsonb', 'p_contract_version jsonb DEFAULT NULL, p_known_revision jsonb DEFAULT NULL')}
       RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS 'SELECT ''{}''::jsonb'`,
    'CREATE FUNCTION public.get_blueprint_index_v1() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$']) {
    await d.db.exec(`BEGIN; ${change};`)
    assert.equal((await read(d, indexCheck.replace(/^BEGIN.*$/m, '').replace(/^ROLLBACK;$/m, ''))).state, 'UNCLEAR', change)
    await d.db.exec('ROLLBACK')
  }
})

test('009 needs 007; if 007 goes back first, the index only fails', async () => {
  const old = await createSyncDriver([...withoutHotfix, publicationMigration])
  assert.equal((await read(old, indexCheck)).state, 'UNCLEAR')
  await assert.rejects(old.db.exec(indexMigration), /BLUEPRINT_INDEX_PRECONDITION_FAILED: missing private\.blueprint_catalog_revision/)

  const d = await createSyncDriver([...before009, indexMigration])
  const h = helpers(d)
  const a = await h.account('A-One')
  await d.db.exec(safeUpdateRollback + hotfixRollback)
  assert.ok((await d.rpc(a.desktop, 'get_blueprint_index_v1', v1)).error)
  assert.equal((await h.commit(a.desktop, a.players[0])).results[0].effect, 'ADDED')
  await d.db.exec(indexRollback)
})
