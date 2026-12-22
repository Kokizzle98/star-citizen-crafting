import assert from 'node:assert/strict'
import test from 'node:test'
import { createPlayerMigration, createSyncDriver, guids, syncMigration, syncRollback, syncSwitchMigration, syncWindowMigration, verificationMigration } from './blueprint-sync-fixture.mjs'
import { helpers } from './blueprint-sync-scenarios.mjs'

// The switch from the previous ownership table (001) to the player-bound state
// (002), with synthetic previous rows. The one rule: nobody may write
// successfully and then read a different state.

const LEGACY = ['mark_blueprint_owned', 'unmark_blueprint_owned', 'get_active_crew_blueprint_status']

/** A database before 002: five accounts with 14 previous rows, one crew. */
async function before(t) {
  const d = await createSyncDriver([])
  t.after(() => d.db.close())
  const ids = Object.fromEntries((await d.sql('SELECT id, source_guid FROM public.blueprints')).map(b => [b.source_guid, b.id]))
  const [x, y, z] = [ids[guids.X], ids[guids.Y], ids[guids.Z]]
  const users = []
  for (let i = 0; i < 5; i++) {
    const user = await d.createUser(`Synth-Old-${i}`)
    const session = await d.login(user)
    for (const id of i < 4 ? [x, y, z] : [x, y]) assert.ok('data' in await d.rpc(session, 'mark_blueprint_owned', { p_blueprint_id: id }))
    users.push({ user, session })
  }
  const rows = () => d.sql('SELECT * FROM public.user_blueprint_ownership ORDER BY user_id, blueprint_id')
  assert.equal((await rows()).length, 14)
  const definitions = () => d.sql(`SELECT oid::regprocedure::text AS name, pg_get_functiondef(oid) AS body, proacl::text AS acl
    FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = ANY ($1) ORDER BY 1`, [LEGACY])
  const objects = async () => (await d.sql(`
    SELECT 'function ' || p.oid::regprocedure::text AS name FROM pg_proc p WHERE p.pronamespace::regnamespace::text IN ('public', 'private')
    UNION ALL SELECT 'relation ' || c.oid::regclass::text FROM pg_class c WHERE c.relnamespace::regnamespace::text IN ('public', 'private')
    UNION ALL SELECT 'constraint ' || c.conrelid::regclass::text || ' ' || c.conname FROM pg_constraint c
      WHERE c.connamespace::regnamespace::text IN ('public', 'private')
    UNION ALL SELECT 'trigger ' || t.tgrelid::regclass::text || ' ' || t.tgname FROM pg_trigger t WHERE NOT t.tgisinternal
    ORDER BY 1`)).map(r => r.name)
  /** What the previous web version does on this page: read, switch one on and off, read the crew. */
  const oldWeb = async ({ session }) => ({
    read: await d.select(session, 'user_blueprint_ownership'),
    mark: await d.rpc(session, 'mark_blueprint_owned', { p_blueprint_id: x }),
    unmark: await d.rpc(session, 'unmark_blueprint_owned', { p_blueprint_id: x }),
    crew: await d.rpc(session, 'get_active_crew_blueprint_status'),
  })
  return { d, h: helpers(d), x, y, z, users, rows, definitions, objects, oldWeb }
}

test('previous web and new web on the previous schema', async t => {
  const { d, x, users, rows, oldWeb } = await before(t)
  const answers = await oldWeb(users[0])
  assert.equal(answers.read.data.length, 3)
  assert.ok('data' in answers.mark && 'data' in answers.unmark)
  assert.equal((await rows()).length, 13, 'the previous web reads and writes the same rows')
  // The new web came too early: it reads nothing, writes nothing, claims nothing.
  assert.equal((await d.rpc(users[0].session, 'get_blueprint_state_v1', { p_contract_version: 1 })).error.sqlstate, '42883')
  assert.equal((await d.rpc(users[0].session, 'set_blueprint_state_v1', { p_blueprint_id: x })).error.sqlstate, '42883')
  assert.equal((await rows()).length, 13)
})

test('the switch takes no previous row over, keeps every one, and closes the previous way completely', async t => {
  const { d, h, x, users, rows, oldWeb } = await before(t)
  const kept = await rows()
  await d.db.exec(syncMigration)
  assert.deepEqual(await rows(), kept)
  for (const old of users) {
    // A browser that was open during the switch still runs the previous version.
    const answers = await oldWeb(old)
    assert.equal(answers.read.error.sqlstate, '42501')
    for (const name of ['mark', 'unmark', 'crew']) assert.equal(answers[name].error.code, 'CLIENT_UPGRADE_REQUIRED', name)
    const state = await h.state(old.session)
    assert.deepEqual([state.entries, state.players, state.account_revision], [[], [], 0], 'the new state starts empty')
  }
  assert.deepEqual(await rows(), kept)

  // A previous function that already ran while the switch happened cannot write late.
  for (const statement of ['INSERT INTO public.user_blueprint_ownership (user_id, blueprint_id, provenance) VALUES ($1, $2, \'MANUAL\') ON CONFLICT DO NOTHING',
    'DELETE FROM public.user_blueprint_ownership WHERE user_id = $1 AND blueprint_id = $2']) {
    await assert.rejects(d.sql(statement, [users[4].user.id, x]), /CLIENT_UPGRADE_REQUIRED/)
  }
  assert.deepEqual(await rows(), kept)

  // The new web writes and reads one state.
  const [a] = users
  await h.ok(a.session, 'set_blueprint_state_v1', await h.set(a.session, 'UNASSIGNED', x, 'OWNED'))
  assert.deepEqual((await h.state(a.session)).entries.map(e => [e.blueprint_id, e.state]), [[x, 'OWNED']])
  assert.deepEqual(await rows(), kept)

  // Deleting an account still removes everything that belongs to it.
  await d.sql('DELETE FROM auth.users WHERE id = $1', [a.user.id])
  assert.equal((await rows()).length, 11)
  assert.equal((await d.sql('SELECT count(*)::int AS n FROM public.player_blueprint_states'))[0].n, 0)
})

test('a second run and a run that breaks off change nothing', async t => {
  const { d, h, x, users, rows, definitions, objects, oldWeb } = await before(t)
  const [kept, functions, schema] = [await rows(), await definitions(), await objects()]
  // The last statement before COMMIT fails: the whole switch is undone.
  const broken = syncMigration.replace(/\nCOMMIT;\s*$/, '\nSELECT 1 / 0;\nCOMMIT;\n')
  assert.notEqual(broken, syncMigration)
  await assert.rejects(d.db.exec(broken), /division by zero/)
  await d.db.exec('ROLLBACK')
  assert.deepEqual([await rows(), await definitions(), await objects()], [kept, functions, schema])
  assert.equal((await oldWeb(users[4])).read.data.length, 2, 'the previous web goes on')

  const current = await rows()
  await d.db.exec(syncMigration)
  const [{ session }] = users
  await h.ok(session, 'set_blueprint_state_v1', await h.set(session, 'UNASSIGNED', x, 'OWNED'))
  const [state, after, closed] = [await h.state(session), await objects(), await definitions()]
  await assert.rejects(d.db.exec(syncMigration), /BLUEPRINT_SYNC_ALREADY_APPLIED/)
  await d.db.exec('ROLLBACK')
  assert.deepEqual([(await h.state(session)).entries, await objects(), await definitions(), await rows()],
    [state.entries, after, closed, current])
})

test('the way back exists until the first change and restores the previous state exactly', async t => {
  const { d, h, users, rows, definitions, objects, oldWeb } = await before(t)
  const refused = async pattern => {
    await assert.rejects(d.db.exec(syncRollback), pattern)
    await d.db.exec('ROLLBACK')
  }
  await refused(/ROLLBACK_REFUSED: 002 is not applied/)
  const [kept, functions, schema] = [await rows(), await definitions(), await objects()]
  await d.db.exec(syncMigration)
  await h.state(users[0].session) // reading is no change
  await d.db.exec(syncRollback)
  assert.deepEqual([await rows(), await definitions(), await objects()], [kept, functions, schema])
  const answers = await oldWeb(users[0])
  assert.equal(answers.read.data.length, 3)
  for (const name of ['mark', 'unmark']) assert.ok('data' in answers[name], name)
  // And the switch can be made again.
  await d.db.exec(syncMigration)
  assert.deepEqual((await h.state(users[0].session)).entries, [])
  await d.db.exec(syncSwitchMigration)
  await refused(/ROLLBACK_REFUSED: used by .*set_blueprint_sync_v1/)
  await d.db.exec(syncWindowMigration)
  await d.db.exec(verificationMigration)
  await refused(/ROLLBACK_REFUSED: used by/)
  // Everything above it still works, and 004 released nothing.
  assert.equal((await h.state(users[0].session)).acquisition_window, null)
})

test('after the first change there is no way back in the database; the new entries stay and come back with the new web', async t => {
  for (const kind of ['blueprint', 'player']) {
    const { d, h, x, users, rows, oldWeb } = await before(t)
    await d.db.exec(syncMigration)
    const [{ session }] = users
    if (kind === 'blueprint') await h.ok(session, 'set_blueprint_state_v1', await h.set(session, 'UNASSIGNED', x, 'OWNED'))
    else {
      await d.db.exec(createPlayerMigration)
      await h.addPlayer(session, 'Synth-New')
    }
    const [state, kept] = [await h.state(session), await rows()]
    await assert.rejects(d.db.exec(syncRollback), /ROLLBACK_REFUSED: the new state is in use/)
    await d.db.exec('ROLLBACK')

    // Only the web goes back: the previous version shows and changes nothing.
    const answers = await oldWeb(users[0])
    for (const name of Object.keys(answers)) assert.ok(answers[name].error, name)
    assert.deepEqual(await rows(), kept)
    // The new web again: everything is there.
    const again = await h.state(session)
    assert.deepEqual([again.entries, again.players, again.account_revision], [state.entries, state.players, state.account_revision])
  }
})
