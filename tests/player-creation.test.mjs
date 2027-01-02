import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  createPlayerCheck, createPlayerMigration, createPlayerRollback, createSyncDriver, syncMigration,
} from './blueprint-sync-fixture.mjs'
import { helpers } from './blueprint-sync-scenarios.mjs'
import { crewHelpers } from './crew-management-scenarios.mjs'
import { createInventoryDriver } from './inventory-local-fixture.mjs'
import { inventoryHelpers } from './inventory-player-scenarios.mjs'
import { create, twoAccounts } from './player-creation-scenario.mjs'

// blueprints/005: create_player_v1 on a table whose normalized_handle is
// computed by the database. All data is synthetic.

const CODE = /cannot insert a non-DEFAULT value into column "normalized_handle"/
const definition = text => /CREATE (?:OR REPLACE )?(FUNCTION public\.create_player_v1\([\s\S]*?\n\$\$;)/.exec(text)[1]
const facts = async d => (await d.sql(`SELECT pg_get_functiondef(p.oid) AS text, p.proacl::text AS acl, p.proowner AS owner,
  (SELECT count(*)::int FROM pg_proc) AS functions FROM pg_proc p WHERE p.proname = 'create_player_v1'`))[0]

async function before(t, change) {
  const d = await createSyncDriver([syncMigration])
  t.after(() => d.db.close())
  if (change) await d.db.exec(change)
  const refused = async (script, pattern) => {
    const kept = await facts(d)
    await assert.rejects(d.db.exec(script), pattern)
    await d.db.exec('ROLLBACK')
    assert.deepEqual(await facts(d), kept)
  }
  const state = async () => (await d.db.exec(createPlayerCheck)).flatMap(r => r.rows).find(r => r.state)
  return { d, h: helpers(d), refused, state }
}

test('one value differs from 002, and the way back is the text of 002', () => {
  const old = definition(syncMigration)
  assert.equal(old.split('pg_catalog.lower(v_handle), \'UNVERIFIED\'').length, 2)
  assert.equal(definition(createPlayerMigration), old.replace('pg_catalog.lower(v_handle), \'UNVERIFIED\'', 'DEFAULT, \'UNVERIFIED\''))
  assert.equal(definition(createPlayerRollback), old)
})

test('002 alone fails with 428C9; 005 corrects it and keeps owner, rights and definition', async t => {
  const { d, h, refused, state } = await before(t)
  const a = await h.person()
  const fails = async () => {
    const error = await h.fails(a.session, 'create_player_v1', create('Synth-One'),
      'cannot insert a non-DEFAULT value into column "normalized_handle"')
    assert.equal(error.sqlstate, '428C9')
    assert.deepEqual(await d.sql('SELECT id FROM public.game_accounts'), [])
  }
  await fails()
  const old = await facts(d)
  assert.deepEqual([(await state()).state, (await state()).other_generated], ['BEFORE_005', null])
  await refused(createPlayerRollback, /CREATE_PLAYER_ROLLBACK_REFUSED: 005 is not applied/)
  await refused(createPlayerMigration.replace(/\nCOMMIT;\s*$/, '\nSELECT 1 / 0;\nCOMMIT;\n'), /division by zero/)

  await d.db.exec(createPlayerMigration)
  const now = await facts(d)
  assert.deepEqual({ ...now, text: '' }, { ...old, text: '' })
  assert.equal(now.text, old.text.replace("pg_catalog.lower(v_handle), 'UNVERIFIED'", "DEFAULT, 'UNVERIFIED'"))
  assert.equal((await state()).state, 'AFTER_005')
  await d.db.exec('CREATE TABLE public.synthetic (a text, b text GENERATED ALWAYS AS (upper(a)) STORED)')
  assert.deepEqual((await state()).other_generated, ['synthetic.b'])
  await refused(createPlayerMigration, /CREATE_PLAYER_ALREADY_CORRECTED/)

  await d.db.exec(createPlayerRollback)
  assert.deepEqual(await facts(d), old)
  await fails()
  await d.db.exec(createPlayerMigration)
  await h.addPlayer(a.session, 'Synth-One')
  // The way back with a player: it stays, only creating fails again.
  await d.db.exec(createPlayerRollback)
  assert.equal((await h.state(a.session)).players.length, 1)
  assert.match((await d.rpc(a.session, 'create_player_v1', create('Synth-Two'))).error.code, CODE)
})

test('stops on another table or function and changes nothing', async t => {
  const column = definition => `ALTER TABLE public.game_accounts DROP COLUMN normalized_handle;
    ALTER TABLE public.game_accounts ADD COLUMN normalized_handle ${definition};`
  const cases = {
    'a plain column would stay empty': [column('text'), /columns of game_accounts are .*normalized_handle text - -/],
    'another rule': [column('text GENERATED ALWAYS AS (lower(handle)) STORED'), /normalized_handle text s lower\(handle\)/],
    'another type': [column('varchar(60) GENERATED ALWAYS AS (lower(btrim(handle))) STORED'), /normalized_handle character varying\(60\)/],
    'column missing': ['ALTER TABLE public.game_accounts DROP COLUMN normalized_handle;', /columns of game_accounts/],
    'another function text': [`DO $$ BEGIN EXECUTE replace(pg_get_functiondef('public.create_player_v1(jsonb,jsonb,jsonb)'::regprocedure),
      '>= 5', '>= 6'); END $$;`, /create_player_v1 is not the one of 002/],
    'not SECURITY DEFINER': ['ALTER FUNCTION public.create_player_v1(jsonb, jsonb, jsonb) SECURITY INVOKER;', /unexpected owner, SECURITY DEFINER/],
    'another search_path': ['ALTER FUNCTION public.create_player_v1(jsonb, jsonb, jsonb) SET search_path = public;', /or search_path/],
    'function missing': ['DROP FUNCTION public.create_player_v1(jsonb, jsonb, jsonb);', /create_player_v1 is missing/, true],
  }
  for (const [name, [change, pattern, gone]] of Object.entries(cases)) {
    await t.test(name, async t => {
      const { d, refused, state } = await before(t, change)
      assert.equal((await state()).state, 'UNCLEAR')
      if (!gone) await refused(createPlayerMigration, pattern)
      else await assert.rejects(d.db.exec(createPlayerMigration), pattern)
    })
  }
  await t.test('rights are not judged by the migration but shown by the check', async t => {
    const { state } = await before(t, 'GRANT EXECUTE ON FUNCTION public.create_player_v1(jsonb, jsonb, jsonb) TO anon;')
    assert.deepEqual([(await state()).state, (await state()).callers], ['UNCLEAR', ['anon', 'authenticated']])
  })
})

test('no other statement of the repository writes a value into the column', async () => {
  for (const name of ['blueprints/004_blueprint_sync_window_v1', 'blueprints/003_blueprint_sync_switch_v1', 'identity/001_rsi_profile_verification',
    'crews/001_crew_management_v1', 'crews/002_archived_crew_leave_v1', 'inventory/005_player_lots_and_private']) {
    const text = await readFile(new URL(`../database/migrations/${name}.sql`, import.meta.url), 'utf8')
    assert.doesNotMatch(text, /INSERT INTO public\.game_accounts/, name)
    for (const [update] of text.matchAll(/UPDATE public\.game_accounts[^;]*;/g)) assert.doesNotMatch(update, /normalized_handle\s*=/, name)
  }
  assert.equal(syncMigration.split('INSERT INTO public.game_accounts').length, 2)
})

test('two accounts from the first player to signing in again', async t => {
  const d = await createInventoryDriver()
  t.after(() => d.db.close())
  const h = helpers(d)
  await twoAccounts(d, h, crewHelpers(d, h), inventoryHelpers(d, h))
})
