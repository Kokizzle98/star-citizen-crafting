// Acceptance of the automatic LIVE publication on an isolated copy: PostgreSQL
// and PostgREST behind HTTP, with the scripts of the workflow. The programs are
// those of ../blueprint-sync/README.md. SCMDB_NEXT_DIR is the data folder of a
// checkout of KrovaxCode/SCMDB_DATA whose LIVE is newer than the mirror; without
// it the part with the real next version is skipped.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { prepareContent } from '../../../scripts/scmdb-publish/prepare.mjs'
import { createClient } from '../../../scripts/scmdb-publish/publish.mjs'
import { catalogSeed, openRelease, openWindow, publicationMigration, publicationRollback, safeUpdateMigration, safeUpdateRollback } from '../../blueprint-sync-fixture.mjs'
import { helpers } from '../../blueprint-sync-scenarios.mjs'
import { direct, extra, footprint, prepared, restore, run, scenarios, setToken, state, status, token } from '../../scmdb-publication-scenarios.mjs'
import { httpDriver } from '../blueprint-sync/driver.mjs'
import { startStack } from '../blueprint-sync/stack.mjs'

const mirrorDir = fileURLToPath(new URL('../../../data/scmdb', import.meta.url))
const nextDir = process.env.SCMDB_NEXT_DIR
const script = fileURLToPath(new URL('../../../scripts/scmdb-publish/publish.mjs', import.meta.url))
const stacks = []

async function start() {
  const stack = await startStack({ seedCatalog: false })
  stacks.push(stack)
  // The limit of a hosted project for one statement; the publication brings its own.
  await stack.sql(`ALTER ROLE authenticator SET statement_timeout = '8s'`)
  await stack.sql(`SELECT pg_terminate_backend(pid) AS ok FROM pg_stat_activity WHERE usename = 'authenticator'`)
  const { d } = httpDriver(stack)
  const rpc = (name, args, key = token) => createClient({ url: stack.url, key: stack.anonKey, token: key ?? '' })(name, args)
  return { stack, d, sql: stack.sql, h: helpers(d), rpc }
}
after(() => Promise.all(stacks.map(s => s.stop())))

async function active(x) {
  await x.stack.migrate(publicationMigration + safeUpdateMigration)
  await x.sql(setToken)
  await x.stack.migrate(`NOTIFY pgrst, 'reload schema'`)
  for (let i = 0; ; i++) {
    try { return await status(x) } catch (error) { if (i > 50) throw error }
    await new Promise(r => setTimeout(r, 100))
  }
}

test('the shared scenarios over HTTP', async t => {
  const x = await start()
  await x.stack.migrate(`${catalogSeed}${openWindow};`)
  await active(x)
  for (const [name, scenario] of Object.entries(scenarios)) await t.test(name, () => scenario(x))

  await t.test('two runs at the same time: one writes, the other finds the same data', async () => {
    const source = state('5.3.0-live.950')
    const results = await Promise.all([run(x, source), run(x, source)])
    assert.deepEqual(results.map(r => r.result).sort(), ['PUBLISHED', 'UNCHANGED'])
  })

  await t.test('a stale run that waited for a newer one is refused', async () => {
    const older = state('5.3.1-live.1000')
    const newer = state('5.4.0-live.1100')
    const hold = await x.stack.transaction(`SELECT pg_advisory_xact_lock(hashtextextended('scmdb_blueprint_catalog:SCMDB:LIVE', 0))`)
    const first = direct(x, newer)
    await new Promise(r => setTimeout(r, 1500))
    const second = direct(x, older)
    second.catch(() => {})
    await new Promise(r => setTimeout(r, 1500))
    await hold.end('COMMIT')
    assert.equal((await first).result, 'PUBLISHED')
    await assert.rejects(second, /SCMDB_PUBLISH_STALE/)
    assert.equal((await status(x)).version, '5.4.0-live.1100')
  })

  await t.test('SCMDB-006-02: an import that waits for the way back, and a way back that waits for an import', async () => {
    const version = '5.4.1-live.1110'
    const named = name => state(version, { change: b => { if (b.source_guid === extra[0]) b.product_name = name } })
    const lock = `SELECT pg_advisory_xact_lock(hashtextextended('scmdb_blueprint_catalog:SCMDB:LIVE', 0))`
    const { admin } = httpDriver(x.stack)
    // async, because the client sends a request only when somebody waits for it.
    const importDirectly = async source => await admin.rpc('sync_scmdb_blueprint_catalog', JSON.parse(source.content).catalog)
    const shown = async () => (await x.sql(`SELECT c.product_name AS n FROM public.scmdb_blueprint_catalog c JOIN public.blueprints b
      ON b.id = c.blueprint_id AND b.source_guid = $1 JOIN public.scmdb_blueprint_datasets d ON d.id = c.dataset_id AND d.status = 'ACTIVE'`, [extra[0]]))[0].n
    const pause = () => new Promise(r => setTimeout(r, 1500))
    await run(x, named('before'))
    for (const first of ['import', 'restore']) {
      const own = await direct(x, named(`own, ${first} first`))
      const hold = await x.stack.transaction(lock)
      const steps = { import: () => importDirectly(named('imported')), restore: () => restore(x, own).then(() => 'RESTORED', e => e.message) }
      const one = steps[first]()
      await pause()
      const two = steps[first === 'import' ? 'restore' : 'import']()
      await pause()
      await hold.end('COMMIT')
      const [imported, restored] = first === 'import' ? [await one, await two] : [await two, await one]
      assert.equal(imported.error, null)
      assert.match(restored, first === 'import' ? /SCMDB_RESTORE_CHANGED/ : /^RESTORED$/)
      assert.equal(await shown(), 'imported', first)
    }
  })

  await t.test('SCMDB-006-04: an edit that is still open when the next publication arrives does not become content of A', async () => {
    const named = name => state('5.4.2-live.1120', { change: b => { if (b.source_guid === extra[0]) b.product_name = name } })
    const a = await direct(x, named('A'))
    const edit = await x.stack.transaction(`UPDATE public.scmdb_blueprint_catalog SET product_name = 'edited' WHERE dataset_id = $1
      AND blueprint_id = (SELECT id FROM public.blueprints WHERE source_guid = $2)`, [a.dataset_id, extra[0]])
    const waiting = direct(x, named('B'))
    await new Promise(r => setTimeout(r, 1500))
    await edit.end('COMMIT')
    await restore(x, await waiting)
    const back = await x.rpc('get_scmdb_live_publication_v1', { p_with_content: true })
    assert.equal(back.content.catalog.p_blueprints.find(b => b.source_guid === extra[0]).product_name, 'edited')
    assert.deepEqual([back.publication_id, back.operation_id, back.content_sha256], [null, null, null])
  })

  await t.test('an answer that is really cut off on the way', async () => {
    x.stack.control.dropNext = 'publish_scmdb_live_v1'
    const lines = []
    assert.equal((await run(x, state('5.5.0-live.1200'), { report: l => lines.push(l) })).result, 'PUBLISHED')
    assert.ok(lines.includes('The publication had arrived.'), lines.join('\n'))
  })
})

test('4.10.3 LIVE to the real next LIVE, with the program of the workflow', { skip: nextDir ? false : 'SCMDB_NEXT_DIR is not set' }, async t => {
  const x = await start()
  const old = await prepareContent({ sourceDir: mirrorDir, revision: '0'.repeat(40), history: ['0'.repeat(40)], committedAt: '2026-12-01T00:00:00Z' })
  const revision = '1'.repeat(40)
  const next = await prepareContent({ sourceDir: nextDir, revision, history: [revision, '0'.repeat(40)], committedAt: '2026-12-19T09:02:53Z' })
  t.diagnostic(JSON.stringify({ next: next.manifest }))
  // The start is what the hosted databases have today: imported by hand, before 006.
  // Not over the API: with safeupdate that works from 008 on.
  await x.stack.migrate(`SELECT public.sync_scmdb_blueprint_catalog(${Object.entries(JSON.parse(old.content).catalog).map(([k, v]) =>
    `${k} => '${(typeof v === 'object' ? JSON.stringify(v) : String(v)).replaceAll("'", "''")}'`).join(', ')});`)
  await openRelease(x.sql)
  const a = await x.h.account('Next-One')
  const kept = (await x.sql(`SELECT id FROM public.blueprints WHERE source_guid = $1`, [extra[0]]))[0].id
  await x.h.ok(a.session, 'set_blueprint_state_v1', await x.h.set(a.session, a.players[0], kept, 'OWNED'))
  const holding = async () => { const { states, events, revision } = await x.h.counts(a.user); return { states, events, revision } }
  const owned = await holding()
  const identities = async () => new Map((await x.sql('SELECT source_guid, id FROM public.blueprints')).map(r => [r.source_guid, r.id]))
  const before = await identities()
  await active(x)

  const dir = await mkdtemp(path.join(tmpdir(), 'scmdb-publish-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(path.join(dir, 'content.json'), next.content)
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(next.manifest))
  const program = (from = dir) => new Promise(resolve => {
    const child = spawn(process.execPath, [script, '--target', 'DEVELOP', '--dir', from], { env: { PATH: process.env.PATH,
      SCMDB_TARGET_URL: x.stack.url, SCMDB_TARGET_ORIGIN: x.stack.url, SCMDB_TARGET_KEY: x.stack.anonKey, SCMDB_PUBLISH_TOKEN: token,
      GITHUB_STEP_SUMMARY: path.join(dir, 'summary.md') } })
    let out = ''
    child.stdout.on('data', c => { out += c })
    child.stderr.on('data', c => { out += c })
    child.on('close', code => resolve({ code, out }))
  })

  // Far below the duration of the import: only the limit of the function itself lets it finish.
  await x.sql(`ALTER ROLE anon SET statement_timeout = '200ms'`)
  await x.stack.migrate(`NOTIFY pgrst, 'reload config'`)
  await new Promise(r => setTimeout(r, 1000))
  let began = performance.now()
  const first = await program()
  t.diagnostic(`first run ${Math.round(performance.now() - began)} ms\n${first.out}`)
  assert.equal(first.code, 0, first.out)
  assert.match(first.out, new RegExp(`PUBLISHED: ${next.manifest.version.replaceAll('.', '\\.')}, read back and equal`))
  const now = await identities()
  for (const [guid, id] of before) assert.equal(now.get(guid), id)
  // The shared reference find of desktop and web is one of these armor pieces.
  const monde = JSON.parse(old.content).catalog.p_blueprints.filter(b => b.product_name?.startsWith('Monde ')).map(b => b.source_guid)
  const offered = new Map((await x.sql(`SELECT b.source_guid, b.id, c.review_state,
      (SELECT count(*)::int FROM public.scmdb_blueprint_reward_sources r WHERE r.dataset_id = d.id AND r.blueprint_id = b.id) AS rewards
    FROM public.scmdb_blueprint_catalog c JOIN public.blueprints b ON b.id = c.blueprint_id
    JOIN public.scmdb_blueprint_datasets d ON d.id = c.dataset_id AND d.status = 'ACTIVE' WHERE c.product_name LIKE 'Monde %'`))
    .map(r => [r.source_guid, r]))
  assert.ok(monde.length > 0)
  for (const guid of monde) assert.deepEqual([offered.get(guid)?.id, offered.get(guid)?.review_state], [before.get(guid), 'VALID'])
  t.diagnostic(`Monde: ${monde.length} kept, ${[...offered.values()].filter(r => r.rewards === 33).length} with 33 rewards`)
  t.diagnostic(`identities ${before.size} -> ${now.size}`)
  assert.deepEqual(await holding(), owned)
  assert.equal((await x.h.state(a.session)).entries.length, 1)
  assert.equal((await x.sql('SELECT private.blueprint_window_status(private.blueprint_current_window(), clock_timestamp()) AS s'))[0].s,
    null, 'a new game version ends the acquisition release, nothing opens it')

  // What the desktop and the web read, over their own calls.
  const pin = await x.h.ok(a.desktop, 'prepare_blueprint_sync_v1', { p_contract_version: 1 })
  t.diagnostic(`desktop prepare answers: ${Object.keys(pin).join(', ')}`)
  assert.equal((await x.d.select(a.session, 'scmdb_fabricator_sources')).data.length, 1)

  const print = await footprint(x)
  began = performance.now()
  const second = await program()
  t.diagnostic(`second run ${Math.round(performance.now() - began)} ms`)
  assert.equal(second.code, 0)
  assert.match(second.out, /UNCHANGED/)
  assert.equal(await footprint(x), print)
  assert.match(await readFile(path.join(dir, 'summary.md'), 'utf8'), /## DEVELOP/)

  await t.test('SCMDB-006-05: the same content of an older or a rewritten revision ends the job, so PRODUCTION does not start', async () => {
    const other = await mkdtemp(path.join(tmpdir(), 'scmdb-publish-'))
    t.after(() => rm(other, { recursive: true, force: true }))
    await writeFile(path.join(other, 'content.json'), next.content)
    for (const [source_revision, message] of [['0'.repeat(40), /FAILED: .*SCMDB_PUBLISH_STALE/], ['2'.repeat(40), /FAILED: .*SCMDB_PUBLISH_DIVERGED/]]) {
      await writeFile(path.join(other, 'manifest.json'), JSON.stringify({ ...next.manifest, source_revision, source_history: [source_revision] }))
      const { code, out } = await program(other)
      assert.equal(code, 1, out)
      assert.match(out, message)
      assert.equal(await footprint(x), print)
    }
    began = performance.now()
    assert.equal((await status(x)).source_revision, revision)
    t.diagnostic(`status without content ${Math.round(performance.now() - began)} ms`)
  })

  await t.test('correction at the same version, then a failed check goes back to it', async () => {
    const content = JSON.parse(next.content)
    content.catalog.p_blueprints.find(b => b.source_guid === extra[0]).product_name = 'Corrected'
    const after = (n, ...before) => ({ history: [n.toString(16).padStart(40, '0'), ...before, revision] })
    const fix = prepared(content, 0xa1, after(0xa1))
    assert.equal((await run(x, fix)).result, 'PUBLISHED')
    const stored = JSON.stringify((await x.rpc('get_scmdb_live_publication_v1', { p_with_content: true })).content)
    content.catalog.p_blueprints.find(b => b.source_guid === extra[0]).product_name = 'Second correction'
    const bad = prepared(content, 0xa2, after(0xa2, fix.manifest.source_revision))
    const wrong = async (name, args) => {
      const answer = await x.rpc(name, args)
      if (args.p_with_content) answer.content.catalog.p_rewards.pop()
      return answer
    }
    await assert.rejects(run(x, bad, { rpc: wrong }), /Restored/)
    assert.equal(JSON.stringify((await x.rpc('get_scmdb_live_publication_v1', { p_with_content: true })).content), stored)
    assert.deepEqual(await holding(), owned)
  })

  await t.test('the migration can be taken back, the catalog stays', async () => {
    await x.stack.migrate(safeUpdateRollback + publicationRollback)
    const [row] = await x.sql(`SELECT version, blueprint_total FROM public.scmdb_blueprint_datasets WHERE status = 'ACTIVE'`)
    assert.deepEqual([row.version, row.blueprint_total], [next.manifest.version, next.manifest.totals.blueprints])
    assert.deepEqual(await holding(), owned)
  })
})
