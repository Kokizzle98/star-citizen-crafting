// Migration blueprints/006 and the publication scripts against PGlite.

import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { prepareContent, ptuStatus } from '../scripts/scmdb-publish/prepare.mjs'
import { createClient, Refused, Unclear } from '../scripts/scmdb-publish/publish.mjs'
import {
  createPlayerMigration, createSyncDriver, liveVersion, publicationMigration, publicationRollback, safeUpdateMigration, syncMigration, syncSwitchMigration,
  syncWindowMigration, verificationMigration,
} from './blueprint-sync-fixture.mjs'
import { helpers } from './blueprint-sync-scenarios.mjs'
import { restore, run, scenarios, setToken, state, status, token } from './scmdb-publication-scenarios.mjs'

const drivers = []
async function start(migrations) {
  const d = await createSyncDriver(migrations)
  drivers.push(d)
  if (!migrations) await d.db.exec(publicationMigration + safeUpdateMigration)
  await d.sql(setToken)
  return {
    d, sql: d.sql, h: helpers(d),
    async rpc(name, args, key = token) {
      try {
        return await d.db.transaction(async tx => {
          await tx.query(`SELECT set_config('request.headers', $1, true)`,
            [JSON.stringify(key === null ? {} : { 'x-vector-publish-token': key })])
          await tx.exec('SET LOCAL ROLE anon')
          const names = Object.keys(args)
          return (await tx.query(`SELECT public.${name}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) AS r`, Object.values(args))).rows[0].r
        })
      } catch (error) {
        throw new Refused(error.message)
      }
    },
  }
}
after(() => Promise.all(drivers.map(d => d.close())))

test('publication', async t => {
  const x = await start()
  for (const [name, scenario] of Object.entries(scenarios)) await t.test(name, () => scenario(x))
})

test('006 needs only 001, and phase 1 can follow it; the first publication can be taken back too', async () => {
  const x = await start([publicationMigration])
  const source = state('9.9.10-live.2')
  assert.equal((await run(x, source)).result, 'PUBLISHED')
  await restore(x, await status(x))
  assert.deepEqual([(await status(x)).version, (await status(x)).publication_id], [liveVersion, null])
  assert.equal((await x.sql('SELECT count(*)::int AS n FROM public.scmdb_fabricator_sources'))[0].n, 0)
  for (const migration of [syncMigration, syncSwitchMigration, syncWindowMigration, verificationMigration, createPlayerMigration]) {
    await x.d.db.exec(migration)
  }
  assert.equal((await run(x, source, { retryRestored: true })).result, 'PUBLISHED')
})

test('the way back of the migration keeps the active catalog and restores the import word for word', async () => {
  const d = await createSyncDriver()
  drivers.push(d)
  const objects = async () => JSON.stringify(await d.sql(`SELECT
    (SELECT json_agg(p.oid::regprocedure::text || md5(pg_get_functiondef(p.oid)) || coalesce(p.proacl::text, '') ORDER BY p.oid::regprocedure::text)
      FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace) AND p.prokind = 'f') AS functions,
    (SELECT json_agg(c.oid::regclass::text || coalesce(c.relacl::text, '') ORDER BY c.oid::regclass::text)
      FROM pg_class c WHERE c.relnamespace IN ('public'::regnamespace, 'private'::regnamespace)) AS relations`))
  const before = await objects()
  await d.db.exec(publicationMigration)
  assert.notEqual(await objects(), before)
  await assert.rejects(d.db.exec(publicationMigration), 'a second run is refused')
  await d.db.exec('ROLLBACK').catch(() => {})
  await d.db.exec(publicationRollback)
  assert.equal(await objects(), before)
  assert.equal((await d.sql(`SELECT count(*)::int AS n FROM public.scmdb_blueprint_datasets WHERE status = 'ACTIVE'`))[0].n, 1)
})

test('prepare: everything comes from one LIVE revision, PTU is only noted', async t => {
  const source = fileURLToPath(new URL('../data/scmdb', import.meta.url))
  const manifest = JSON.parse(await readFile(path.join(source, 'latest.json'), 'utf8'))
  const names = Object.values(manifest.channels.live.files)
  const options = { revision: 'b'.repeat(40), history: ['b'.repeat(40), 'a'.repeat(40)], committedAt: '2026-01-01T00:00:00Z' }
  const folder = async edit => {
    const dir = await mkdtemp(path.join(tmpdir(), 'scmdb-prepare-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    for (const name of names) await cp(path.join(source, name), path.join(dir, name)).catch(() => {})
    const copy = structuredClone(manifest)
    await edit(copy, dir)
    await writeFile(path.join(dir, 'latest.json'), JSON.stringify(copy))
    return dir
  }

  const full = await prepareContent({ sourceDir: source, ...options })
  const withoutPtu = await prepareContent({ sourceDir: await folder(m => { delete m.channels.ptu }), ...options })
  assert.equal(withoutPtu.manifest.content_sha256, full.manifest.content_sha256)
  assert.deepEqual([full.manifest.ptu.state, withoutPtu.manifest.ptu.state], ['PRESENT', 'MISSING'])
  assert.equal(ptuStatus({ channels: { ptu: { version: '5.0.0-live.1' } } }).state, 'MISSING')

  const refused = {
    'LIVE missing': m => { delete m.channels.live },
    'PTU under the name LIVE': m => { m.channels.live = m.channels.ptu },
    'a file missing': (m, dir) => rm(path.join(dir, m.channels.live.files.merged)),
    'files of two versions': m => { m.channels.live.files.crafting_items = 'crafting_items-4.10.2-live.1.json' },
    'half a file': async (m, dir) => {
      const file = path.join(dir, m.channels.live.files.crafting_items)
      await writeFile(file, (await readFile(file, 'utf8')).slice(0, 1000))
    },
  }
  for (const [name, edit] of Object.entries(refused)) {
    await assert.rejects(prepareContent({ sourceDir: await folder(edit), ...options }), undefined, name)
  }
  await assert.rejects(prepareContent({ sourceDir: source, ...options, revision: 'main' }), /REVISION_INVALID/)
  assert.deepEqual(full.manifest.source_history, options.history)
  for (const history of [undefined, [], ['a'.repeat(40)], ['b'.repeat(40), 'x']]) {
    await assert.rejects(prepareContent({ sourceDir: source, ...options, history }), /HISTORY_INVALID/)
  }
})

test('client: only an answer of the database counts as a refusal', async () => {
  const answer = (status, body) => createClient({ url: 'https://example.invalid/', key: 'k', token: 't', fetch: async (url, init) => {
    assert.equal(url, 'https://example.invalid/rest/v1/rpc/f')
    assert.deepEqual([init.headers.apikey, init.headers['x-vector-publish-token'], init.redirect], ['k', 't', 'error'])
    return new Response(body, { status })
  } })('f', {})
  assert.deepEqual(await answer(200, '{"a":1}'), { a: 1 })
  await assert.rejects(answer(400, '{"code":"22023","message":"SCMDB_PUBLISH_STALE"}'), error => error instanceof Refused && /22023 SCMDB_PUBLISH_STALE$/.test(error.message))
  for (const [status, body] of [[500, '{"code":"57014","message":"x"}'], [502, '<html>'], [429, '{"message":"x"}'], [200, '{"cut']]) {
    await assert.rejects(answer(status, body), error => error instanceof Unclear)
  }
})

test('a content that is not the prepared one is never sent', async () => {
  const source = state('4.10.3-live.1')
  const rpc = () => assert.fail('no call expected')
  await assert.rejects(run({ rpc }, { ...source, content: Buffer.from(String(source.content).replace('4.10.3', '4.10.4')) }), /LOCAL_CHECKSUM/)
})
