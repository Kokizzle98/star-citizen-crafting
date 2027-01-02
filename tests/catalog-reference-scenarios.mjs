// The proposal catalog-reference with publish.mjs: one state for Web and Desktop. Runs on
// PGlite in `npm test` and on PostgreSQL 17 with PostgREST in tests/integration/catalog-reference.
// `x` is that of scmdb-publication-scenarios.mjs, plus `x.public()`: the answer for everybody.

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buildReference, inputPaths, SOURCES } from '../scripts/scmdb-publish/catalog-reference.mjs'
import { publish, Unclear } from '../scripts/scmdb-publish/publish.mjs'
import { label, pin, sha256, simulatedClient, sourceFiles, standInGenerator, writeInput } from './catalog-reference-fixture.mjs'
import { extra, state, status } from './scmdb-publication-scenarios.mjs'

export const workFolder = await mkdtemp(path.join(tmpdir(), 'catalog-db-'))
const revision = i => i.toString(16).padStart(40, '0')
let n = 0
let second = 0

/** What the two public addresses answer, filled by referenced(). */
const provided = new Map()
export const raw = 'http://raw'
export const api = 'http://api'
export const sourceFetch = url => Promise.resolve(provided.has(url) ? new Response(provided.get(url)) : new Response('{}', { status: 404 }))

/** One source state with its reference. `edit` changes the source files that only the desktop uses. `data` is a folder with real SCMDB files. */
export async function referenced(source, { edit, head = ++second, generator_version = pin.generator_version } = {}) {
  const { version } = source.manifest
  const files = sourceFiles(JSON.parse(source.content), { edit })
  const history = Array.from({ length: head }, (_, i) => revision(head - i))
  const commits = {
    scunpacked: { sha: history[0], message: version.replace('live', 'LIVE'), date: '2027-01-01T00:00:00Z' },
    scmdb: { sha: source.manifest.source_revision, message: 'sync', date: '2027-01-01T00:00:00Z' },
  }
  const work = path.join(workFolder, `work-${++n}`)
  await writeInput(path.join(work, 'input'), version, files, commits)
  await standInGenerator({ input: path.join(work, 'input'), output: path.join(work, 'output') })
  const manifest = { ...source.manifest, files: Object.fromEntries(Object.entries(files).map(([name, text]) => [path.basename(name), sha256(text)])) }
  const reference = await buildReference({ content: source.content, manifest, pin: { ...pin, generator_version }, work })
  for (const i of inputPaths(version)) provided.set(`${raw}/${SOURCES[i.source]}/${commits[i.source].sha}/${i.path}`, files[`${i.source}/${i.path}`])
  for (const [name, c] of Object.entries(commits)) provided.set(`${api}/repos/${SOURCES[name]}/commits/${c.sha}`, JSON.stringify({ sha: c.sha, commit: { message: c.message, committer: { date: c.date } } }))
  return { ...source, desktop: { reference, catalog_source_history: history } }
}
export const go = (x, source, options = {}) => publish({ rpc: x.rpc, target: 'DEVELOP', waits: [1, 1, 1], ...source, ...options })
const send = (x, source, { operation = randomUUID(), retry = false, key } = {}) => x.rpc('publish_catalog_reference_v1', {
  p_content: source.content.toString('utf8'), p_content_sha256: source.manifest.content_sha256, p_source_revision: source.manifest.source_revision,
  p_source_committed_at: source.manifest.source_committed_at, p_source_history: source.manifest.source_history, p_operation_id: operation, p_retry_restored: retry,
  p_reference: source.desktop.reference, p_catalog_source_history: source.desktop.catalog_source_history }, key)
const webRevision = async x => (await x.sql(`SELECT private.blueprint_catalog_revision(d) AS r FROM public.scmdb_blueprint_datasets d WHERE d.source = 'SCMDB' AND d.channel = 'LIVE' AND d.status = 'ACTIVE'`))[0].r

/** What everybody gets belongs to the active catalog of Web, or is nothing. */
async function consistent(x, expected) {
  const seen = await x.public()
  if (!expected) return assert.equal(seen, null)
  const active = await status(x)
  const { environment, catalog_revision, activation_seq, ...reference } = seen
  assert.deepEqual(reference, expected.desktop.reference)
  assert.deepEqual([environment, catalog_revision, reference.game_version], ['DEVELOP', await webRevision(x), active.version])
  if (active.content_sha256) assert.equal(reference.content_sha256, active.content_sha256)
  return seen
}

/** The catalog the client has built from the sources, compared with the rows of Web. */
async function sameAsWeb(x) {
  const rows = await x.sql(`SELECT b.source_guid AS g, c.source_tag AS t, EXISTS (SELECT 1 FROM public.scmdb_blueprint_reward_sources r WHERE r.dataset_id = d.id AND r.blueprint_id = b.id) AS r
    FROM public.scmdb_blueprint_datasets d JOIN public.scmdb_blueprint_catalog c ON c.dataset_id = d.id JOIN public.blueprints b ON b.id = c.blueprint_id WHERE d.status = 'ACTIVE' AND d.source = 'SCMDB' AND d.channel = 'LIVE'`)
  const sorted = list => list.map(String).sort()
  assert.deepEqual(sorted(client.state.documents.blueprints.blueprints.map(b => [b.id, b.tag, b.sources.length > 0])), sorted(rows.map(r => [r.g, r.t, r.r])))
}

const name = text => b => { if (b.source_guid === extra[0]) b.product_name = text }
let a, corrected, b, client, source

export const scenarios = {
  async 'nothing is visible before a complete activation, and only the token may write'(x) {
    client = simulatedClient({ environment: 'DEVELOP', url: 'http://web', raw, api })
    client.fetch = sourceFetch
    client.ask = () => client.update({ ask: async () => {
      const body = await x.public()
      return body ? Response.json(body) : new Response('{}', { status: 503 })
    } })
    source = state('6.0.0-live.2000')
    a = await referenced(source)
    await consistent(x, null)
    assert.equal(await client.ask(), 'KEPT')
    assert.equal(client.state, null)
    for (const key of [null, 'x']) await assert.rejects(send(x, a, { key }), /SCMDB_PUBLISH_NOT_ALLOWED/)
    for (const key of [null, 'x']) await assert.rejects(x.rpc('withdraw_catalog_reference_v1', { p_activation_seq: 1, p_operation_id: randomUUID(), p_reason: 'x' }, key), /SCMDB_PUBLISH_NOT_ALLOWED/)
    await consistent(x, null)
  },

  async 'a catalog that is active already gets its reference without a change of its rows'(x) {
    assert.equal((await go(x, source)).result, 'PUBLISHED')
    await consistent(x, null)
    const rows = async () => (await x.sql('SELECT d.updated_at::text AS u, d.xmin::text AS x FROM public.scmdb_blueprint_datasets d WHERE d.status = \'ACTIVE\''))[0]
    const before = await rows()
    const result = await go(x, a)
    assert.deepEqual([result.result, result.referenceResult], ['UNCHANGED', 'PUBLISHED'])
    assert.deepEqual(await rows(), before)
    await consistent(x, a)
    assert.equal(await client.ask(), 'TAKEN')
    await sameAsWeb(x)
  },

  async 'the same reference again writes and loads nothing'(x) {
    const seen = await x.public()
    const loaded = client.loaded.length
    const result = await go(x, a)
    assert.deepEqual([result.result, result.referenceResult, result.activationSeq], ['UNCHANGED', 'UNCHANGED', seen.activation_seq])
    assert.deepEqual(await consistent(x, a), seen)
    assert.equal(await client.ask(), 'UNCHANGED')
    assert.equal(client.loaded.length, loaded)
  },

  async 'the same data from a later source revision or another generator format is a new activation'(x) {
    for (const generator_version of [undefined, 'catalog-local-v2']) {
      const before = await x.public()
      const next = await referenced(source, { generator_version, head: generator_version ? second : undefined })
      assert.equal(next.desktop.reference.release_id, a.desktop.reference.release_id)
      assert.equal((await go(x, next)).referenceResult, 'PUBLISHED')
      const seen = await consistent(x, next)
      assert.ok(seen.activation_seq > before.activation_seq)
      // A client that does not know the format keeps its catalog.
      assert.equal(await client.ask(), generator_version ? 'KEPT' : 'TAKEN')
    }
  },

  async 'a correction of the reference alone within one build: a new activation, the catalog of Web untouched'(x) {
    const before = [await webRevision(x), (await x.public()).activation_seq]
    corrected = await referenced(source, { edit: label('corrected') })
    const result = await go(x, corrected)
    assert.deepEqual([result.result, result.referenceResult], ['UNCHANGED', 'PUBLISHED'])
    const seen = await consistent(x, corrected)
    assert.equal(seen.catalog_revision, before[0])
    assert.ok(seen.activation_seq > before[1])
    assert.equal(await client.ask(), 'TAKEN')
  },

  async 'a correction whose check fails goes back alone and does not come back by itself'(x) {
    const wrong = await referenced(source, { edit: label('wrong') })
    let spoil = true
    // The public answer stays unreadable right after the activation.
    const rpc = async (call, args) => {
      if (call === 'get_catalog_reference_v1' && spoil) return { ...(await x.rpc(call, args)), activation_seq: 1 }
      if (call === 'withdraw_catalog_reference_v1') spoil = false
      return x.rpc(call, args)
    }
    await assert.rejects(go({ rpc }, wrong), e => /^CATALOG_REFERENCE_CHECK_FAILED: .*Taken back/.test(e.message))
    await consistent(x, corrected)
    await assert.rejects(go(x, wrong), /SCMDB_PUBLISH_RESTORED_BEFORE/)
    await consistent(x, corrected)
  },

  async 'a new build with added, removed and changed blueprints'(x) {
    source = state('6.1.0-live.2100', { drop: [extra[1]], change: name('renamed') })
    b = await referenced(source)
    assert.equal((await go(x, b)).result, 'PUBLISHED')
    await consistent(x, b)
    assert.equal(await client.ask(), 'TAKEN')
    await sameAsWeb(x)
    assert.ok(!client.state.documents.blueprints.blueprints.some(e => e.id === extra[1]))
    source = state('6.1.0-live.2100', { change: name('renamed again') })
    b = await referenced(source)
    assert.equal((await go(x, b)).result, 'PUBLISHED', 'a correction of the same build that Web sees too')
    await consistent(x, b)
  },

  async 'a failed check takes Web and reference back together; an older cached answer changes nothing'(x) {
    await client.ask()
    const old = await x.public()
    const c = await referenced(state('6.2.0-live.2200'))
    const seen = []
    const rpc = async (call, args) => {
      const answer = await x.rpc(call, args)
      if (call === 'publish_catalog_reference_v1') { seen.push(await x.public()); await client.ask() }
      if (call === 'get_scmdb_live_publication_v1' && args.p_with_content && answer.version === '6.2.0-live.2200') answer.content.catalog.p_blueprints.pop()
      return answer
    }
    await assert.rejects(go({ rpc }, c), /SCMDB_PUBLISH_CHECK_FAILED: .*Restored/)
    const back = await consistent(x, b)
    assert.ok(back.activation_seq > seen[0].activation_seq && seen[0].activation_seq > old.activation_seq)
    // The client had taken the new build and follows the decided way back.
    assert.equal(client.state.reference.game_version, '6.2.0-live.2200')
    const fetchOld = () => Promise.resolve(Response.json(old))
    assert.equal(await client.update({ ask: fetchOld }), 'KEPT')
    const loaded = client.loaded.length
    assert.equal(await client.ask(), 'TAKEN')
    assert.deepEqual([client.state.reference.game_version, client.loaded.length], ['6.1.0-live.2100', loaded])
    await assert.rejects(go(x, c), /SCMDB_PUBLISH_RESTORED_BEFORE/)
  },

  async 'a request without a clear answer is repeated and writes once'(x) {
    for (const source of [state('6.3.0-live.2300')]) {
      for (const edit of [undefined, label('after the break')]) {
        const next = await referenced(source, { edit })
        let broken = 0
        const rpc = async (call, args) => {
          const answer = await x.rpc(call, args)
          if (call === 'publish_catalog_reference_v1' && !broken++) throw new Unclear('no answer')
          return answer
        }
        const before = (await x.sql('SELECT count(*)::int AS n FROM private.catalog_references'))[0].n
        await go({ rpc }, next)
        assert.equal((await x.sql('SELECT count(*)::int AS n FROM private.catalog_references'))[0].n, before + 1)
        b = next
        await consistent(x, next)
      }
    }
  },

  async 'a run that another one overtakes before its check leaves the later reference and the catalog alone'(x) {
    const source = state('6.3.5-live.2350')
    const [first, later] = [await referenced(source, { edit: label('first') }), await referenced(source, { edit: label('later') })]
    const rpc = async (call, args) => {
      const answer = await x.rpc(call, args)
      if (call === 'publish_catalog_reference_v1') await go(x, later)
      return answer
    }
    await assert.rejects(go({ rpc }, first), e => /^SCMDB_PUBLISH_OVERTAKEN/.test(e.message))
    b = later
    await consistent(x, later)
  },

  async 'late and contradicting runs are refused and change neither side'(x) {
    const before = await x.public()
    const same = state('6.3.5-live.2350')
    const late = await referenced(same, { edit: label('late'), head: 1 })
    await assert.rejects(send(x, late), /CATALOG_REFERENCE_STALE/)
    await assert.rejects(send(x, await referenced(state('6.2.9-live.2299'))), /SCMDB_PUBLISH_STALE/)
    const ready = await referenced(state('6.4.0-live.2400'))
    const good = ready.desktop.reference
    const input = (i, change) => ({ inputs: good.inputs.map((e, k) => k === i ? { ...e, ...change } : e) })
    const sources = (name, change) => ({ sources: { ...good.sources, [name]: { ...good.sources[name], ...change } } })
    for (const change of [{ content_sha256: '0'.repeat(64) }, { game_version: '6.4.0-live.2401' }, { game_version: null }, { channel: 'PTU' }, { schema_version: 2 }, { schema_version: '3' }, { release_id: 'latest' },
      { generator_version: 'v1' }, { files: {} }, { note: 'x' }, { sources: null }, { sources: [] }, { sources: { ...good.sources, third: {} } },
      sources('scmdb', { repo: 'someone/else' }), sources('scmdb', { revision: 'main' }), sources('scmdb', { revision: 'f'.repeat(40) }), sources('scunpacked', { revision: 'f'.repeat(40) }), sources('scunpacked', { url: 'x' }),
      { inputs: null }, { inputs: {} }, { inputs: good.inputs.slice(1) }, { inputs: [...good.inputs, good.inputs[0]] }, { inputs: good.inputs.toReversed() }, { inputs: good.inputs.map(() => null) },
      input(3, { path: '../labels.json' }), input(3, { path: 'https://example.invalid/labels.json' }), input(3, { bytes: 0 }), input(3, { bytes: 1.5 }), input(3, { bytes: '5' }), input(3, { bytes: 134217729 }), input(3, { sha256: 'x' }), input(3, { sha256: null }), input(3, { extra: 1 }),
      { outputs: null }, { outputs: [] }, { outputs: { ...good.outputs, catalog: null } }, { outputs: { ...good.outputs, models: '0'.repeat(64) } }, { outputs: { catalog: good.outputs.catalog } }]) {
      await assert.rejects(send(x, { ...ready, desktop: { ...ready.desktop, reference: { ...good, ...change } } }), /CATALOG_REFERENCE_INVALID/, JSON.stringify(change).slice(0, 200))
    }
    await assert.rejects(send(x, { ...ready, desktop: { ...ready.desktop, reference: null } }), /CATALOG_REFERENCE_INVALID/)
    await assert.rejects(x.rpc('withdraw_catalog_reference_v1', { p_activation_seq: before.activation_seq - 1, p_operation_id: randomUUID(), p_reason: 'x' }), /CATALOG_REFERENCE_WITHDRAW_REFUSED/)
    assert.deepEqual(await x.public(), before)
  },

  async 'the line of the second source is complete, valid and contains the accepted revision, or nothing changes'(x) {
    const everything = async () => JSON.stringify(await x.sql(`SELECT (SELECT json_agg(r ORDER BY r.activation_seq) FROM private.catalog_references r) AS r,
      (SELECT json_agg(h) FROM private.catalog_source_head h) AS h, (SELECT json_agg(h) FROM private.scmdb_source_head h) AS s,
      (SELECT count(*) FROM private.scmdb_publications) AS p, (SELECT json_agg(json_build_array(d.id, d.version, d.status, d.xmin::text) ORDER BY d.id) FROM public.scmdb_blueprint_datasets d) AS d`))
    const before = await everything()
    // A newer build through the real functions of 006: there the same line would be believed.
    const ready = await referenced(state('6.4.5-live.2450'))
    const good = ready.desktop.catalog_source_history
    const head = ready.desktop.reference.sources.scunpacked.revision
    const other = 'e'.repeat(40)
    const old = (await x.sql('SELECT revision FROM private.catalog_source_head'))[0].revision
    assert.ok(good.includes(old) && head === good[0] && head !== old)
    const without = good.filter(r => r !== old)
    for (const [history, pattern] of [
      [[head, null], /CATALOG_REFERENCE_INVALID/], [[...without, null], /CATALOG_REFERENCE_INVALID/], [[...good, null], /CATALOG_REFERENCE_INVALID/], [[null, ...good], /CATALOG_REFERENCE_INVALID/],
      [[...good, 'main'], /CATALOG_REFERENCE_INVALID/], [[...good, ''], /CATALOG_REFERENCE_INVALID/], [[...good, old.toUpperCase() + ' '], /CATALOG_REFERENCE_INVALID/], [[...good, old], /CATALOG_REFERENCE_INVALID/],
      [[], /CATALOG_REFERENCE_INVALID/], [null, /CATALOG_REFERENCE_INVALID/], [[other, ...good.slice(1)], /CATALOG_REFERENCE_INVALID/],
      [without, /CATALOG_REFERENCE_STALE/], [[head], /CATALOG_REFERENCE_STALE/], [[head, other], /CATALOG_REFERENCE_STALE/],
    ]) {
      await assert.rejects(send(x, { ...ready, desktop: { ...ready.desktop, catalog_source_history: history } }), pattern, JSON.stringify(history)?.slice(0, 120))
      assert.equal(await everything(), before, 'head, references and catalog are as before')
    }
    b = ready
    assert.equal((await send(x, ready)).reference_result, 'PUBLISHED')
    await consistent(x, ready)
    assert.equal((await x.sql('SELECT revision FROM private.catalog_source_head'))[0].revision, head)
  },

  async 'a catalog that came without a reference has no answer, and its way back brings the reference again'(x) {
    const { desktop: _, ...plain } = await referenced(state('6.5.0-live.2500'))
    await go(x, plain)
    await consistent(x, null)
    assert.equal(await client.ask(), 'KEPT')
    const { publication_id, operation_id } = await status(x)
    await x.rpc('restore_scmdb_live_v1', { p_publication_id: publication_id, p_operation_id: operation_id, p_reason: 'test' })
    await consistent(x, b)
    // An edit past every publication also changes the revision of Web.
    await x.sql(`UPDATE public.scmdb_blueprint_catalog c SET product_name = 'edited' FROM public.blueprints p WHERE p.id = c.blueprint_id AND p.source_guid = '${extra[0]}'`)
    await consistent(x, null)
  },
}

export { client }
