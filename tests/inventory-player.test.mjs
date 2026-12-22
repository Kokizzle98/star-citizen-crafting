import assert from 'node:assert/strict'
import test from 'node:test'
import { helpers } from './blueprint-sync-scenarios.mjs'
import { crewHelpers } from './crew-management-scenarios.mjs'
import { createInventoryDriver, inventoryMigrations, inventoryRollback } from './inventory-local-fixture.mjs'
import { acceptanceSetup, inventoryHelpers, inventoryScenarios } from './inventory-player-scenarios.mjs'

// Contract tests of migration inventory/005 in PGlite: one connection, so
// requests run one after another. Real sign-ins and parallel requests are
// covered by tests/integration/inventory.

const setup = driver => {
  const h = helpers(driver)
  return { h, c: crewHelpers(driver, h), i: inventoryHelpers(driver, h) }
}
const previous = inventoryMigrations.slice(0, -1)
const migration = inventoryMigrations.at(-1)

test('inventory per player: database contract', async t => {
  const driver = await createInventoryDriver()
  t.after(() => driver.close())
  const { h, c, i } = setup(driver)
  for (const [name, run] of Object.entries(inventoryScenarios)) await t.test(name, () => run(driver, h, c, i))

  await t.test('the previous crew function shows shared lots only, the previous write functions are closed', async () => {
    const { a, b, red, four } = await acceptanceSetup(h, c, i)
    const call = (session, text) => driver.db.transaction(async tx => {
      await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`,
        [JSON.stringify({ sub: session.userId, session_id: session.sessionId, role: 'authenticated' })])
      await tx.exec('SET LOCAL ROLE authenticated')
      return (await tx.query(text)).rows
    })
    for (const account of [a, b]) {
      await i.activate(account, red)
      const rows = await call(account.session, 'SELECT inventory_id::text, amount FROM public.get_active_group_inventory()')
      assert.equal(i.sum(rows), 13)
      assert.equal(rows.some(r => r.inventory_id === four), false)
    }
    const place = await i.location()
    for (const text of [
      `SELECT * FROM public.add_or_merge_inventory_lot('Agricium', 1, 1000000, 'SCU', 'VOLUME', 1, '${place}')`,
      `SELECT * FROM public.update_or_merge_inventory_lot(${four}, 1, 1000000, 'SCU', 'VOLUME', 1, '${place}')`,
      'SELECT id FROM public.inventory', 'DELETE FROM public.inventory', 'UPDATE public.inventory SET is_private = false',
      'SELECT * FROM private.inventory_before_005', `SELECT * FROM private.inventory_crew_lots('${red}')`,
    ]) await assert.rejects(call(a.session, text), /permission denied/, text)
  })

  await t.test('a desktop session is refused everywhere', async () => {
    const a = await h.account('D-One')
    const client = crypto.randomUUID()
    await driver.sql('INSERT INTO private.blueprint_desktop_client (client_id) VALUES ($1)', [client])
    const desktop = await driver.login(a.user, client)
    await h.state(desktop)
    await h.fails(desktop, 'get_my_inventory_v1', { p_contract_version: 1 }, 'AUTH_REQUIRED')
    await h.fails(desktop, 'get_crew_inventory_v1', { p_contract_version: 1 }, 'AUTH_REQUIRED')
    await h.fails(desktop, 'get_inventory_materials_v1', { p_contract_version: 1 }, 'AUTH_REQUIRED')
    await h.fails(desktop, 'add_inventory_lot_v1', await i.lot(a.players[0], 1), 'AUTH_REQUIRED')
  })

  await t.test('privileges are explicit', async () => {
    const rows = await driver.sql(`
      SELECT p.proname AS name, n.nspname AS schema, p.prosecdef AS definer, p.proconfig AS config,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
        has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE (n.nspname = 'private' AND p.proname LIKE 'inventory\\_%') OR (n.nspname = 'public' AND p.proname ~ 'inventory.*_v1$')`)
    assert.equal(rows.filter(r => r.schema === 'public').length, 8)
    for (const r of rows) {
      assert.deepEqual([r.anon, r.authenticated, r.service_role], [false, r.schema === 'public', false], r.name)
      assert.deepEqual(r.config, ['search_path=""'], r.name)
      assert.equal(r.definer, r.schema === 'public', r.name)
    }
  })

  await t.test('an account with stock can be deleted', async () => {
    const { a } = await acceptanceSetup(h, c, i)
    await driver.sql('DELETE FROM public.crew_audit_log WHERE actor_user_id = $1', [a.user.id])
    await driver.sql('DELETE FROM auth.users WHERE id = $1', [a.user.id])
    assert.deepEqual(await driver.sql('SELECT 1 FROM public.inventory WHERE user_id = $1', [a.user.id]), [])
  })
})

test('inventory/005 on existing data, its refusals and the way back', async t => {
  const driver = await createInventoryDriver({ migrations: previous })
  t.after(() => driver.close())
  const { h, c, i } = setup(driver)
  const a = await h.account('A-One')
  const b = await h.account('B-One')
  const red = await c.create(a.session, 'Rot')
  await h.join(a.session, red, a.players[0])
  await c.join(a, red, b, b.players[0])
  await i.activate(a, red)
  await driver.sql(`INSERT INTO public.inventory (user_id, player_name, material, amount, amount_micro_scu, input_unit, quality, location_id)
    VALUES ($1, 'A-One', 'Agricium', 5, 5000000, 'SCU', 700, $2)`, [a.user.id, await i.location()])
  await driver.db.exec(`CREATE POLICY "crew read" ON public.inventory FOR SELECT TO authenticated, anon
    USING (EXISTS (SELECT 1 FROM public.group_members m WHERE m.user_id = inventory.user_id))`)
  const shape = async () => driver.sql(`SELECT
    (SELECT json_agg(json_build_array(policyname, permissive, roles, cmd, qual, with_check) ORDER BY policyname)::text
      FROM pg_policies WHERE tablename = 'inventory') AS policies,
    (SELECT string_agg(column_name, ',' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_name = 'inventory') AS columns,
    (SELECT string_agg(grantee || privilege_type, ',' ORDER BY 1) FROM information_schema.role_table_grants WHERE table_name = 'inventory') AS grants,
    (SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint WHERE conrelid = 'public.inventory'::regclass) AS constraints,
    pg_get_functiondef('public.get_active_group_inventory()'::regprocedure) AS crew,
    (SELECT string_agg(p.proname || (SELECT string_agg(a::text, '' ORDER BY a::text) FROM unnest(p.proacl) a), ',' ORDER BY p.oid) FROM pg_proc p WHERE p.proname LIKE '%inventory%') AS functions,
    (SELECT string_agg(i::text, ',') FROM public.inventory i) AS rows`)
  const before = await shape()

  await t.test('an unknown function or view on the table stops the migration', async () => {
    for (const [create, drop, expected] of [
      ['CREATE FUNCTION public.other() RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM public.inventory $$', 'DROP FUNCTION public.other()', /unknown functions.*other/],
      ['CREATE VIEW public.stock AS SELECT * FROM public.inventory', 'DROP VIEW public.stock', /views on inventory.*stock/],
    ]) {
      await driver.db.exec(create)
      await assert.rejects(driver.db.exec(migration), expected)
      await driver.db.exec('ROLLBACK')
      await driver.db.exec(drop)
    }
    assert.deepEqual(await shape(), before)
  })

  await t.test('existing lots keep their values and are shared with nobody', async () => {
    await driver.db.exec(migration)
    const own = await i.own(a.session)
    assert.deepEqual([own.lots, own.unassigned.map(l => [Number(l.amount), l.is_private])], [[], [[5, true]]])
    for (const account of [a, b]) assert.deepEqual((await i.crew(account, red)).lots, [])
    assert.deepEqual(await driver.sql(`SELECT policyname FROM pg_policies WHERE tablename = 'inventory'`), [])
  })

  await t.test('the way back restores the previous state exactly', async () => {
    await driver.db.exec(inventoryRollback)
    assert.deepEqual(await shape(), before)
  })

  await t.test('once a lot has a player, the way back is refused', async () => {
    await driver.db.exec(migration)
    await i.add(a.session, a.players[0], 1, true)
    await assert.rejects(driver.db.exec(inventoryRollback), /INVENTORY_ROLLBACK_REFUSED/)
    await driver.db.exec('ROLLBACK')
    assert.equal(await i.mine(a.session, a.players[0]), 1)
  })
})
