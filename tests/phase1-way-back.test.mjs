import assert from 'node:assert/strict'
import test from 'node:test'
import {
  acquisition, createPlayerMigration, createSyncDriver, guids, openRelease, syncMigration, syncSwitchMigration, syncWindowMigration,
  syncWindowRollback, uuid7, verificationMigration,
} from './blueprint-sync-fixture.mjs'
import { helpers } from './blueprint-sync-scenarios.mjs'
import { archivedCrewMigration, archivedCrewRollback, crewHostedFixture, crewMigration } from './crew-management-fixture.mjs'
import { crewHelpers } from './crew-management-scenarios.mjs'
import { inventoryHostedFixture, inventoryMigrations, inventoryRollback } from './inventory-local-fixture.mjs'
import { inventoryHelpers } from './inventory-player-scenarios.mjs'

// The way back of blueprints/004 and crews/002, alone and as part of the whole
// phase 1 (database/migrations/PHASE1_ORDER.md), and what keeps the automatic
// takeover closed. All data is synthetic.

const v1 = { p_contract_version: 1 }
const steps = [verificationMigration, crewHostedFixture, crewMigration, archivedCrewMigration, inventoryHostedFixture, ...inventoryMigrations]

/** A database before 004, or with all of phase 1. */
async function start(t, all) {
  const d = await createSyncDriver([syncMigration, syncSwitchMigration, createPlayerMigration])
  t.after(() => d.db.close())
  if (all) for (const step of [syncWindowMigration, ...steps]) await d.db.exec(step)
  const h = helpers(d)
  const c = crewHelpers(d, h)
  return { d, h, c, i: inventoryHelpers(d, h), refused: async (script, pattern) => {
    await assert.rejects(d.db.exec(script), pattern)
    await d.db.exec('ROLLBACK')
  } }
}
/** Everything a migration can change: functions with body and rights, tables, columns, triggers, constraints, policies. */
const schema = async d => Object.fromEntries((await d.sql(`
  SELECT 'function ' || p.oid::regprocedure::text AS name, md5(pg_get_functiondef(p.oid)) ||
      coalesce((SELECT string_agg(a::text, ' ' ORDER BY a::text) FROM unnest(p.proacl) a), '') AS value
    FROM pg_proc p WHERE p.pronamespace::regnamespace::text IN ('public', 'private')
  UNION ALL SELECT 'relation ' || c.oid::regclass::text,
      c.relrowsecurity::text || coalesce((SELECT string_agg(a::text, ' ' ORDER BY a::text) FROM unnest(c.relacl) a), '')
    FROM pg_class c WHERE c.relnamespace::regnamespace::text IN ('public', 'private')
  UNION ALL SELECT 'column ' || a.attrelid::regclass::text || '.' || a.attname, format_type(a.atttypid, a.atttypmod) || a.attnotnull
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    WHERE c.relnamespace::regnamespace::text IN ('public', 'private') AND a.attnum > 0 AND NOT a.attisdropped
  UNION ALL SELECT 'constraint ' || c.conrelid::regclass::text || ' ' || c.conname, pg_get_constraintdef(c.oid)
    FROM pg_constraint c WHERE c.connamespace::regnamespace::text IN ('public', 'private')
  UNION ALL SELECT 'trigger ' || t.tgrelid::regclass::text || ' ' || t.tgname, pg_get_triggerdef(t.oid)
    FROM pg_trigger t WHERE NOT t.tgisinternal
  UNION ALL SELECT 'policy ' || p.tablename || ' ' || p.policyname, coalesce(p.qual, '') || coalesce(p.with_check, '')
    FROM pg_policies p`)).map(r => [r.name, r.value]))
const DESKTOP = ['function prepare_blueprint_sync_v1(jsonb)', 'function commit_blueprint_import_v1(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)']
const rest = value => Object.fromEntries(Object.entries(value).filter(([name]) => !DESKTOP.includes(name)))
const rows = (d, ...tables) => Promise.all(tables.map(table => d.sql(`SELECT t::text FROM ${table} t ORDER BY 1`)))

test('blueprints/004: the way back restores the previous functions and keeps the takeover closed', async t => {
  const { d, h, refused } = await start(t)
  await refused(syncWindowRollback, /WINDOW_ROLLBACK_REFUSED: 004 is not applied/)
  const a = await h.account('A-One')
  const x = await h.blueprint('X')
  await h.ok(a.session, 'set_blueprint_state_v1', await h.set(a.session, a.players[0], x, 'OWNED'))
  // The functions of 002, which the way back restores, refuse a web session as well.
  await h.fails(a.session, 'prepare_blueprint_sync_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
  await h.fails(a.session, 'commit_blueprint_import_v1', acquisition(await h.pin(a.desktop), a.players[0], guids.Y), 'AUTH_REQUIRED', 'RELOGIN')
  const before = await schema(d)
  const TABLES = ['public.player_blueprint_states', 'public.blueprint_events', 'public.blueprint_operations', 'public.game_accounts']
  const data = await rows(d, ...TABLES)

  await d.db.exec(syncWindowMigration)
  const pin = await h.pin(a.desktop)
  await d.db.exec(syncWindowRollback)
  const after = await schema(d)
  assert.deepEqual(rest(after), rest(before))
  for (const name of DESKTOP) {
    // Same function as before, but nobody in the application may call it.
    assert.equal(after[name].slice(0, 32), before[name].slice(0, 32), name)
    assert.doesNotMatch(after[name], /authenticated|anon|service_role/, name)
  }
  assert.deepEqual(await rows(d, ...TABLES), data)
  assert.equal((await d.rpc(a.desktop, 'prepare_blueprint_sync_v1', v1)).error.sqlstate, '42501')
  assert.equal((await d.rpc(a.desktop, 'commit_blueprint_import_v1', acquisition(pin, a.players[0], guids.Y))).error.sqlstate, '42501')
  // Reading, changes by hand and the switch go on; the web shows no release.
  assert.equal('acquisition_window' in await h.state(a.session), false)
  await h.ok(a.session, 'set_blueprint_state_v1', await h.set(a.session, a.players[0], x, 'REMOVED_BY_USER'))
  await h.ok(a.session, 'set_blueprint_sync_v1', { ...v1, p_operation_id: uuid7(), p_enabled: false })
  await h.ok(a.session, 'set_blueprint_sync_v1', { ...v1, p_operation_id: uuid7(), p_enabled: true })

  // Applied again: closed, the old pin is dead, and it works once it is opened.
  await d.db.exec(syncWindowMigration)
  await h.fails(a.desktop, 'commit_blueprint_import_v1', acquisition(pin, a.players[0], guids.Y), 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')
  await openRelease(d.sql)
  await h.fails(a.desktop, 'commit_blueprint_import_v1', acquisition(pin, a.players[0], guids.Y), 'SYNC_GENERATION_CHANGED', 'DISCARD')
  assert.equal((await h.commit(a.desktop, a.players[0], guids.Y)).results[0].effect, 'ADDED')

  // From the first release on there is no way back in the database. Closing
  // stops the takeover at once and keeps everything that is stored.
  await refused(syncWindowRollback, /WINDOW_ROLLBACK_REFUSED: a release was entered/)
  const held = await h.pin(a.desktop)
  await d.sql('SELECT private.blueprint_window_close()')
  await refused(syncWindowRollback, /WINDOW_ROLLBACK_REFUSED: a release was entered/)
  await h.fails(a.desktop, 'commit_blueprint_import_v1', acquisition(held, a.players[0], guids.Z), 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')
  assert.deepEqual((await h.state(a.session)).entries.map(e => [e.source_guid, e.state]).sort(),
    [[guids.X, 'REMOVED_BY_USER'], [guids.Y, 'OWNED']])
})

test('blueprints/004: a later function that uses it stops the way back', async t => {
  const { d, refused } = await start(t)
  await d.db.exec(syncWindowMigration)
  await d.db.exec(`CREATE FUNCTION public.later() RETURNS bigint LANGUAGE plpgsql AS $$
    BEGIN RETURN (SELECT max(sync_generation) FROM public.blueprint_accounts); END $$`)
  await refused(syncWindowRollback, /WINDOW_ROLLBACK_REFUSED: used by later\(\)/)
})

test('crews/002: the way back closes archived crews again and changes no membership', async t => {
  const { d, h, c, refused } = await start(t)
  for (const step of [syncWindowMigration, verificationMigration, crewHostedFixture, crewMigration]) await d.db.exec(step)
  await refused(archivedCrewRollback, /ROLLBACK_REFUSED: 002 is not applied/)
  const before = await schema(d)
  await d.db.exec(archivedCrewMigration)
  const [a, b, x] = [await h.account('A-One'), await h.account('B-One'), await h.account('C-One')]
  const crew = await c.create(a.session, 'Alt')
  for (const other of [b, x]) await c.join(a, crew, other, other.players[0])
  await c.archive(crew)
  await c.call(b.session, 'leave_crew_v1', { p_group_id: crew })
  const TABLES = ['public.groups', 'public.group_members', 'public.player_group_memberships', 'public.crew_audit_log', 'public.user_settings']
  const data = await rows(d, ...TABLES)

  await d.db.exec(archivedCrewRollback)
  assert.deepEqual(await schema(d), before)
  assert.deepEqual(await rows(d, ...TABLES), data, 'who left stays out, everybody else stays in')
  await c.refuse(x.session, 'leave_crew_v1', { p_group_id: crew }, 'CREW_ARCHIVED')
  assert.equal((await d.rpc(x.session, 'get_my_archived_crews_v1', v1)).error.sqlstate, '42883')

  await d.db.exec(archivedCrewMigration)
  await c.call(x.session, 'leave_crew_v1', { p_group_id: crew })
  assert.deepEqual((await d.sql('SELECT user_id FROM public.group_members WHERE group_id = $1', [crew])).map(m => m.user_id), [a.user.id])
})

test('phase 1: back in reverse order to the state without inventory, archive and release, then forward again', async t => {
  const { d, h, c, i, refused } = await start(t, true)
  const a = await h.account('A-One')
  const b = await h.account('B-One')
  const crew = await c.create(a.session, 'Rot')
  await h.join(a.session, crew, a.players[0])
  await c.join(a, crew, b, b.players[0])
  await h.ok(a.session, 'set_blueprint_state_v1', await h.set(a.session, a.players[0], await h.blueprint('X'), 'OWNED'))
  await d.sql(`INSERT INTO public.inventory (user_id, player_name, material, amount, amount_micro_scu, input_unit, quality, location_id)
    VALUES ($1, 'A-One', 'Agricium', 5, 5000000, 'SCU', 700, $2)`, [a.user.id, await i.location()])
  const TABLES = ['public.player_blueprint_states', 'public.group_members', 'public.player_group_memberships', 'public.game_accounts']
  const data = await rows(d, ...TABLES)

  for (const script of [inventoryRollback, archivedCrewRollback, syncWindowRollback]) await d.db.exec(script)
  assert.deepEqual(await rows(d, ...TABLES), data)
  assert.deepEqual((await d.sql('SELECT amount::float AS amount FROM public.inventory')).map(l => l.amount), [5])
  assert.deepEqual((await h.groups(b.session, crew, b.players[0])).available, ['X'], 'blueprints and crews go on')

  for (const step of [syncWindowMigration, archivedCrewMigration, inventoryMigrations.at(-1)]) await d.db.exec(step)
  assert.equal((await h.state(a.session)).acquisition_window, null)
  const [old] = (await i.own(a.session)).unassigned
  await h.ok(a.session, 'assign_inventory_lots_v1',
    { ...v1, p_operation_id: uuid7(), p_game_account_id: a.players[0], p_lot_ids: [old.inventory_id] })
  await i.setPrivate(a.session, a.players[0], old.inventory_id, false)
  assert.equal(await i.total(b, crew), 5)
  // With the first lot of a player the inventory cannot go back; the others still can.
  await refused(inventoryRollback, /INVENTORY_ROLLBACK_REFUSED/)
  for (const script of [archivedCrewRollback, syncWindowRollback]) await d.db.exec(script)
  assert.equal(await i.total(b, crew), 5)
})

// SYNC-004-01: what the migrations leave behind releases nothing.
test('without a release and without the registered desktop client nothing is taken over automatically', async t => {
  const { d, h } = await start(t, true)
  const EMPTY = 'SELECT 1 FROM private.blueprint_release_windows UNION ALL SELECT 1 FROM private.blueprint_desktop_client'
  assert.deepEqual(await d.sql(EMPTY), [], 'the migrations register and release nothing')
  const a = await h.account('A-One')
  const { desktop } = a
  const [{ client_id: client }] = await d.sql('DELETE FROM private.blueprint_desktop_client RETURNING client_id')
  const register = () => d.sql('INSERT INTO private.blueprint_desktop_client (client_id) VALUES ($1)', [client])
  const attempt = async session => {
    const prepared = await d.rpc(session, 'prepare_blueprint_sync_v1', v1)
    if (prepared.error) return prepared.error.code
    const { data, error } = await d.rpc(session, 'commit_blueprint_import_v1', acquisition(prepared.data.read_pin, a.players[0]))
    return error?.code ?? data.results[0].effect
  }
  const stored = async () => (await h.counts(a.user)).states
  assert.deepEqual(await d.sql(EMPTY), [])

  // Neither of both, then each one alone.
  assert.deepEqual([await attempt(desktop), await attempt(a.session)], ['AUTH_REQUIRED', 'AUTH_REQUIRED'])
  await register()
  assert.deepEqual([await attempt(desktop), await stored()], ['ACQUISITION_WINDOW_CLOSED', 0])
  await d.sql('DELETE FROM private.blueprint_desktop_client')
  await openRelease(d.sql)
  assert.deepEqual([await attempt(desktop), await stored()], ['AUTH_REQUIRED', 0])
  // Only both together open the path, and only for the desktop.
  await register()
  assert.deepEqual([await attempt(a.session), await stored()], ['AUTH_REQUIRED', 0])
  assert.deepEqual([await attempt(desktop), await stored()], ['ADDED', 1])
  // No application role can enter a release or a client itself.
  for (const session of [a.session, desktop]) {
    for (const table of ['blueprint_desktop_client', 'blueprint_release_windows']) assert.ok((await d.select(session, table)).error, table)
  }
  assert.deepEqual(await d.sql(`SELECT r, f::text FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r,
    unnest(ARRAY['private.blueprint_window_open(text,timestamptz,text,timestamptz)', 'private.blueprint_window_extend(timestamptz)',
      'private.blueprint_window_close()']) f WHERE has_function_privilege(r, f, 'EXECUTE')
    UNION ALL SELECT r, t::text FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r,
    unnest(ARRAY['private.blueprint_desktop_client', 'private.blueprint_release_windows']) t
    WHERE has_table_privilege(r, t, 'SELECT, INSERT, UPDATE, DELETE')`), [])
})
