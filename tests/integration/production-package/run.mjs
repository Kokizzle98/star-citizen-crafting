// The Production package of release 01 on a real PostgreSQL 17, synthetic data
// only: success on a database as Production is described in README.md of the
// package (before 002, function bodies with CR LF, narrow default rights), a stop
// after every step, the backup with the complete way back, and the partial way
// back. Start: node --test tests/integration/production-package/run.mjs

import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { PROFILE, here } from '../../../database/packages/release-01-production/build.mjs'
import { readInputs } from '../../../database/packages/phase1-develop/build.mjs'
import { uuid } from '../../blueprint-db-fixture.mjs'
import { LOTS, OWNERSHIP_ROWS, prepare, startPostgres17 } from '../develop-package/postgres17.mjs'

const migrations = new URL('../../../database/migrations/', import.meta.url)
const file = async name => (await readFile(new URL(name, migrations), 'utf8')).replaceAll('\r\n', '\n')
const own = async name => (await readFile(path.join(here, name), 'utf8')).replaceAll('\r\n', '\n')
const PACKAGE = await own('release-01-production.sql')
const STATUS = await own('release-01-production-status.sql')
const WAY_BACK = await own('way-back.sql')
const STEPS = PROFILE.inputs.length

// What a hosted project adds: rows of a table stay, new ones get only rights that read and write nothing,
// a function behind an event trigger, and the bodies of older functions with CR LF.
const hosted = `
  CREATE TABLE public.user_app_roles (user_id uuid, role text);
  CREATE FUNCTION public.is_current_user_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$ SELECT false $$;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLES TO anon, authenticated, service_role;
  CREATE FUNCTION public.synthetic_enable_rls() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN END $$;
  INSERT INTO public.scmdb_blueprint_datasets (source, channel, version, catalog_source_file, reward_source_file, status,
      blueprint_total, blueprint_valid, blueprint_review_required, reward_total, duplicate_source_rows)
    VALUES ('SCMDB', 'LIVE', '0.0.1-live.1', 'synthetic', 'synthetic', 'SUPERSEDED', 0, 0, 0, 0, 0);`
const crlf = `DO $$ DECLARE v text; BEGIN
  FOR v IN SELECT pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace)
    AND p.prokind = 'f' AND p.proname NOT IN ('sync_scmdb_blueprint_catalog', 'mark_blueprint_owned', 'unmark_blueprint_owned') LOOP
    EXECUTE replace(v, E'\\n', E'\\r\\n');
  END LOOP; END $$;`

let pg, start
before(async () => {
  pg = await startPostgres17()
  start = await prepare(pg, 'production', { rights: 'none', varied: true })
  for (const text of [hosted, await file('desktop/001_desktop_asset_access.sql'), await file('ops/001_keepalive.sql'), crlf]) await pg.must(start, text)
  await pg.must(start, `CREATE EVENT TRIGGER synthetic_rls ON ddl_command_end EXECUTE FUNCTION public.synthetic_enable_rls();`)
  assert.ok(Number(await pg.must(start, `SELECT count(*) FROM pg_proc WHERE prosrc LIKE E'%\\r%' AND proname = 'get_active_group_inventory';`)) > 0, 'CR LF as in Production')
})
after(() => pg?.stop())

/** What the operator adds to the binding by hand. */
const CONFIRMED = changes => Object.entries({
  target: 'PRODUCTION', write_pause: 'CONFIRMED', ownership_rows: OWNERSHIP_ROWS, lots: LOTS, sequence_rights: 'NONE', ...changes,
}).map(([k, v]) => `SET vector.package_${k} = '${v}';\n`).join('')
async function fresh(changes = {}) {
  const database = await pg.copy(start)
  const read = await pg.must(database, STATUS)
  assert.match(read, /^-- state: UNBOUND OLD$/m)
  return { database, dump: await pg.dump(database), binding: `${read}\n${CONFIRMED(changes)}` }
}
const state = async ({ database, binding }) => /^-- state: (.*)$/m.exec(await pg.must(database, `${binding}${STATUS}`))[1]
async function applied(run) {
  const { status, err } = await pg.psql(run.database, `${run.binding}${PACKAGE}`)
  assert.equal(status, 0, err)
  assert.equal(await state(run), 'NEW')
}
async function refused(run, text, pattern) {
  const { status, err } = await pg.psql(run.database, text)
  assert.notEqual(status, 0)
  assert.match(err, pattern)
}

test('the package leaves exactly what the thirteen files leave one after another', async () => {
  const run = await fresh()
  const single = await pg.copy(start)
  const started = performance.now()
  await applied(run)
  assert.ok(performance.now() - started < 60_000)
  for (const { text } of readInputs(PROFILE.base, PROFILE.inputs)) await pg.must(single, text)
  // The ids and the ages of the catalog contents are drawn anew in each run.
  const comparable = dump => dump.replace(/(COPY private\.blueprint_catalog_contents[^\n]*\n)[\s\S]*?\n\\\.\n/, '$1')
  assert.equal(comparable(await pg.dump(run.database)), comparable(await pg.dump(single)))
  for (const name of ['005_create_player_generated_handle', '007_live_hotfix_sources_v1', '008_safeupdate_publication_v1', '009_blueprint_index_v1', '010_content_session_v1']) {
    assert.match(await pg.must(run.database, await file(`blueprints/${name}.check.sql`)), new RegExp(`AFTER_${name.slice(0, 3)}|\\|t$|^t$`, 'm'), name)
  }
  await refused(run, `${run.binding}${PACKAGE}`, /ALREADY_APPLIED/)
  // BS-CUT-01: the previous entries stay as rows and nobody of the application reads them.
  assert.equal(await pg.must(run.database, 'SELECT count(*) FROM public.user_blueprint_ownership;'), String(OWNERSHIP_ROWS))
  assert.equal(await pg.must(run.database, 'SELECT count(*) FROM public.player_blueprint_states;'), '0')
  assert.equal(await pg.must(run.database, `SELECT count(*) FROM private.blueprint_desktop_client;`), '0')
  assert.equal(await pg.must(run.database, `SELECT count(*) FROM private.blueprint_release_windows;`), '0', 'no window comes along')
})

test('refused before the first step: the DEVELOP binding, no write pause, other counts, a change after the binding', async () => {
  for (const [changes, pattern] of [
    [{ target: 'DEVELOP' }, /TARGET_NOT_CONFIRMED/], [{ write_pause: 'NO' }, /WRITE_PAUSE_NOT_CONFIRMED/],
    [{ lots: LOTS + 1 }, /UNEXPECTED_COUNTS/], [{ system: '1' }, /WRONG_TARGET/],
  ]) {
    const run = await fresh(changes)
    await refused(run, `${run.binding}${PACKAGE}`, pattern)
    assert.equal(await pg.dump(run.database), run.dump)
  }
  const run = await fresh()
  await pg.must(run.database, `UPDATE public.inventory SET quality = 999 WHERE id = (SELECT min(id) FROM public.inventory);`)
  await refused(run, `${run.binding}${PACKAGE}`, /ROWS_CHANGED/)
})

test('an account with the same active player twice stops the package without a change', async () => {
  const database = await pg.copy(start)
  await pg.must(database, `ALTER TABLE public.game_accounts DROP CONSTRAINT IF EXISTS game_accounts_user_id_game_code_normalized_handle_key;
    INSERT INTO public.game_accounts (user_id, game_code, handle, verification_status, is_primary)
    SELECT user_id, game_code, ' ' || upper(handle), 'UNVERIFIED', false FROM public.game_accounts WHERE user_id = '${uuid(2)}';`)
  const [dump, binding] = [await pg.dump(database), `${await pg.must(database, STATUS)}\n${CONFIRMED({})}`]
  await refused({ database }, `${binding}${PACKAGE}`, /ERROR/)
  assert.equal(await pg.dump(database), dump)
})

test('a stop after each of the thirteen steps takes everything back', async () => {
  const run = await fresh()
  for (let step = 1; step <= STEPS; step++) {
    const marker = `-- <<< end of step ${step}\n`
    assert.equal(PACKAGE.split(marker).length, 2)
    await refused(run, `${run.binding}${PACKAGE.replace(marker, `SELECT 1/0;\n${marker}`)}`, /division by zero/)
    assert.equal(await pg.dump(run.database), run.dump, `step ${step}`)
  }
  assert.equal(await state(run), 'OLD')
  await applied(run)
})

/** The backup as the instructions write it: application schemas with rows, without what the target keeps. */
async function backup(database, name) {
  await pg.exec('pg_dump', '-h', '127.0.0.1', '-U', 'postgres', '-d', database, '-Fc', '-n', 'public', '-n', 'private', '-f', `/tmp/${name}.dump`)
  const { stdout } = await pg.exec('sh', '-c', `pg_restore -l /tmp/${name}.dump | grep -vE ' SCHEMA |DEFAULT ACL .* supabase_admin|(FUNCTION|ACL) public (FUNCTION )?(synthetic_enable_rls|rls_auto_enable)' > /tmp/${name}.list
    pg_restore -L /tmp/${name}.list -f /tmp/${name}.sql /tmp/${name}.dump && cat /tmp/${name}.sql`)
  return stdout
}
const wayBack = (run, saved) => `${run.binding}SET vector.package_way_back = 'BACKUP_FOLLOWS';\nBEGIN;\n${WAY_BACK}\n${saved}\nCOMMIT;\n`

test('complete way back: before the first booking the backup restores exactly the previous state', async () => {
  const run = await fresh()
  const saved = await backup(run.database, 'before')
  await applied(run)

  await refused(run, wayBack({ ...run, binding: run.binding.replace("'PRODUCTION'", "'DEVELOP'") }, saved), /WAY_BACK_REFUSED: BINDING/)
  const changed = await pg.dump(run.database)
  await refused(run, wayBack(run, `${saved}\nSELECT 1/0;`), /division by zero/)
  assert.equal(await pg.dump(run.database), changed, 'a backup that does not load changes nothing')

  // Started with files, exactly as README.md of the package says.
  for (const [name, text] of [['binding', run.binding], ['way-back', WAY_BACK]]) await pg.write(`/tmp/${name}.sql`, text)
  await pg.exec('psql', '-h', '127.0.0.1', '-U', 'postgres', '-d', run.database, '-X', '-v', 'ON_ERROR_STOP=1', '-f', '/tmp/binding.sql',
    '-c', "SET vector.package_way_back = 'BACKUP_FOLLOWS'", '-c', 'BEGIN', '-f', '/tmp/way-back.sql', '-f', '/tmp/before.sql', '-c', 'COMMIT')
  // The text of definitions first, because it names the difference.
  assert.deepEqual((await pg.dump(run.database)).split('\n'), run.dump.split('\n'))
  assert.equal(await state(run), 'OLD', 'definitions, rights and rows as in the binding')
  await applied(run)
})

test('from the first new booking on there is no complete way back', async () => {
  const run = await fresh()
  const saved = await backup(run.database, 'booked')
  await applied(run)
  await pg.must(run.database, `UPDATE public.inventory SET game_account_id = (SELECT id FROM public.game_accounts g WHERE g.user_id = inventory.user_id)
    WHERE id = (SELECT min(id) FROM public.inventory);`)
  const booked = await pg.dump(run.database)
  await refused(run, wayBack(run, saved), /WAY_BACK_REFUSED: lots of players exist/)
  await refused(run, await file('inventory/005_rollback.sql'), /INVENTORY_ROLLBACK_REFUSED/)
  assert.equal(await pg.dump(run.database), booked)
})

test('partial way back: the scripts of the single files run in reverse order and forward again', async () => {
  const run = await fresh()
  await applied(run)
  const names = ['blueprints/010', 'blueprints/009', 'blueprints/008', 'blueprints/007', 'blueprints/006', 'blueprints/005', 'inventory/005', 'crews/002', 'blueprints/004']
  for (const name of names) {
    const [folder, number] = name.split('/')
    const found = (await readdir(new URL(`${folder}/`, migrations))).filter(entry => entry.startsWith(number) && entry.endsWith('rollback.sql'))
    assert.equal(found.length, 1, name)
    await pg.must(run.database, await file(`${folder}/${found[0]}`))
  }
  assert.equal(await pg.must(run.database, 'SELECT count(*) FROM public.inventory;'), String(LOTS))
  for (const { path: name, text } of readInputs(PROFILE.base, PROFILE.inputs)) {
    if (/blueprints\/00[23]|identity|crews\/001/.test(name)) continue
    await pg.must(run.database, text)
  }
  assert.equal(await state(run), 'NEW')
})
