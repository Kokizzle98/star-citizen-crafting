// The proposal catalog-reference against PGlite, with the scripts of the run.

import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { after, test } from 'node:test'
import { Refused } from '../scripts/scmdb-publish/publish.mjs'
import { catalogReferenceCheck, catalogReferenceMigration, catalogReferenceRollback, createSyncDriver, publicationMigration, safeUpdateMigration } from './blueprint-sync-fixture.mjs'
import { go, referenced, scenarios, workFolder } from './catalog-reference-scenarios.mjs'
import { run, setToken, state, status, token } from './scmdb-publication-scenarios.mjs'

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

test('before, after and way back; a publication without a reference works as before in each', async () => {
  const x = await start({ applied: false })
  const check = async () => (await x.d.db.exec(catalogReferenceCheck)).find(r => r.rows?.[0]?.state).rows[0].state
  assert.equal(await check(), 'BEFORE')
  assert.equal((await run(x, state('7.0.0-live.3000'))).result, 'PUBLISHED')
  await x.d.db.exec(catalogReferenceMigration)
  assert.equal(await check(), 'AFTER')
  await assert.rejects(x.d.db.exec(catalogReferenceMigration), /CATALOG_REFERENCE_ALREADY_APPLIED/)
  await x.d.db.exec('ROLLBACK')
  assert.equal(await x.public(), null)
  const next = await referenced(state('7.1.0-live.3100'))
  await go(x, next)
  const active = await status(x)
  await x.d.db.exec(catalogReferenceRollback)
  assert.equal(await check(), 'BEFORE')
  assert.deepEqual(await status(x), active)
  assert.equal((await run(x, state('7.2.0-live.3200'))).result, 'PUBLISHED')
  await x.d.db.exec(catalogReferenceMigration)
  assert.equal(await check(), 'AFTER')
})

test('nobody reads or writes the private tables', async () => {
  const x = await start()
  const [r] = await x.sql(`SELECT bool_or(has_table_privilege(u.r, 'private.' || t.n, 'SELECT,INSERT,UPDATE,DELETE')) AS any
    FROM (VALUES ('anon'), ('authenticated'), ('service_role')) u(r), (VALUES ('catalog_references'), ('catalog_source_head')) t(n)`)
  assert.equal(r.any, false)
})
