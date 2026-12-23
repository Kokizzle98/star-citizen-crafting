import assert from 'node:assert/strict'
import test from 'node:test'
import { createSyncDriver, uuid7, withoutHotfix } from './blueprint-sync-fixture.mjs'
import { helpers, scenarios } from './blueprint-sync-scenarios.mjs'

// Contract tests of migration 002 in PGlite: one connection, so requests run
// one after another and sessions are plain rows. Real sign-ins, parallel
// requests and HTTP are covered by tests/integration/blueprint-sync.

test('the same contract without 007, the state of a server that does not know HOTFIX', async t => {
  const driver = await createSyncDriver(withoutHotfix)
  t.after(() => driver.close())
  const h = helpers(driver)
  for (const [name, run] of Object.entries(scenarios)) await t.test(name, () => run(driver, h))
})

test('blueprint sync v1 database contract', async t => {
  const driver = await createSyncDriver()
  t.after(() => driver.close())
  const h = helpers(driver)
  for (const [name, run] of Object.entries(scenarios)) await t.test(name, () => run(driver, h))

  await t.test('only the registered desktop client passes, and only for the desktop functions', async () => {
    const { user, session, desktop: viaDesktop } = await h.account('A-One')
    const v1 = { p_contract_version: 1 }
    const [{ client_id: client }] = await driver.sql('DELETE FROM private.blueprint_desktop_client RETURNING client_id')
    await h.fails(viaDesktop, 'get_blueprint_state_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
    await driver.sql('INSERT INTO private.blueprint_desktop_client (client_id) VALUES ($1)', [client])
    await h.state(viaDesktop)
    await h.pin(viaDesktop)
    await h.fails(viaDesktop, 'create_player_v1', { ...v1, p_operation_id: uuid7(), p_handle: 'x' }, 'AUTH_REQUIRED')
    await h.fails(viaDesktop, 'set_blueprint_sync_v1', { ...v1, p_operation_id: uuid7(), p_enabled: false }, 'AUTH_REQUIRED')
    await h.fails(await driver.login(user, crypto.randomUUID()), 'get_blueprint_state_v1', v1, 'AUTH_REQUIRED')
    await h.state(session)
    assert.deepEqual(await h.ok(viaDesktop, 'end_desktop_session_v1', v1), { status: 'ENDED' })
    await h.fails(viaDesktop, 'get_blueprint_state_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
    await h.fails(session, 'end_desktop_session_v1', v1, 'INVALID_INPUT')
    await h.state(session)
    await assert.rejects(driver.sql('INSERT INTO private.blueprint_desktop_client (client_id) VALUES ($1)', [user.id]))
  })

  await t.test('privileges are explicit and no parameter carries a secret', async () => {
    const rows = await driver.sql(`
      SELECT p.proname AS name, n.nspname AS schema, coalesce(p.proargnames, '{}') AS args, p.prosecdef AS definer,
        p.proconfig AS config,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
        has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE (n.nspname = 'private' AND p.proname LIKE 'blueprint%')
        OR (n.nspname = 'public' AND ((p.proname LIKE '%\\_v1' AND p.proname !~ 'verification|rsi_profile|player_disputes') OR p.proname IN
          ('mark_blueprint_owned', 'unmark_blueprint_owned', 'get_active_crew_blueprint_status')))`)
    assert.equal(rows.filter(r => r.schema === 'public').length, 14)
    for (const name of ['set_blueprint_sync_v1', 'move_blueprint_state_v1']) assert.ok(rows.some(r => r.name === name), name)
    for (const r of rows) {
      assert.deepEqual([r.anon, r.authenticated, r.service_role], [false, r.schema === 'public', false], r.name)
      assert.deepEqual(r.config, ['search_path=""'], r.name)
      // These triggers also fire for writes of the catalog by service_role.
      assert.equal(r.definer, r.schema === 'public' || ['blueprint_count_dataset', 'blueprint_catalog_changed'].includes(r.name), r.name)
      if (r.schema === 'public') assert.doesNotMatch(r.args.join(' '), /token|hash|secret|user_id/, r.name)
    }
  })
})
