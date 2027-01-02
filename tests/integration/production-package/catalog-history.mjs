// The complete way back of release 01 after the first catalog reference and after the
// first real publication, on PostgreSQL 17 with synthetic data only. Publications run
// as `anon` with safeupdate, as through the hosted API. The guard of the operator's
// private runner (event trigger for RLS, end of the write pause) has a stand-in here.
// Start: node --test tests/integration/production-package/catalog-history.mjs

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import * as fixture from '../../blueprint-sync-fixture.mjs'
import { label } from '../../catalog-reference-fixture.mjs'
import { go, referenced, workFolder } from '../../catalog-reference-scenarios.mjs'
import { restore, run, state, status as active, token } from '../../scmdb-publication-scenarios.mjs'
import { Refused } from '../../../scripts/scmdb-publish/publish.mjs'
import { LOTS, OWNERSHIP_ROWS, prepare, startPostgres17 } from '../develop-package/postgres17.mjs'

const { catalogReferenceCheck: CHECK, catalogReferenceMigration: MIGRATION, catalogReferenceRollback: BACK } = fixture
const own = async name => (await readFile(new URL(`../../../database/packages/release-01-production/${name}`, import.meta.url), 'utf8')).replaceAll('\r\n', '\n')
const [PACKAGE, STATUS, WAY_BACK, KEEP, RETURN, PUBLISHED, PROVED] = await Promise.all(['release-01-production.sql',
  'release-01-production-status.sql', 'way-back.sql', 'history-keep.sql', 'history-return.sql', 'published-before.sql', 'published-after.sql'].map(own))
const to = { target: 'PRODUCTION' }

const hosted = `
  CREATE FUNCTION public.synthetic_enable_rls() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN END $$;
  CREATE EVENT TRIGGER synthetic_rls ON ddl_command_end EXECUTE FUNCTION public.synthetic_enable_rls();`
const GUARD = `DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_event_trigger e WHERE e.evtname = 'synthetic_rls' AND e.evtenabled = 'O') THEN RAISE EXCEPTION 'GUARD_RLS'; END IF;
  IF (clock_timestamp() < current_setting('vector.package_pause_until', true)::timestamptz) IS NOT TRUE THEN RAISE EXCEPTION 'GUARD_PAUSE'; END IF;
END $$;\n`
const pause = (minutes = 30) => `SET vector.package_pause_until = '${new Date(Date.now() + minutes * 60_000).toISOString()}';\n`

let pg, start
before(async () => {
  pg = await startPostgres17()
  start = await prepare(pg, 'production', { rights: 'none', varied: true })
  await pg.must(start, hosted)
})
after(async () => { await pg?.stop(); await rm(workFolder, { recursive: true, force: true }) })

const literal = v => v === null ? 'NULL' : Array.isArray(v) ? `ARRAY[${v.map(literal).join(', ')}]::text[]`
  : typeof v === 'object' ? `${literal(JSON.stringify(v))}::jsonb` : typeof v === 'string' ? `'${v.replaceAll("'", "''")}'` : String(v)

/** Production before the package, its binding and the fresh backup of the write pause. */
async function open() {
  const database = await pg.copy(start)
  const binding = `${await pg.must(database, STATUS)}\n${Object.entries({ target: 'PRODUCTION', write_pause: 'CONFIRMED',
    ownership_rows: OWNERSHIP_ROWS, lots: LOTS, sequence_rights: 'NONE' }).map(([k, v]) => `SET vector.package_${k} = '${v}';`).join('\n')}\n`
  await pg.exec('pg_dump', '-h', '127.0.0.1', '-U', 'postgres', '-d', database, '-Fc', '-n', 'public', '-n', 'private', '-f', `/tmp/${database}.dump`)
  const { stdout: saved } = await pg.exec('sh', '-c', `pg_restore -l /tmp/${database}.dump | grep -vE ' SCHEMA |DEFAULT ACL .* supabase_admin|(FUNCTION|ACL) public (FUNCTION )?synthetic_enable_rls' > /tmp/${database}.list
    pg_restore -L /tmp/${database}.list -f - /tmp/${database}.dump`)
  const x = {
    database, binding, saved, before: await pg.dump(database),
    sql: text => pg.must(database, text),
    /** One transaction of the operator, as the runner builds it. */
    tx: (text, { bound = binding, until = pause() } = {}) => pg.psql(database, `${bound}${until}BEGIN;\n${GUARD}${text}\n${GUARD}COMMIT;\n`),
    async done(text) { const { status, err } = await x.tx(text); assert.equal(status, 0, err) },
    async refused(text, pattern, options) {
      const dump = await x.everything()
      const { status, err } = await x.tx(text, options)
      assert.notEqual(status, 0, `expected ${pattern}`)
      assert.match(err, pattern)
      assert.equal(await x.everything(), dump, 'definitions, rights and rows are as before')
    },
    everything: async () => (await pg.exec('pg_dump', '-h', '127.0.0.1', '-U', 'supabase_admin', '-d', database)).stdout
      .split('\n').filter(line => !/^\\(un)?restrict /.test(line)).join('\n'),
    status: () => pg.must(database, binding + STATUS),
    state: async () => /^-- state: (.*)$/m.exec(await x.status())[1],
    check: async () => (await pg.must(database, CHECK)).split('|')[0],
    async rpc(name, args, key = token) {
      const { status, out, err } = await pg.psql(database, `LOAD 'safeupdate';
        SELECT set_config('request.headers', ${literal(JSON.stringify(key === null ? {} : { 'x-vector-publish-token': key }))}, false) IS NULL;
        SET ROLE anon;
        SELECT coalesce(public.${name}(${Object.entries(args).map(([k, v]) => `${k} => ${literal(v)}`).join(', ')})::text, 'null');`, { user: 'supabase_admin' })
      if (status !== 0) throw new Refused(/ERROR: {2}(.*)/.exec(err)?.[1] ?? err)
      return JSON.parse(out.trim().split('\n').at(-1))
    },
    public: () => x.rpc('get_catalog_reference_v1', {}, null),
    async forward() {
      const { status, err } = await pg.psql(database, `${binding}${PACKAGE}`)
      assert.equal(status, 0, err)
      assert.equal(await x.state(), 'NEW')
    },
    publisher: () => x.sql(`SELECT private.scmdb_publisher_set('PRODUCTION', '${createHash('sha256').update(token).digest('hex')}');`),
    /** Every row of a table with its content, whatever schema it is in. */
    rows: table => pg.must(database, `SELECT to_jsonb(t) FROM ${table} t ORDER BY 1;`),
    async tables() {
      const names = (await pg.must(database, `SELECT format('%I.%I', schemaname, tablename) FROM pg_tables WHERE schemaname IN ('public', 'private') ORDER BY 1;`)).split('\n')
      const found = await pg.must(database, names.map(n => `SELECT '${n} ' || md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) FROM ${n} t;`).join('\n'))
      return Object.fromEntries(found.split('\n').map(line => line.split(' ')))
    },
  }
  return x
}
const plain = x => `SET LOCAL vector.package_way_back = 'BACKUP_FOLLOWS';\n${WAY_BACK}\n${x.saved}`
const published = (x, { saved = x.saved, last = PROVED } = {}) => `SET LOCAL vector.package_way_back = 'BACKUP_FOLLOWS';\n${PUBLISHED}\n${WAY_BACK}\n${saved}\n${last}`
/** What the status file says when only the publication is left. */
const ONLY_ROWS = [/different from the review: 0, previous objects left: 0, sequence rights: 0 of/, /same as the binding: target t, structure f, unchanged part t, rows f$/m]
const SAME = async x => {
  assert.equal(await x.state(), 'OLD', 'definitions, rights and rows as in the binding')
  assert.deepEqual((await pg.dump(x.database)).split('\n'), x.before.split('\n'))
}

/** Package, 013 and real publications with references; what a real release does before its write pause ends. */
async function live(versions = ['7.0.0-live.3000', '7.1.0-live.3100']) {
  const x = await open()
  await x.forward()
  await x.sql(MIGRATION)
  await x.publisher()
  for (const version of versions) await go(x, x.last = await referenced(state(version), { edit: label(version) }), to)
  return x
}

test('without a reference nothing changes: 013 back, NEW, the known way back', async () => {
  const x = await open()
  await x.forward()
  await x.sql(MIGRATION)
  await x.sql(BACK)
  assert.equal(await x.check(), 'BEFORE_013')
  assert.equal(await x.state(), 'NEW')
  await x.refused(published(x), /run history-keep\.sql first/)
  await x.done(plain(x))
  await SAME(x)
})

test('references without a publication: kept, NEW again, the known way back, and forward with the same rows', async t => {
  const x = await open()
  await x.forward()
  await x.sql(MIGRATION)
  await x.publisher()
  // As in the review of 013: a stored row, no publication of the catalog.
  const { desktop: { reference } } = await referenced(state('7.0.0-live.3000'))
  await x.sql(`INSERT INTO private.catalog_references (activation_seq, release_id, reference, reference_only, dataset_id, dataset_updated_at, catalog_content_id)
      SELECT 1700000000000, ${literal(reference.release_id)}, ${literal(reference)}, true, d.id, d.updated_at, c.content_id
      FROM public.scmdb_blueprint_datasets d JOIN private.blueprint_catalog_contents c ON c.dataset_id = d.id LIMIT 1;
    INSERT INTO private.catalog_source_head (revision) VALUES ('${'b'.repeat(40)}');`)
  const rows = [await x.rows('private.catalog_references'), await x.rows('private.catalog_source_head')]
  await x.refused(KEEP, /take 013 back first/)
  await x.sql(BACK)
  assert.equal(await x.check(), 'BACK_WITH_REFERENCES')
  assert.equal(await x.state(), 'UNCLEAR', 'the finding')
  const between = await x.everything()
  await x.done(KEEP)
  assert.equal(await x.state(), 'NEW')
  // Not continued: back where it was.
  await x.done(RETURN)
  assert.equal(await x.check(), 'BACK_WITH_REFERENCES')
  const now = new Set((await x.everything()).split('\n'))
  assert.deepEqual(between.split('\n').filter(line => !now.has(line)), [], 'nothing is missing')
  await x.done(KEEP)
  await x.refused(published(x), /no publication, use way-back\.sql alone/)
  await x.done(plain(x))
  await SAME(x)
  await x.forward()
  await x.done(RETURN)
  assert.equal(await x.check(), 'BACK_WITH_REFERENCES')
  await x.sql(MIGRATION)
  assert.equal(await x.check(), 'AFTER_013')
  assert.deepEqual([await x.rows('private.catalog_references'), await x.rows('private.catalog_source_head')], rows)
  assert.equal(await x.public(), null)
  t.diagnostic('status after history-keep.sql: NEW')
})

test('a real publication changes more than 013 knows; its own way back does not undo that', async t => {
  const x = await open()
  await x.forward()
  await x.sql(MIGRATION)
  await x.publisher()
  const tables = await x.tables()
  await go(x, await referenced(state('7.0.0-live.3000')), to)
  const changed = async () => { const now = await x.tables(); return Object.keys(now).filter(name => now[name] !== tables[name]) }
  const names = await changed()
  t.diagnostic(`changed by one publication: ${names.join(', ')}`)
  assert.deepEqual(names, ['private.blueprint_catalog_contents', 'private.blueprint_release_counter', 'private.catalog_references',
    'private.catalog_source_head', 'private.scmdb_publications', 'private.scmdb_source_head', 'public.blueprints',
    'public.scmdb_blueprint_catalog', 'public.scmdb_blueprint_datasets', 'public.scmdb_blueprint_reward_sources', 'public.scmdb_fabricator_sources'])
  await restore(x, await active(x))
  t.diagnostic(`still changed after restore_scmdb_live_v1: ${(await changed()).join(', ')}`)
  await x.sql(BACK)
  await x.done(KEEP)
  assert.equal(await x.state(), 'UNCLEAR')
  await x.refused(plain(x), /WAY_BACK_REFUSED: new rows in private\.scmdb_publications/)
  await x.done(published(x))
  await SAME(x)
})

test('after real publications: the backup restores the previous state, the history stays, the numbers go on', async () => {
  const x = await live()
  const answer = await x.public()
  assert.equal(answer.game_version, '7.1.0-live.3100')
  const [references, head, publications] = [await x.rows('private.catalog_references'), await x.rows('private.catalog_source_head'), await x.rows('private.scmdb_publications')]
  await x.sql(BACK)
  await x.done(KEEP)
  const said = await x.status()
  for (const line of ONLY_ROWS) assert.match(said, line)
  await x.done(published(x))
  await SAME(x)
  assert.equal(await x.check(), 'UNCLEAR', 'the functions of 006 to 008 are away')
  const kept = async () => [await x.rows('vector_catalog_history.catalog_references'), await x.rows('vector_catalog_history.catalog_source_head'),
    await x.sql(`SELECT entry FROM vector_catalog_history.kept_rows WHERE source = 'private.scmdb_publications' ORDER BY 1;`)]
  assert.deepEqual(await kept(), [references, head, publications])
  for (const role of ['anon', 'authenticated', 'service_role']) {
    const { status, err } = await pg.psql(x.database, `SET ROLE ${role}; SELECT count(*) FROM vector_catalog_history.kept_rows;`, { user: 'supabase_admin' })
    assert.ok(status !== 0 && /permission denied for schema/.test(err), role)
  }

  // Forward again on the same binding, and a second way back after it.
  await x.forward()
  await x.done(RETURN)
  await x.sql(MIGRATION)
  assert.equal(await x.check(), 'AFTER_013')
  // 013 only takes the number of the publication away: those numbers start again with 006.
  const without = text => text.split('\n').map(line => ({ ...JSON.parse(line), publication_id: null }))
  assert.deepEqual(without(await x.rows('private.catalog_references')), without(references))
  assert.equal(await x.public(), null, 'an old reference is never answered for another catalog')
  await x.refused(RETURN, /013 is applied already/)
  await x.publisher()
  await go(x, x.last, to)
  const again = await x.public()
  assert.ok(again.activation_seq > answer.activation_seq)
  assert.deepEqual([again.release_id, again.content_sha256], [answer.release_id, answer.content_sha256])
  await x.sql(BACK)
  await x.done(KEEP)
  await x.done(published(x))
  await SAME(x)
  assert.equal(await x.sql(`SELECT count(*) FROM vector_catalog_history.catalog_references;`), '3')
  assert.equal(await x.sql(`SELECT count(*) FROM vector_catalog_history.kept_rows WHERE source = 'private.scmdb_publications';`), '3')
})

test('publications without 013 come back the same way', async () => {
  const x = await open()
  await x.forward()
  await x.publisher()
  await run(x, state('7.0.0-live.3000'), to)
  await x.done(KEEP)
  await x.done(published(x))
  await SAME(x)
  await x.forward()
  await x.refused(RETURN, /nothing is kept/)
})

test('refused without a change: target, pause, RLS trigger, missing steps, a broken or wrong backup', async () => {
  const x = await live(['7.0.0-live.3000'])
  await x.sql(BACK)
  const wrong = (name, value) => ({ bound: x.binding.replace(new RegExp(`(SET vector\\.package_${name} = )'[^']*'`), `$1'${value}'`) })
  const binding = async (text, name) => {
    for (const options of [wrong('target', 'DEVELOP'), wrong('database', 'other'), wrong('system', '1'), wrong('write_pause', 'NO')]) await x.refused(text, /BINDING/, options)
    // Without the guard of the runner as well.
    for (const until of ['', pause(-1), `SET vector.package_pause_until = 'infinity';\n`]) {
      const { status, err } = await pg.psql(x.database, `${x.binding}${until}BEGIN;\n${text}\nCOMMIT;`)
      assert.ok(status !== 0 && /WRITE PAUSE ENDED/.test(err), `${name} ${until} ${err}`)
    }
  }
  await binding(KEEP, 'keep')
  await x.refused(published(x), /run history-keep\.sql first/)
  await x.done(KEEP)
  await binding(published(x), 'published')
  await binding(RETURN, 'return')
  await x.refused(PUBLISHED, /BINDING/)
  await x.refused(published(x, { saved: `${x.saved}\nSELECT 1/0;` }), /division by zero/)
  await x.refused(published(x, { saved: '' }), /backup is missing/)
  await x.refused(published(x, { saved: x.saved.replace(/^(\d+\t[^\n]*Agricium[^\n]*)\n/m, '') }), /changed after the backup/)
  await x.refused(`SET LOCAL vector.package_way_back = 'BACKUP_FOLLOWS';\n${PROVED}`, /published-before\.sql is missing/)
  await x.refused(published(x, { last: `SET LOCAL vector.package_pause_until = '2020-01-01';\n${PROVED}` }), /WRITE PAUSE ENDED/)
  await pg.must(x.database, 'ALTER EVENT TRIGGER synthetic_rls DISABLE;', { user: 'supabase_admin' })
  await x.refused(published(x), /GUARD_RLS/)
  await pg.must(x.database, 'ALTER EVENT TRIGGER synthetic_rls ENABLE;', { user: 'supabase_admin' })
  // A publication after history-keep.sql is not in the history yet.
  await run(x, state('7.2.0-live.3200'), to)
  await x.refused(published(x), /a publication is not kept/)
  await x.done(KEEP)
  await x.done(published(x))
  await SAME(x)
})

test('a write of a user or an unexpected object stops it', async () => {
  const x = await live(['7.0.0-live.3000'])
  await x.sql(BACK)
  const seen = []
  for (const [name, write, undo, keep, back] of [
    ['a new lot', `INSERT INTO public.inventory (user_id, player_name, material, amount, amount_micro_scu, input_unit, quality, location_id)
      SELECT user_id, player_name, 'Gold', amount, amount_micro_scu, input_unit, quality, location_id FROM public.inventory LIMIT 1;`,
    `DELETE FROM public.inventory WHERE material = 'Gold';`, null, /public\.inventory was changed after the backup/],
    ['a changed profile', `UPDATE public.profiles SET nickname = 'changed' WHERE nickname = 'pilot_1';`,
      `UPDATE public.profiles SET nickname = 'pilot_1' WHERE nickname = 'changed';`, null, /public\.profiles was changed after the backup/],
    ['a player who takes part', `INSERT INTO public.player_group_memberships SELECT (jsonb_populate_record(NULL::public.player_group_memberships,
        jsonb_build_object('group_id', m.group_id, 'user_id', m.user_id, 'game_account_id', g.id, 'joined_at', now(), 'created_at', now(), 'updated_at', now()))).*
      FROM public.group_members m JOIN public.game_accounts g USING (user_id) LIMIT 1;`,
    `DELETE FROM public.player_group_memberships WHERE true;`, /new rows in public\.player_group_memberships/, /new rows in public\.player_group_memberships/],
    ['a desktop client', `INSERT INTO private.blueprint_desktop_client SELECT (jsonb_populate_record(NULL::private.blueprint_desktop_client,
        jsonb_build_object('singleton', true, 'client_id', gen_random_uuid(), 'registered_at', now(), 'created_at', now(), 'updated_at', now()))).*;`,
    `DELETE FROM private.blueprint_desktop_client WHERE true;`, /new rows in private\.blueprint_desktop_client/, /new rows in private\.blueprint_desktop_client/],
    ['a foreign table', `CREATE TABLE public.foreign_table AS SELECT 1 AS n;`, `DROP TABLE public.foreign_table;`, null, /unexpected rows in public\.foreign_table/],
  ]) {
    await x.sql(write)
    if (keep) await x.refused(KEEP, keep)
    else { await x.done(KEEP); await x.done(RETURN) }
    await x.sql(undo)
    await x.done(KEEP)
    await x.sql(write)
    if (name === 'a foreign table') assert.match(await x.status(), /unchanged part f,/)
    await x.refused(published(x), back)
    await x.sql(undo)
    await x.done(RETURN)
    seen.push(name)
  }
  assert.equal(seen.length, 5)
  await x.done(KEEP)
  // A foreign function holds no rows: the status file names it before anything starts.
  await x.sql('CREATE FUNCTION public.foreign_function() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;')
  assert.match(await x.status(), /unchanged part f,/)
  await x.sql('DROP FUNCTION public.foreign_function();')
  for (const line of ONLY_ROWS) assert.match(await x.status(), line)
  await x.done(published(x))
  await SAME(x)
})
