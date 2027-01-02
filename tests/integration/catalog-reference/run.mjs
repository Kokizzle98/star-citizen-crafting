// KATALOG-01 R3, the side of Web, on PostgreSQL 17 with safeupdate and PostgREST: two isolated
// databases as DEVELOP and PRODUCTION, the commands of the workflow and the code of the public
// address. Programs as in ../blueprint-sync/README.md. Desktop and sources are simulated. The
// generator is the stand-in; one test runs the real one on invented sources, from the repository or
// from the folder in VECTOR_CATALOG_TOOL.

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runGenerator } from '../../../scripts/scmdb-publish/catalog-generator.mjs'
import { createClient } from '../../../scripts/scmdb-publish/publish.mjs'
import { prepareContent } from '../../../scripts/scmdb-publish/prepare.mjs'
import { loadTsModule } from '../../../scripts/sync-scmdb-blueprint-catalog.mjs'
import { catalogReferenceMigration, openRelease } from '../../blueprint-sync-fixture.mjs'
import { helpers } from '../../blueprint-sync-scenarios.mjs'
import { commit, label, pin, simulatedClient, sourceFiles, syntheticContent } from '../../catalog-reference-fixture.mjs'
import { api, go, raw, referenced, scenarios, sourceFetch, workFolder } from '../../catalog-reference-scenarios.mjs'
import { prepared, run, state, token } from '../../scmdb-publication-scenarios.mjs'
import { httpDriver } from '../blueprint-sync/driver.mjs'
import { startStack } from '../blueprint-sync/stack.mjs'

const root = new URL('../../../', import.meta.url)
const { catalogReferenceResponse } = await import(await loadTsModule(root, 'lib/catalog/reference.ts'))
const stacks = []
const servers = []
after(async () => {
  for (const s of servers) { s.closeAllConnections(); s.close() }
  await Promise.all([rm(workFolder, { recursive: true, force: true }), ...stacks.map(s => s.stop())])
})

async function start(target) {
  const stack = await startStack({ index: true })
  stacks.push(stack)
  await stack.migrate(catalogReferenceMigration)
  await stack.sql(`SELECT private.scmdb_publisher_set('${target}', '${createHash('sha256').update(token).digest('hex')}')`)
  const { d } = httpDriver(stack)
  const rpc = (name, args, key = token) => createClient({ url: stack.url, key: stack.anonKey, token: key ?? '' })(name, args)
  for (let i = 0; ; i++) {
    try { await rpc('get_catalog_reference_v1', {}); break } catch (error) { if (i > 50) throw error }
    await new Promise(r => setTimeout(r, 100))
  }
  // The route of the web app, on its own port.
  const server = http.createServer(async (req, res) => {
    const answer = await catalogReferenceResponse(new Request('http://web/api/catalog/v1', { headers: req.headers }), { url: stack.url, key: stack.anonKey })
    res.writeHead(answer.status, Object.fromEntries(answer.headers)).end(Buffer.from(await answer.arrayBuffer()))
  })
  servers.push(server)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const web = `http://127.0.0.1:${server.address().port}/`
  return { stack, d, sql: stack.sql, rpc, web, public: async () => {
    const answer = await fetch(web)
    return answer.status === 200 ? answer.json() : null
  } }
}

/** One script as the workflow calls it. */
const script = (name, args, env = {}) => new Promise(resolve => execFile(process.execPath, [fileURLToPath(new URL(`scripts/scmdb-publish/${name}.mjs`, root)), ...args],
  { env: { PATH: process.env.PATH, ...env } }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, out: stdout + stderr })))
const command = (x, target, dir) => script('publish', ['--target', target, '--dir', dir],
  { SCMDB_TARGET_URL: x.stack.url, SCMDB_TARGET_ORIGIN: x.stack.url, SCMDB_TARGET_KEY: x.stack.anonKey, SCMDB_PUBLISH_TOKEN: token })
async function folder(name, source) {
  const dir = path.join(workFolder, name)
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'content.json'), source.content)
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(source.manifest))
  if (source.desktop) await writeFile(path.join(dir, 'reference.json'), JSON.stringify(source.desktop))
  return dir
}
const shared = ({ environment, catalog_revision, activation_seq, ...reference }) => reference

const develop = await start('DEVELOP')

test('the shared scenarios over HTTP', async t => {
  t.diagnostic(`safeupdate in the sessions of PostgREST: ${develop.stack.safeUpdate}`)
  for (const [name, scenario] of Object.entries(scenarios)) await t.test(name, () => scenario(develop))
})

test('two runs at the same time: everybody sees one of them, complete', async () => {
  const source = state('6.6.0-live.2600')
  const both = [await referenced(source, { edit: label('one') }), await referenced(source, { edit: label('two') })]
  const results = await Promise.allSettled(both.map(s => go(develop, s)))
  const active = await develop.public()
  assert.ok(both.some(s => s.desktop.reference.release_id === active.release_id))
  assert.ok(results.some(r => r.status === 'fulfilled'), JSON.stringify(results))
  // The earlier one may find itself overtaken or, with the older source, too late.
  for (const r of results) if (r.status === 'rejected') assert.match(r.reason.message, /SCMDB_PUBLISH_OVERTAKEN|CATALOG_REFERENCE_STALE/)
})

test('the complete real LIVE content of the mirror: one reference for both targets, the revision of the desktop interface', async () => {
  // The mirror is older than the scenarios above; databases of their own take it first.
  const [production, fresh] = await Promise.all([start('PRODUCTION'), start('DEVELOP')])
  const history = ['f'.repeat(40), ...Array.from({ length: 300 }, (_, i) => (300 - i).toString(16).padStart(40, '0'))]
  const real = await prepareContent({ sourceDir: fileURLToPath(new URL('data/scmdb', root)), revision: history[0], history, committedAt: '2026-12-01T00:00:00Z' })
  const source = await referenced(real)
  const dir = await folder('real', source)
  // PRODUCTION runs the version before without a reference, like 4.10.3 today.
  assert.equal((await command(production, 'PRODUCTION', await folder('plain', real))).code, 0)
  assert.equal((await fetch(production.web)).status, 503)
  for (const [x, target] of [[fresh, 'DEVELOP'], [production, 'PRODUCTION']]) {
    const { code, out } = await command(x, target, dir)
    assert.equal(code, 0, out)
    assert.match(out, /Catalog reference PUBLISHED: rel1_/)
    assert.match((await command(x, target, dir)).out, /Catalog reference UNCHANGED/)
  }
  const [a, b] = [await fresh.public(), await production.public()]
  assert.deepEqual(shared(a), shared(b))
  assert.deepEqual([a.environment, b.environment], ['DEVELOP', 'PRODUCTION'])

  // What a signed-in desktop hears from the existing interface.
  const h = helpers(fresh.d)
  await openRelease(fresh.sql)
  const account = await h.account('A-One')
  const index = await h.ok(account.desktop, 'get_blueprint_index_v1', { p_contract_version: 1 })
  assert.deepEqual([index.catalog_revision, index.dataset], [a.catalog_revision, a.game_version])
  const open = (environment, url) => {
    const client = simulatedClient({ environment, url, raw, api })
    client.fetch = sourceFetch
    return [client, () => client.update({ ask: globalThis.fetch })]
  }
  const [client, update] = open('DEVELOP', fresh.web)
  assert.equal(await update(), 'TAKEN')
  assert.deepEqual(client.state.documents.blueprints.blueprints.map(e => [e.id, e.tag]).sort(), index.entries.map(e => [e.source_guid, e.source_tag]).sort())
  assert.equal(await update(), 'UNCHANGED')
  assert.equal(await open('DEVELOP', production.web)[1](), 'KEPT', 'the address of the other environment')

  // A new version without a reference ends the answer; the old one is never shown for it.
  const changed = JSON.parse(real.content)
  changed.catalog.p_blueprints[0].product_name = 'changed'
  const later = (400).toString(16).padStart(40, '0')
  assert.equal((await run(production, prepared(changed, 400, { history: [later, ...history] }), { target: 'PRODUCTION' })).result, 'PUBLISHED')
  assert.equal(await production.public(), null)
})

test('the commands of the workflow with the real generator and invented sources', async () => {
  const tool = path.resolve(process.env.VECTOR_CATALOG_TOOL || fileURLToPath(new URL(`scripts/scmdb-publish/generators/${pin.generator_version}`, root)))
  const content = syntheticContent('900.0.0-live.9000001')
  const files = sourceFiles(content)
  const work = path.join(workFolder, 'real-tool')
  const clones = { scmdb: path.join(workFolder, 'scmdb'), scunpacked: path.join(workFolder, 'scunpacked') }
  const scmdb = await commit(clones.scmdb, 'scmdb', files, 'sync', '2027-01-01T00:00:00Z')
  const scunpacked = await commit(clones.scunpacked, 'scunpacked', files, '900.0.0-LIVE.9000001', '2027-01-01T00:00:00Z')
  const built = await script('catalog-generator', ['--tool', tool, '--version', '900.0.0-live.9000001', '--scmdb', clones.scmdb, '--scunpacked', clones.scunpacked, '--work', work])
  assert.equal(built.code, 0, built.out)
  const { bytes, sha256 } = (await import('../../../scripts/scmdb-publish/payload-hash.mjs')).serializeSyncPayload(content)
  const names = ['crafting_blueprints', 'merged'].map(k => `${k}-900.0.0-live.9000001.json`)
  const dir = await folder('tool', { content: bytes, manifest: { version: '900.0.0-live.9000001', content_sha256: sha256, source_history: [scmdb],
    files: Object.fromEntries(names.map(name => [name, createHash('sha256').update(files[`scmdb/data/${name}`]).digest('hex')])) } })
  await writeFile(path.join(workFolder, 'history.txt'), `${scunpacked}\n`)
  const made = await script('catalog-reference', ['--dir', dir, '--work', work, '--scunpacked-history-file', path.join(workFolder, 'history.txt')])
  assert.equal(made.code, 0, made.out)
  const { reference } = JSON.parse(await readFile(path.join(dir, 'reference.json'), 'utf8'))
  // A second build elsewhere, as on the machine of a player, gives the same values.
  const again = path.join(workFolder, 'elsewhere')
  await cp(path.join(work, 'input'), path.join(again, 'input'), { recursive: true })
  await runGenerator({ tool, pin, work: again })
  const proof = JSON.parse(await readFile(path.join(again, 'output', 'BUILD_NACHWEIS.json'), 'utf8'))
  assert.deepEqual(Object.values(proof.dateien).map(f => f.nutzdaten_sha256).sort(), Object.values(reference.outputs).sort())
})
