// The reference for the desktop without a database: picking the revisions, building, refusing, the
// public address and the samples for the desktop project. Generator and desktop are stand-ins.

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { collectInput, runGenerator } from '../scripts/scmdb-publish/catalog-generator.mjs'
import { buildReference, checkReference, inputPaths } from '../scripts/scmdb-publish/catalog-reference.mjs'
import { serializeSyncPayload } from '../scripts/scmdb-publish/payload-hash.mjs'
import { loadTsModule } from '../scripts/sync-scmdb-blueprint-catalog.mjs'
import { commit, label, pin, sha256, simulatedClient, sourceFiles, standInGenerator, syntheticContent, writeInput } from './catalog-reference-fixture.mjs'
import { writeSamples } from './integration/catalog-reference/samples.mjs'
import { serve } from './integration/catalog-reference/serve.mjs'

const work = await mkdtemp(path.join(tmpdir(), 'catalog-reference-'))
after(() => rm(work, { recursive: true, force: true }))
const VERSION = '900.0.0-live.9000001'
const MESSAGE = '900.0.0-LIVE.9000001'
const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
let n = 0

/** `spoil` changes the folders after the build, `edit` the documents of the generator, `source` the source files. */
async function build({ content = syntheticContent(VERSION), edit, source, spoil, manifest = {}, files: change } = {}) {
  const dir = path.join(work, `build-${++n}`)
  const files = sourceFiles(content, { edit: source })
  await writeInput(path.join(dir, 'input'), VERSION, files, { scunpacked: { sha: B, message: MESSAGE, date: '2027-01-01T00:00:00Z' }, scmdb: { sha: A, message: 'sync', date: '2027-01-01T00:00:00Z' } })
  await standInGenerator({ input: path.join(dir, 'input'), output: path.join(dir, 'output'), edit })
  await spoil?.(dir)
  const { bytes, sha256: content_sha256 } = serializeSyncPayload(content)
  return buildReference({ content: bytes, pin, work: dir, manifest: { version: VERSION, content_sha256, source_history: [A],
    files: { ...Object.fromEntries(Object.entries(files).map(([name, text]) => [path.basename(name), sha256(text)])), ...change }, ...manifest } })
}

test('a reference holds revisions, sizes and checksums, and nothing of the data', async () => {
  const reference = await build()
  assert.deepEqual(reference.inputs.map(({ source, path: p }) => ({ source, path: p })), inputPaths(VERSION))
  assert.deepEqual([reference.sources.scmdb.revision, reference.sources.scunpacked.revision, reference.generator_version], [A, B, 'catalog-local-v1'])
  assert.doesNotMatch(JSON.stringify(reference), /synthetic|SYN_/i)
  assert.ok(JSON.stringify(reference).length < 4096)
  assert.deepEqual(await build(), reference, 'the same after a second build')
  const corrected = await build({ source: label('corrected') })
  assert.notEqual(corrected.release_id, reference.release_id)
  assert.equal(corrected.content_sha256, reference.content_sha256)
})

test('the revisions are the last ones that count for this LIVE build', async () => {
  const clones = { scmdb: path.join(work, 'scmdb'), scunpacked: path.join(work, 'scunpacked') }
  const files = sourceFiles(syntheticContent(VERSION))
  const add = (source, message, more = files) => commit(clones[source], source, more, message, '2027-01-01T10:00:00+05:00')
  const collect = (version = VERSION) => collectInput({ ...clones, version, out: path.join(work, `input-${++n}`) })
  await add('scunpacked', '900.0.0-PTU.9000001')
  const scmdb = await add('scmdb', 'sync')
  await assert.rejects(collect(), /CATALOG_SOURCE_NOT_READY: scunpacked has no commit for this LIVE build/)
  await add('scunpacked', MESSAGE)
  const corrected = await add('scunpacked', `${MESSAGE} again`, { 'scunpacked/note.txt': 'x' })
  // What follows belongs to something else.
  await add('scunpacked', '900.1.0-PTU.9000003', { 'scunpacked/labels.json': '{}' })
  await add('scmdb', 'sync without a change for LIVE', { 'scmdb/data/merged-900.1.0-ptu.9000003.json': '{}' })
  assert.deepEqual(await collect(), { scmdb, scunpacked: corrected })
  const input = path.join(work, `input-${n}`)
  const meta = JSON.parse(await readFile(path.join(input, 'EINGANG.json'), 'utf8'))
  assert.deepEqual([meta.repos.scmdb.commit_datum, meta.repos.scunpacked.commit_message], ['2027-01-01T05:00:00Z', `${MESSAGE} again`], 'as the GitHub API says it')
  assert.equal(await readFile(path.join(input, 'scunpacked/labels.json'), 'utf8'), files['scunpacked/labels.json'])
  await assert.rejects(collect('900.1.0-live.9000002'), /CATALOG_SOURCE_NOT_READY: scunpacked has no commit/)
  await add('scunpacked', '900.1.0-LIVE.9000002')
  await assert.rejects(collect('900.1.0-live.9000002'), /CATALOG_SOURCE_NOT_READY: scmdb, a revision or file is missing/)
  await assert.rejects(collect('900.1.0-ptu.9000003'), /CATALOG_GENERATOR_INPUT_INVALID/)
  await assert.rejects(collectInput({ ...clones, scmdb: path.join(work, 'nowhere'), version: VERSION, out: path.join(work, 'x') }), /CATALOG_SOURCE_NOT_READY/)
})

test('input or output that is incomplete, changed or of another build is refused', async () => {
  const output = (dir, role) => path.join(dir, 'output', `${role}_${VERSION}.json`)
  const json = (file, change) => async dir => {
    const value = JSON.parse(await readFile(path.join(dir, file), 'utf8'))
    change(value)
    await writeFile(path.join(dir, file), JSON.stringify(value))
  }
  for (const [spoil, code] of [
    [d => rm(output(d, 'catalog')), /GENERATOR_OUTPUT_INVALID: files/],
    [d => writeFile(output(d, 'catalog'), '{}'), /not the file of the proof/],
    [d => writeFile(path.join(d, 'output', 'notes.txt'), 'x'), /GENERATOR_OUTPUT_INVALID: files/],
    [json('output/BUILD_NACHWEIS.json', p => { p.generatoren['build_location_names.py'] = '0'.repeat(64) }), /CATALOG_GENERATOR_CHANGED/],
    [json('output/BUILD_NACHWEIS.json', p => { p.eingang_sha256 = '0'.repeat(64) }), /GENERATOR_OUTPUT_INVALID: proof/],
    [d => writeFile(path.join(d, 'input/scunpacked/labels.json'), '{}'), /GENERATOR_INPUT_INVALID: labels.json/],
    [d => rm(path.join(d, 'input/scunpacked/ships.json')), /GENERATOR_INPUT_INVALID: ships.json/],
    [json('input/EINGANG.json', m => { m.repos.scmdb.repo = 'someone/else' }), /GENERATOR_INPUT_INVALID: scmdb/],
    [json('input/EINGANG.json', m => { m.ziel_build = '900.0.0-live.1' }), /GENERATOR_INPUT_INVALID: build/],
  ]) await assert.rejects(build({ spoil }), code)
  await assert.rejects(build({ files: { [`merged-${VERSION}.json`]: '0'.repeat(64) } }), /CATALOG_REFERENCE_DIFFERS_FROM_WEB: data\/merged/)
  await assert.rejects(build({ manifest: { source_history: [B] } }), /CATALOG_REFERENCE_SOURCE_INVALID/)
  await assert.rejects(build({ edit: d => { d.location_names.build = '900.0.0-live.1' } }), /DIFFERS_FROM_WEB: game version/)
})

test('a catalog that every client would refuse is not announced', async () => {
  const few = files => { files['scunpacked/labels.json'] = { Stanton_syn_location: 'one' } }
  await assert.rejects(build({ source: few }), /CATALOG_REFERENCE_CONTENTS_INVALID: location_names, 1 of at least 100/)
  await assert.rejects(build({ content: syntheticContent(VERSION, { count: 99 }) }), /CONTENTS_INVALID: blueprints, 99 of at least 100/)
  for (const [edit, code] of [
    [d => { d.catalog.ships = {} }, /ships, 0/], [d => { d.catalog.items = {} }, /items, 0/], [d => { d.catalog.commodities = {} }, /commodities, 0/],
    [d => { Object.values(d.catalog.commodities)[0].mined_at = [[1]] }, /mined_at/], [d => { Object.values(d.catalog.commodities)[0].sold_at = [''] }, /sold_at/],
    [d => { d.catalog.deposits = { x: { parts: [{ id: 'unknown' }] } } }, /deposits/],
  ]) await assert.rejects(build({ edit }), code)
})

test('GUIDs, tags, recipes and rewards must be those of Web', async () => {
  const cases = {
    'blueprints, 1': d => { d.blueprints.blueprints.pop() },
    'blueprints, 2': d => { d.blueprints.blueprints[0].id = '00000000-0000-4000-8000-0000000000ff' },
    'duplicate blueprints, 1': d => { d.blueprints.blueprints.push(d.blueprints.blueprints[0]) },
    'tags, 1': d => { d.blueprints.blueprints[0].tag = 'other' },
    'recipes, 1': d => { d.blueprints.blueprints[0].slots[0].options[0].qty++ },
    'rewards, 1': d => { d.blueprints.blueprints[0].sources = [] },
    'rewards, 2': d => { d.blueprints.contracts = [] },
  }
  for (const [message, edit] of Object.entries(cases)) {
    await assert.rejects(build({ edit }), e => e.message === `CATALOG_REFERENCE_DIFFERS_FROM_WEB: ${message}`, message)
  }
})

test('the samples: a client by the rules takes, keeps and returns as each step expects', async () => {
  const dir = path.join(work, 'samples')
  await writeSamples(dir)
  const server = await serve(0, dir)
  try {
    const at = place => ({ url: `${server.url}${place}/api/catalog/v1`, raw: `${server.url}/raw`, api: `${server.url}/api` })
    const client = simulatedClient({ environment: 'DEVELOP', ...at('') })
    const offline = () => Promise.reject(new TypeError('offline'))
    assert.deepEqual([await client.update({ ask: offline }), client.state], ['KEPT', null], 'a first start without a network has no catalog')
    const play = async (client, step, place = '') => {
      assert.equal((await fetch(`${server.url}/step/${place}${step.name}`)).status, 200)
      const before = client.state
      const loaded = client.loaded.length
      assert.equal(await client.update(), step.expected, step.name)
      if (step.expected !== 'TAKEN') assert.equal(client.state, before, `${step.name}: untouched`)
      const count = client.loaded.length - loaded
      if (step.loads === 'none') assert.equal(count, 0, step.name)
      if (step.loads === 'all') assert.equal(count, 13, step.name)
      const { game_version, sources, outputs, release_id } = client.state.reference
      assert.deepEqual({ game_version, activation_seq: client.state.sequence, catalog_revision: client.state.revision, release_id, sources, outputs }, step.active, step.name)
      if (step.name === 'result-differs') assert.equal(count, 13, 'refused only after the build')
    }
    assert.equal(server.steps.length, 29)
    for (const step of server.steps) await play(client, step)
    assert.equal(client.state.reference.game_version, VERSION)
    assert.equal(await client.update({ ask: offline }), 'KEPT')

    // The other environment in the same profile: its own state, the same built files.
    const kept = client.state
    const production = simulatedClient({ environment: 'PRODUCTION', ...at('/production'), profile: client.profile })
    assert.equal(production.state, null)
    assert.equal(await production.update(), 'TAKEN')
    assert.deepEqual([production.state.sequence, production.loaded, production.state.documents === kept.documents], [7, [], true])
    assert.equal(client.state, kept, 'the higher number of DEVELOP stays its own')
    for (const c of [client, production]) assert.equal(await c.update(), 'UNCHANGED')
    assert.equal(await simulatedClient({ environment: 'PRODUCTION', ...at(''), profile: client.profile }).update(), 'KEPT', 'the address of the other environment')
    // A session in the request would be noticed.
    assert.equal((await fetch(at('').url, { headers: { cookie: 'session=x' } })).status, 400)
    for (const { name, steps } of server.sequences) {
      const fresh = simulatedClient({ environment: 'DEVELOP', ...at('') })
      for (const step of steps) await play(fresh, step, `${name}/`)
    }
  } finally {
    server.close()
  }
})

test('the public address: the answer of the database, ETag, and 503 for everything else', async () => {
  const { catalogReferenceResponse } = await import(await loadTsModule(new URL('../', import.meta.url), 'lib/catalog/reference.ts'))
  const answer = { ...(await build()), environment: 'DEVELOP', catalog_revision: `cat1_${'1'.repeat(32)}`, activation_seq: 5 }
  const config = { url: 'https://db.example.invalid', key: 'publishable' }
  const ask = (reply, headers = {}) => catalogReferenceResponse(new Request('https://vectorverse.app/api/catalog/v1', { headers: { cookie: 'session=secret', ...headers } }), config,
    async (url, init) => {
      assert.equal(url, 'https://db.example.invalid/rest/v1/rpc/get_catalog_reference_v1')
      assert.deepEqual(Object.keys(init.headers), ['apikey', 'content-type'], 'nothing of the caller goes on')
      return reply()
    })
  const ok = await ask(() => Response.json(answer))
  assert.deepEqual([ok.status, await ok.json(), ok.headers.get('set-cookie')], [200, answer, null])
  assert.match(ok.headers.get('content-type'), /^application\/json/)
  const etag = ok.headers.get('etag')
  for (const header of [etag, `W/${etag}`, `"x", ${etag}`]) assert.equal((await ask(() => Response.json(answer), { 'if-none-match': header })).status, 304)
  const unchanged = await ask(() => Response.json(answer), { 'if-none-match': etag })
  assert.deepEqual([await unchanged.text(), unchanged.headers.get('etag')], ['', etag])
  // Only the number of the activation differs: a new answer under a new ETag.
  const next = await ask(() => Response.json({ ...answer, activation_seq: 6 }), { 'if-none-match': etag })
  assert.deepEqual([next.status, (await next.json()).activation_seq, next.headers.get('etag') === etag], [200, 6, false])
  for (const reply of [() => Response.json(null), () => Response.json({ code: 'PGRST202' }, { status: 404 }), () => new Response('<html>'),
    () => { throw new TypeError('down') }, () => Response.json({ ...answer, extra: 'x' })]) {
    const response = await ask(reply)
    assert.deepEqual([response.status, await response.json(), response.headers.get('cache-control'), response.headers.get('retry-after')],
      [503, { error: 'CATALOG_NOT_AVAILABLE' }, 'no-store', '900'])
  }
})

test('the contract names one address per environment, and the protected preview is none of them', async () => {
  const text = await readFile(new URL('../docs/proposed/CATALOG_REFERENCE_V3.md', import.meta.url), 'utf8')
  assert.deepEqual(Object.fromEntries([...text.matchAll(/^\| (DEVELOP|PRODUCTION) \| `(https:[^`]+)` \|\r?$/gm)].map(m => [m[1], m[2]])), {
    DEVELOP: 'https://catalog-dev.vectorverse.app/api/catalog/v1', PRODUCTION: 'https://vectorverse.app/api/catalog/v1',
  })
  assert.doesNotMatch(text, /develop\.vectorverse\.app\/api/)
})

test('the session of the web app is never touched at the public address', async () => {
  const text = await readFile(new URL('../middleware.ts', import.meta.url), 'utf8')
  const matcher = new RegExp(`^${/matcher: \['(.+)'\]/.exec(text)[1].replaceAll('\\\\', '\\')}$`)
  assert.equal(matcher.test('/api/catalog/v1'), false)
  for (const other of ['/', '/api/catalog/v1/x', '/api/catalog/v10', '/api/catalog', '/vector']) assert.equal(matcher.test(other), true, other)
})

test('the generator runs only in its pinned version, without the environment of the run', { skip: process.platform === 'win32' && 'the run is on Linux' }, async () => {
  const tool = await mkdtemp(path.join(work, 'tool-'))
  // A synthetic generator with the call of the real one.
  const code = `import argparse, json, os, pathlib
a = argparse.ArgumentParser(); a.add_argument('befehl'); a.add_argument('--eingang'); a.add_argument('--ziel')
a = a.parse_args(); z = pathlib.Path(a.ziel); z.mkdir()
(z / 'seen.json').write_text(json.dumps([a.befehl, pathlib.Path(a.eingang).name, 'PROBE_SECRET' in os.environ]))`
  await writeFile(path.join(tool, 'entry.py'), code)
  const own = { entry: 'entry.py', files: { 'entry.py': sha256(code) } }
  const call = async (more = {}) => {
    const place = path.join(work, `gen-${++n}`)
    await mkdir(place)
    await runGenerator({ tool, pin: own, work: place, ...more })
    return JSON.parse(await readFile(path.join(place, 'output', 'seen.json'), 'utf8'))
  }
  process.env.PROBE_SECRET = 'x'
  try { assert.deepEqual(await call(), ['build', 'input', false]) } finally { delete process.env.PROBE_SECRET }
  await writeFile(path.join(tool, 'entry.py'), `${code}\n`)
  await assert.rejects(call(), /CATALOG_GENERATOR_CHANGED/)
  await assert.rejects(call({ pin }), /CATALOG_GENERATOR_NOT_CONNECTED/)
  await assert.rejects(call({ tool: undefined }), /CATALOG_GENERATOR_NOT_CONNECTED/)
})

test('the generator in the repository is exactly the pinned one and keeps its bytes on every system', async () => {
  const folder = `scripts/scmdb-publish/generators/${pin.generator_version}`
  const at = name => new URL(`../${folder}/${name}`, import.meta.url)
  assert.deepEqual((await readdir(at(''))).sort(), Object.keys(pin.files).sort())
  for (const [name, expected] of Object.entries(pin.files)) {
    const bytes = await readFile(at(name))
    assert.equal(sha256(bytes), expected, name)
    assert.ok(!bytes.includes('\r'), name)
  }
  assert.match(await readFile(new URL('../.gitattributes', import.meta.url), 'utf8'), new RegExp(`^${folder}/\\*\\.py text eol=lf\\r?$`, 'm'))
})

test('a reference with anything unknown is invalid', async () => {
  const good = await build()
  checkReference(structuredClone(good))
  for (const change of [{ schema_version: 1 }, { files: {} }, { channel: 'PTU' }, { generator_version: 'x' }, { inputs: good.inputs.toReversed() }, { outputs: {} }, { sources: {} }]) {
    assert.throws(() => checkReference({ ...good, ...change }), /CATALOG_REFERENCE_INVALID/)
  }
})
