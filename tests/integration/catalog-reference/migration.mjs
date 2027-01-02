// blueprints/013 on PostgreSQL 17, run as the instructions say: with psql, as `postgres`, on the two
// states it is meant for. PRODUCTION is the state after the package of release 01, DEVELOP that after the
// package of phase 1 and the single files 005 to 010. Synthetic data only, a container without network.
// Calls run as `anon` with safeupdate loaded. Needs Docker with the image of ../develop-package/README.md.
// Start: node --test tests/integration/catalog-reference/migration.mjs

import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import * as fixture from '../../blueprint-sync-fixture.mjs'
import { label } from '../../catalog-reference-fixture.mjs'
import { go, referenced, workFolder } from '../../catalog-reference-scenarios.mjs'
import { Refused } from '../../../scripts/scmdb-publish/publish.mjs'
import { restore, run, state, status, token } from '../../scmdb-publication-scenarios.mjs'
import { LOTS, OWNERSHIP_ROWS, prepare, startPostgres17 } from '../develop-package/postgres17.mjs'

const { catalogReferenceCheck: CHECK, catalogReferenceMigration: MIGRATION, catalogReferenceRollback: BACK } = fixture
const packages = new URL('../../../database/packages/', import.meta.url)
const packaged = async name => (await readFile(new URL(name, packages), 'utf8')).replaceAll('\r\n', '\n')
// The bodies of older functions can have CR LF on a hosted project.
const crlf = `DO $$ DECLARE v text; BEGIN
  FOR v IN SELECT pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace)
    AND p.prokind = 'f' AND p.proname LIKE '%scmdb%' LOOP EXECUTE replace(v, E'\\n', E'\\r\\n'); END LOOP; END $$;`

let pg
const starts = {}
async function prepared(target, folder, rights, files) {
  const database = await prepare(pg, target.toLowerCase(), { rights, varied: true })
  const [text, statusText] = [await packaged(`${folder}/${folder}.sql`), await packaged(`${folder}/${folder}-status.sql`)]
  const binding = `${await pg.must(database, statusText)}\n${Object.entries({ target, write_pause: 'CONFIRMED', ownership_rows: OWNERSHIP_ROWS, lots: LOTS, sequence_rights: 'NONE' })
    .map(([k, v]) => `SET vector.package_${k} = '${v}';`).join('\n')}\n`
  await pg.must(database, binding + text)
  for (const file of files) await pg.must(database, file)
  await pg.must(database, `${crlf}\nSELECT private.scmdb_publisher_set('${target}', '${createHash('sha256').update(token).digest('hex')}');`)
  starts[target] = { database, packageState: async db => /^-- state: (.*)$/m.exec(await pg.must(db, binding + statusText))[1] }
}
before(async () => {
  pg = await startPostgres17()
  await prepared('PRODUCTION', 'release-01-production', 'none', [])
  await prepared('DEVELOP', 'phase1-develop', 'wide', [fixture.createPlayerMigration, fixture.publicationMigration, fixture.hotfixMigration,
    fixture.safeUpdateMigration, fixture.indexMigration, fixture.contentSessionMigration])
})
after(async () => { await pg?.stop(); await rm(workFolder, { recursive: true, force: true }) })

const literal = v => v === null ? 'NULL' : Array.isArray(v) ? `ARRAY[${v.map(literal).join(', ')}]::text[]`
  : typeof v === 'object' ? `${literal(JSON.stringify(v))}::jsonb` : typeof v === 'string' ? `'${v.replaceAll("'", "''")}'` : String(v)
async function open(target) {
  const database = await pg.copy(starts[target].database)
  const rpc = async (name, args, key = token) => {
    const { status, out, err } = await pg.psql(database, `LOAD 'safeupdate';
      SELECT set_config('request.headers', ${literal(JSON.stringify(key === null ? {} : { 'x-vector-publish-token': key }))}, false) IS NULL;
      SET ROLE anon;
      SELECT coalesce(public.${name}(${Object.entries(args).map(([k, v]) => `${k} => ${literal(v)}`).join(', ')})::text, 'null');`, { user: 'supabase_admin' })
    if (status !== 0) throw new Refused(/ERROR: {2}(.*)/.exec(err)?.[1] ?? err)
    return JSON.parse(out.trim().split('\n').at(-1))
  }
  const dump = async () => (await pg.exec('pg_dump', '-h', '127.0.0.1', '-U', 'supabase_admin', '-d', database, '-n', 'public', '-n', 'private', '-n', 'auth'))
    .stdout.split('\n').filter(line => !/^\\(un)?restrict /.test(line)).join('\n')
  return {
    target, database, rpc, public: () => rpc('get_catalog_reference_v1', {}, null), run: text => pg.must(database, text),
    check: async () => (await pg.must(database, CHECK)).split('|')[0], dump,
    rows: () => pg.must(database, 'SELECT r FROM private.catalog_references r ORDER BY activation_seq; SELECT h FROM private.catalog_source_head h;'),
    async stops(text, pattern) {
      const before = await dump()
      const { status, err } = await pg.psql(database, text)
      assert.notEqual(status, 0)
      assert.match(err, pattern)
      assert.equal(await dump(), before, 'definitions, rights and rows are as before')
    },
  }
}

for (const target of ['DEVELOP', 'PRODUCTION']) test(target, async t => {
  await t.test('nothing stored: 013 and its way back leave exactly the database of before', async () => {
    const x = await open(target)
    const before = await x.dump()
    assert.equal(await x.check(), 'BEFORE_013')
    await x.stops(BACK, /013 is not applied/)
    const started = performance.now()
    await x.run(MIGRATION)
    assert.ok(performance.now() - started < 10_000)
    assert.equal(await x.check(), 'AFTER_013')
    assert.equal(await x.public(), null)
    t.diagnostic(`status file of the package with 013 on top: ${await starts[target].packageState(x.database)}`)
    await x.stops(MIGRATION, /CATALOG_REFERENCE_ALREADY_APPLIED/)
    await x.run(BACK)
    assert.equal(await x.check(), 'BEFORE_013')
    assert.equal(await x.dump(), before)
  })

  await t.test('with publications: way back and forward keep every row, and the answer returns', async () => {
    const x = await open(target)
    const to = { target }
    // As today: an active catalog without a reference.
    const source = state('7.0.0-live.3000')
    await run(x, source, to)
    const before = await x.dump()
    await x.run(MIGRATION)
    await x.run(BACK)
    assert.equal(await x.dump(), before)
    await x.run(MIGRATION)
    await go(x, await referenced(source, { edit: label('one') }), to)
    await go(x, await referenced(source, { edit: label('two') }), to)
    const next = await referenced(state('7.1.0-live.3100'))
    await go(x, next, to)
    const answer = await x.public()
    assert.deepEqual([answer.environment, answer.game_version], [target, '7.1.0-live.3100'])
    const [active, rows] = [await status(x), await x.rows()]
    await x.run(BACK)
    assert.equal(await x.check(), 'BACK_WITH_REFERENCES')
    assert.deepEqual([await status(x), await x.rows()], [active, rows])
    await assert.rejects(x.public(), /does not exist/)
    // The automatic publication goes on without it, and its own way back too.
    await run(x, state('7.2.0-live.3200'), to)
    await restore(x, await status(x))
    assert.equal((await status(x)).content_sha256, active.content_sha256)
    await x.run(MIGRATION)
    assert.equal(await x.check(), 'AFTER_013')
    assert.equal(await x.rows(), rows)
    assert.equal(await x.public(), null, 'no answer until the next run')
    await go(x, await referenced(state('7.1.0-live.3100')), to)
    const again = await x.public()
    assert.ok(again.activation_seq > answer.activation_seq)
    assert.deepEqual([again.content_sha256, again.release_id], [answer.content_sha256, answer.release_id])

    // Nothing in between: the whole database is the same again.
    const y = await open(target)
    await y.run(MIGRATION)
    await go(y, next, to)
    const [whole, seen] = [await y.dump(), await y.public()]
    // Columns keep their order; only the order of the objects can differ.
    const sorted = text => text.split('\n').sort().join('\n')
    await y.run(BACK)
    await y.run(MIGRATION)
    assert.equal(sorted(await y.dump()), sorted(whole))
    assert.deepEqual(await y.public(), seen)
  })

  await t.test('a stop takes everything back: 008 missing, a foreign table, a running publication, an error at the end', async () => {
    const x = await open(target)
    await x.stops(MIGRATION.replace("NOTIFY pgrst, 'reload schema';", 'SELECT 1/0;'), /division by zero/)
    const held = pg.session(x.database)
    held.send(`BEGIN; SELECT private.scmdb_publication_lock(); LOCK TABLE private.scmdb_publications IN ROW EXCLUSIVE MODE; SELECT 'HELD';\n`)
    await held.until('HELD')
    await x.stops(MIGRATION, /lock timeout/)
    await held.end('ROLLBACK;')
    await x.run('CREATE TABLE private.catalog_references (LIKE private.scmdb_source_head);')
    assert.equal(await x.check(), 'UNCLEAR')
    await x.stops(MIGRATION, /other tables|does not exist/)
    await x.run('DROP TABLE private.catalog_references;')
    await x.run(fixture.safeUpdateRollback)
    assert.equal(await x.check(), 'UNCLEAR')
    await x.stops(MIGRATION, /missing or changed: private\.scmdb_activate\(jsonb\)/)
  })

  await t.test('the application roles reach the functions only, and only the token writes', async () => {
    const x = await open(target)
    await x.run(MIGRATION)
    for (const role of ['anon', 'authenticated', 'service_role']) {
      const { status: code, err } = await pg.psql(x.database, `SET ROLE ${role}; SELECT count(*) FROM private.catalog_references;`, { user: 'supabase_admin' })
      assert.ok(code !== 0 && /permission denied/.test(err), role)
    }
    await assert.rejects(x.rpc('withdraw_catalog_reference_v1', { p_activation_seq: 1, p_operation_id: randomUUID(), p_reason: 'x' }, 'x'), /SCMDB_PUBLISH_NOT_ALLOWED/)
  })
})
