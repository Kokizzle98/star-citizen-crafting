import assert from 'node:assert/strict'
import test from 'node:test'
import { helpers } from './blueprint-sync-scenarios.mjs'
import { createCrewDriver } from './crew-management-fixture.mjs'
import { crewHelpers, crewScenarios } from './crew-management-scenarios.mjs'

// Contract tests of migration crews/001 in PGlite: one connection, so requests
// run one after another. Real sign-ins and parallel requests are covered by
// tests/integration/crew-management.

test('crew management v1 database contract', async t => {
  const driver = await createCrewDriver()
  t.after(() => driver.close())
  const h = helpers(driver)
  const c = crewHelpers(driver, h)
  for (const [name, run] of Object.entries(crewScenarios)) await t.test(name, () => run(driver, h, c))

  await t.test('a desktop session is refused everywhere', async () => {
    const a = await h.account('A-One')
    const client = crypto.randomUUID()
    await driver.sql('INSERT INTO private.blueprint_desktop_client (client_id) VALUES ($1)', [client])
    const desktop = await driver.login(a.user, client)
    await h.state(desktop)
    await h.fails(desktop, 'get_my_crews_v1', { p_contract_version: 1 }, 'AUTH_REQUIRED')
    await c.refuse(desktop, 'create_crew_v1', { p_name: 'Rot' }, 'AUTH_REQUIRED')
  })

  await t.test('privileges are explicit; only the web functions are open', async () => {
    const rows = await driver.sql(`
      SELECT p.proname AS name, n.nspname AS schema, p.prosecdef AS definer, p.proconfig AS config,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
        has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE (n.nspname = 'private' AND p.proname LIKE 'crew\\_%')
        OR (n.nspname = 'public' AND p.proname ~ '_v1$' AND p.proname ~ 'crew|nickname' AND p.proname !~ 'blueprint|player_crew')`)
    assert.equal(rows.filter(r => r.schema === 'public').length, 12)
    for (const r of rows) {
      assert.deepEqual([r.anon, r.authenticated, r.service_role], [false, r.schema === 'public', false], r.name)
      assert.deepEqual(r.config, ['search_path=""'], r.name)
      assert.equal(r.definer, r.schema === 'public', r.name)
    }
  })
})
