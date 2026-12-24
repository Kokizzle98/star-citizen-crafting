// Behaviour of the automatic LIVE publication (migration blueprints/006 and
// scripts/scmdb-publish). Runs against PGlite in `npm test` and against real
// PostgreSQL and PostgREST in tests/integration/scmdb-publish.
//
// `x.rpc(name, args, token)` calls like the workflow, `x.sql` is the superuser.

import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { serializeSyncPayload } from '../scripts/scmdb-publish/payload-hash.mjs'
import { prepareContent } from '../scripts/scmdb-publish/prepare.mjs'
import { publish, Refused, Unclear, Unknown } from '../scripts/scmdb-publish/publish.mjs'
import { guids as seedGuids, openRelease } from './blueprint-sync-fixture.mjs'

export const token = randomBytes(32).toString('base64url')
export const setToken = `SELECT private.scmdb_publisher_set('DEVELOP', '${createHash('sha256').update(token).digest('hex')}')`

const mirror = JSON.parse((await prepareContent({
  sourceDir: fileURLToPath(new URL('../data/scmdb', import.meta.url)), revision: 'a'.repeat(40), history: ['a'.repeat(40)], committedAt: '2026-01-01T00:00:00Z',
})).content)

/** The first contracts of the real mirror with everything they refer to; small and complete. */
const base = (() => {
  const contracts = [...new Set(mirror.catalog.p_rewards.map(r => r.source_contract_id))].slice(0, 40)
  const rewards = mirror.catalog.p_rewards.filter(r => contracts.includes(r.source_contract_id))
  const guids = new Set(rewards.map(r => r.blueprint_source_guid))
  // Blueprints without a reward, free to change and to remove, one of them a known review case.
  const free = mirror.catalog.p_blueprints.filter(b => !guids.has(b.source_guid))
  const extra = [...free.filter(b => b.review_state === 'VALID').slice(0, 3), free.find(b => b.review_state !== 'VALID')]
  for (const b of extra) guids.add(b.source_guid)
  return { rewards, guids, extra: extra.map(b => b.source_guid) }
})()
export const extra = base.extra

const revisionOf = n => n.toString(16).padStart(40, '0')
let committed = 0

/** One small source state. `drop`: GUIDs that vanished; `change`: edits of catalog rows. */
export function state(version, { drop = [], change = () => {}, revision = ++committed, ...source } = {}) {
  const blueprints = structuredClone(mirror.catalog.p_blueprints.filter(b => base.guids.has(b.source_guid) && !drop.includes(b.source_guid)))
  blueprints.forEach(change)
  const rewards = base.rewards
  const valid = blueprints.filter(b => b.review_state === 'VALID').length
  const documents = mirror.fabricator
  const kept = new Set(blueprints.map(b => b.source_guid))
  const content = {
    catalog: {
      ...mirror.catalog, p_version: version,
      p_catalog_source_file: `crafting_blueprints-${version}.json`, p_reward_source_file: `merged-${version}.json`,
      p_blueprint_total: blueprints.length, p_blueprint_valid: valid, p_blueprint_review_required: blueprints.length - valid,
      p_reward_total: rewards.length,
      p_duplicate_source_rows: rewards.length
        - new Set(rewards.map(r => `${r.source_contract_id} ${r.source_pool_guid} ${r.blueprint_source_guid}`)).size,
      p_blueprints: blueprints, p_rewards: rewards,
    },
    fabricator: {
      blueprints: { ...documents.blueprints, version, blueprints: documents.blueprints.blueprints.filter(b => kept.has(b.guid)) },
      items: { ...documents.items, version, items: documents.items.items.slice(0, 5) },
    },
  }
  return prepared(content, revision, source)
}

/**
 * Any content in the form of prepare.mjs. The commits form one line, so a higher `revision` is a later commit;
 * `history` and `committedAt` replace its ancestors and its time.
 */
export function prepared(content, revision = ++committed, { history, committedAt } = {}) {
  const { bytes, sha256 } = serializeSyncPayload(content)
  return { content: bytes, manifest: {
    version: content.catalog.p_version, content_sha256: sha256, source_revision: revisionOf(revision),
    source_history: history ?? Array.from({ length: revision }, (_, i) => revisionOf(revision - i)),
    source_committed_at: committedAt ?? new Date(Date.UTC(2026, 0, 1) + revision * 1000).toISOString(),
  } }
}

export const run = (x, source, options = {}) =>
  publish({ rpc: x.rpc, target: 'DEVELOP', waits: [1, 1, 1], ...source, ...options })
export const direct = (x, { content, manifest }, retry = false, key, operation = randomUUID()) => x.rpc('publish_scmdb_live_v1', {
  p_content: content.toString('utf8'), p_content_sha256: manifest.content_sha256, p_source_revision: manifest.source_revision,
  p_source_committed_at: manifest.source_committed_at, p_source_history: manifest.source_history, p_operation_id: operation,
  p_retry_restored: retry }, key)
/** Takes the active publication back, as the run that wrote it. */
export const restore = async (x, { publication_id: id, operation_id: operation }) =>
  x.rpc('restore_scmdb_live_v1', { p_publication_id: id, p_operation_id: operation, p_reason: 'test' })
export const status = x => x.rpc('get_scmdb_live_publication_v1', { p_with_content: false })

/** Everything a publication may touch, as one comparable value; `xmin` shows a write of the same value too. */
export const footprint = async x => JSON.stringify(await x.sql(`SELECT
  (SELECT json_agg(json_build_array(d.id, d.status, d.version, d.xmin::text) ORDER BY d.id) FROM public.scmdb_blueprint_datasets d) AS datasets,
  (SELECT md5(string_agg(c::text || c.xmin::text, '' ORDER BY c.dataset_id, c.blueprint_id)) FROM public.scmdb_blueprint_catalog c) AS catalog,
  (SELECT md5(string_agg(r::text || r.xmin::text, '' ORDER BY r::text)) FROM public.scmdb_blueprint_reward_sources r) AS rewards,
  (SELECT json_agg(json_build_array(f.dataset_id, f.content_id, f.xmin::text)) FROM public.scmdb_fabricator_sources f) AS fabricator,
  (SELECT count(*)::int FROM public.blueprints) AS identities,
  (SELECT count(*)::int FROM private.scmdb_publications) AS publications`))

const windowStatus = async x => (await x.sql(
  'SELECT private.blueprint_window_status(private.blueprint_current_window(), clock_timestamp()) AS status'))[0].status

/** Runs in this order; each one continues with the state of the one before. */
export const scenarios = {
  async 'only the token of this target is accepted, and nobody else may call the functions'(x) {
    const source = state('4.10.3-live.100')
    const before = await footprint(x)
    for (const wrong of [null, '', 'x', `${token}x`]) {
      await assert.rejects(x.rpc('get_scmdb_live_publication_v1', { p_with_content: false }, wrong), /SCMDB_PUBLISH_NOT_ALLOWED/)
      await assert.rejects(direct(x, source, false, wrong), /SCMDB_PUBLISH_NOT_ALLOWED/)
      await assert.rejects(x.rpc('restore_scmdb_live_v1', { p_publication_id: 1, p_operation_id: randomUUID(), p_reason: 'x' }, wrong), /SCMDB_PUBLISH_NOT_ALLOWED/)
    }
    await assert.rejects(run(x, source, { target: 'PRODUCTION' }), /SCMDB_PUBLISH_WRONG_TARGET/)
    assert.equal(await footprint(x), before)
    const [rights] = await x.sql(`SELECT
      has_function_privilege('authenticated', 'public.publish_scmdb_live_v1(text, text, text, timestamptz, text[], uuid, boolean)', 'EXECUTE') AS a,
      has_function_privilege('service_role', 'public.publish_scmdb_live_v1(text, text, text, timestamptz, text[], uuid, boolean)', 'EXECUTE') AS s,
      has_function_privilege('anon', 'private.scmdb_activate(jsonb)', 'EXECUTE') AS i,
      has_function_privilege('anon', 'private.scmdb_publisher_set(text, text)', 'EXECUTE') AS t,
      has_table_privilege('anon', 'public.scmdb_fabricator_sources', 'SELECT') AS n,
      has_table_privilege('authenticated', 'public.scmdb_fabricator_sources', 'INSERT,UPDATE,DELETE') AS w,
      has_table_privilege('authenticated', 'public.scmdb_fabricator_sources', 'SELECT') AS r`)
    assert.deepEqual(rights, { a: false, s: false, i: false, t: false, n: false, w: false, r: true })
  },

  async 'a new state is published, read back and reported'(x) {
    const source = state('4.10.3-live.100')
    const lines = []
    const result = await run(x, source, { report: line => lines.push(line) })
    assert.deepEqual([result.result, result.version], ['PUBLISHED', '4.10.3-live.100'])
    assert.ok(lines.some(l => l.includes('read back and equal')))
    const now = await status(x)
    assert.equal(now.content_sha256, source.manifest.content_sha256)
    assert.equal(now.content, null)
    x.first = source
  },

  async 'the same data again writes nothing, also from a newer source revision'(x) {
    const before = await footprint(x)
    assert.equal((await run(x, x.first)).result, 'UNCHANGED')
    assert.equal((await run(x, state('4.10.3-live.100'))).result, 'UNCHANGED')
    assert.equal(await footprint(x), before)
  },

  async 'a new version keeps every internal id, ownership and history; vanished blueprints return under the same id'(x) {
    const [gone] = extra
    const a = await x.h.account('Pub-One')
    const id = async () => (await x.sql('SELECT id FROM public.blueprints WHERE source_guid = $1', [gone]))[0].id
    const blueprint = await id()
    await x.h.ok(a.session, 'set_blueprint_state_v1', await x.h.set(a.session, a.players[0], blueprint, 'OWNED'))
    const owned = await x.h.counts(a.user)
    const offered = async () => (await x.sql(`SELECT count(*)::int AS n FROM public.scmdb_blueprint_catalog c
      JOIN public.scmdb_blueprint_datasets d ON d.id = c.dataset_id AND d.status = 'ACTIVE' WHERE c.blueprint_id = $1`, [blueprint]))[0].n
    const mine = async () => (await x.h.state(a.session)).entries.filter(e => e.blueprint_id === blueprint).length
    assert.deepEqual([await offered(), await mine()], [1, 1])

    assert.equal((await run(x, state('5.0.0-live.200', { drop: [gone] }))).result, 'PUBLISHED')
    assert.deepEqual([await offered(), await mine(), await id()], [0, 1, blueprint], 'hidden from the offer, still owned')
    assert.deepEqual(await x.h.counts(a.user), owned)

    x.five = state('5.0.1-live.300')
    assert.equal((await run(x, x.five)).result, 'PUBLISHED')
    assert.deepEqual([await offered(), await mine(), await id()], [1, 1, blueprint])
    assert.deepEqual(await x.h.counts(a.user), owned)
  },

  async 'a correction of the same version with the same totals is found by content and keeps an open release'(x) {
    await openRelease(x.sql)
    const rows = async () => (await x.sql(`SELECT id, blueprint_total, reward_total FROM public.scmdb_blueprint_datasets
      WHERE status = 'ACTIVE'`))[0]
    const before = await rows()
    const corrected = state('5.0.1-live.300', { change: b => { if (b.source_guid === extra[1]) b.product_name = 'Corrected name' } })
    assert.equal((await run(x, corrected)).result, 'PUBLISHED')
    assert.deepEqual(await rows(), before, 'same dataset, same totals')
    assert.equal((await x.sql(`SELECT c.product_name AS n FROM public.scmdb_blueprint_catalog c JOIN public.blueprints b
      ON b.id = c.blueprint_id WHERE b.source_guid = $1 AND c.dataset_id = $2`, [extra[1], before.id]))[0].n, 'Corrected name')
    assert.equal(await windowStatus(x), 'OPEN')
    x.corrected = corrected
  },

  async 'a change of the Fabricator documents alone is a change'(x) {
    const content = JSON.parse(x.corrected.content)
    content.fabricator.items.items[0].name = 'Corrected item'
    const [before] = await x.sql('SELECT content_id FROM public.scmdb_fabricator_sources')
    x.latest = prepared(content)
    assert.equal((await run(x, x.latest)).result, 'PUBLISHED')
    const after = await x.sql('SELECT content_id FROM public.scmdb_fabricator_sources')
    assert.equal(after.length, 1)
    assert.notEqual(after[0].content_id, before.content_id)
    assert.equal(await windowStatus(x), 'OPEN')
  },

  async 'an older build or an older revision of the same build never replaces the newer one'(x) {
    const before = await footprint(x)
    await assert.rejects(run(x, x.first), /SCMDB_PUBLISH_STALE/)
    await assert.rejects(run(x, x.corrected), /SCMDB_PUBLISH_STALE/)
    await assert.rejects(run(x, state('5.0.2-live.300')), /SCMDB_PUBLISH_INCONSISTENT/)
    assert.equal(await footprint(x), before)
  },

  async 'broken, mixed and cut-off sources change nothing'(x) {
    const before = await footprint(x)
    const broken = edit => { const c = JSON.parse(state('5.1.0-live.400').content); edit(c); return prepared(c) }
    const cases = {
      'no blueprints': [c => { c.catalog.p_blueprints = [] }, /INCONSISTENT/],
      'no rewards': [c => { c.catalog.p_rewards = [] }, /INCONSISTENT/],
      'items of another version': [c => { c.fabricator.items.version = '5.0.1-live.300' }, /INCONSISTENT/],
      'Fabricator with other blueprints': [c => { c.fabricator.blueprints.blueprints.pop() }, /INCONSISTENT/],
      'no Fabricator documents': [c => { c.fabricator = null }, /INCONSISTENT/],
      'PTU version': [c => { c.catalog.p_version = '5.1.0-ptu.400' }, /INCONSISTENT/],
      'PTU channel': [c => { c.catalog.p_channel = 'PTU' }, /INCONSISTENT/],
      'wrong totals': [c => { c.catalog.p_blueprint_total += 1; c.catalog.p_blueprint_valid += 1 }, /COUNT_MISMATCH/],
      'colliding GUID': [c => {
        for (const list of [c.catalog.p_blueprints, c.fabricator.blueprints.blueprints]) list[list.length - 1] = structuredClone(list[0])
        c.catalog.p_blueprint_valid = c.catalog.p_blueprints.filter(b => b.review_state === 'VALID').length
        c.catalog.p_blueprint_review_required = c.catalog.p_blueprints.length - c.catalog.p_blueprint_valid
        const guid = c.catalog.p_blueprints[0].source_guid
        const fabricator = c.fabricator.blueprints.blueprints
        const wanted = c.catalog.p_blueprints.map(b => b.source_guid)
        fabricator.forEach((b, i) => { b.guid = wanted[i] ?? guid })
      }, /DUPLICATE_SOURCE_GUID/],
      'reward of an unknown blueprint': [c => { c.catalog.p_rewards[0].blueprint_source_guid = seedGuids.Z }, /UNRESOLVED/],
    }
    for (const [name, [edit, expected]] of Object.entries(cases)) {
      await assert.rejects(run(x, broken(edit)), error => {
        assert.match(error.message, expected, name)
        return true
      })
      assert.equal(await footprint(x), before, name)
    }
    const good = state('5.1.0-live.400')
    await assert.rejects(direct(x, { ...good, manifest: { ...good.manifest, content_sha256: '0'.repeat(64) } }), /CHECKSUM_MISMATCH/)
    // A dataset that is complete in itself but has lost most of its blueprints.
    const cut = JSON.parse(good.content)
    const first = cut.catalog.p_rewards.filter(r => r.source_contract_id === cut.catalog.p_rewards[0].source_contract_id)
    const kept = new Set(first.map(r => r.blueprint_source_guid))
    cut.catalog.p_rewards = first
    cut.catalog.p_blueprints = cut.catalog.p_blueprints.filter(b => kept.has(b.source_guid))
    cut.fabricator.blueprints.blueprints = cut.fabricator.blueprints.blueprints.filter(b => kept.has(b.guid))
    Object.assign(cut.catalog, { p_blueprint_total: kept.size, p_reward_total: first.length })
    await assert.rejects(run(x, prepared(cut)), /SCMDB_PUBLISH_INCOMPLETE/)
    assert.equal(await footprint(x), before)
  },

  async 'a lost answer is cleared by reading the actual state'(x) {
    const source = state('5.1.0-live.400')
    let calls = 0
    const lost = async (name, args) => {
      const answer = await x.rpc(name, args)
      if (name === 'publish_scmdb_live_v1' && ++calls === 1) throw new Unclear('synthetic')
      return answer
    }
    assert.equal((await run(x, source, { rpc: lost })).result, 'PUBLISHED')
    assert.equal(calls, 1, 'not sent again')

    // The request itself was lost: the state is unchanged, so it is sent again.
    const again = state('5.1.1-live.500')
    calls = 0
    const never = async (name, args) => {
      if (name === 'publish_scmdb_live_v1' && ++calls === 1) throw new Unclear('synthetic')
      return x.rpc(name, args)
    }
    assert.equal((await run(x, again, { rpc: never })).result, 'PUBLISHED')
    assert.equal(calls, 2)
    const dead = async (name, args) => {
      if (name === 'publish_scmdb_live_v1') throw new Unclear('synthetic')
      return x.rpc(name, args)
    }
    await assert.rejects(run(x, state('5.1.2-live.600'), { rpc: dead }), /SCMDB_PUBLISH_NO_ANSWER.*5\.1\.1-live\.500/)
  },

  async 'a failed check afterwards restores the last state, and the same content stays out until someone asks for it'(x) {
    const content = async () => JSON.stringify((await x.rpc('get_scmdb_live_publication_v1', { p_with_content: true })).content)
    const before = await content()
    const source = state('5.2.0-live.700', { drop: [extra[2]] })
    const wrong = async (name, args) => {
      const answer = await x.rpc(name, args)
      if (args.p_with_content && answer.version === source.manifest.version) answer.content.catalog.p_blueprints[0].product_name = 'not what was sent'
      return answer
    }
    await assert.rejects(run(x, source, { rpc: wrong }), /SCMDB_PUBLISH_CHECK_FAILED.*Restored: 5\.1\.1-live\.500, read back and equal/)
    assert.equal(await content(), before)
    await assert.rejects(run(x, source), /SCMDB_PUBLISH_RESTORED_BEFORE/)
    assert.equal(await content(), before)
    assert.equal((await run(x, source, { retryRestored: true })).result, 'PUBLISHED')
    const { publication_id: id, operation_id: operation } = await status(x)
    await assert.rejects(restore(x, { publication_id: id - 1, operation_id: operation }), /SCMDB_RESTORE_REFUSED/)
    // A failed check of data that a later run has replaced does not undo the later run.
    const early = state('5.2.0-live.750')
    const later = state('5.2.1-live.800')
    let reads = 0
    const overtaken = async (name, args) => {
      if (args.p_with_content && ++reads === 2) await direct(x, later)
      return x.rpc(name, args)
    }
    await assert.rejects(run(x, early, { rpc: overtaken }), /SCMDB_PUBLISH_OVERTAKEN/)
    assert.equal((await status(x)).version, '5.2.1-live.800')
  },

  async 'the content cannot be read back: own publication is taken back and proven, a newer one is left alone'(x) {
    const full = async () => JSON.stringify((await x.rpc('get_scmdb_live_publication_v1', { p_with_content: true })).content)
    const start = await full()
    /** `when(name, args, n)`: 'before' loses the request, 'after' loses the answer; `n` counts calls of the same kind. */
    const failing = when => {
      const seen = {}
      return async (name, args) => {
        const kind = args.p_with_content ? 'full' : name
        const n = seen[kind] = (seen[kind] ?? 0) + 1
        const how = when(kind, n)
        if (how === 'before') throw new Unclear('synthetic')
        const answer = await x.rpc(name, args)
        if (how === 'after') throw new Unclear('synthetic')
        return answer
      }
    }
    const once = { waits: [] }
    const RESTORE = 'restore_scmdb_live_v1'

    // The first full read is the predecessor, the second the check of the publication.
    await assert.rejects(run(x, state('5.2.2-live.810', { drop: [extra[0]] }), { ...once, rpc: failing((kind, n) => kind === 'full' && n === 2 && 'before') }),
      error => !(error instanceof Unknown) && /CHECK_FAILED: .*could not be read back.*Restored: 5\.2\.1-live\.800, read back and equal/.test(error.message))
    assert.equal(await full(), start)

    // The answer of the way back is lost after it was done, then before it was done.
    for (const [build, how] of [[820, 'after'], [830, 'before']]) {
      const rpc = failing((kind, n) => (kind === 'full' && n === 2 && 'before') || (kind === RESTORE && n === 1 && how))
      const source = state(`5.2.2-live.${build}`, { drop: [extra[0]] })
      await assert.rejects(run(x, source, { waits: [], rpc }), error => how === 'after'
        ? /CHECK_FAILED.*Restored: 5\.2\.1-live\.800, read back and equal/.test(error.message)
        : error instanceof Unknown && /NOT restored/.test(error.message))
      if (how === 'before') {
        // The named publication can still be taken back afterwards.
        await restore(x, await status(x))
      }
      assert.equal(await full(), start)
    }

    // A newer run in between is left as it is.
    const slower = state('5.2.2-live.840', { drop: [extra[0]] })
    const newer = state('5.2.3-live.850', { drop: [extra[1]] })
    let reads = 0
    await assert.rejects(run(x, slower, { ...once, rpc: async (name, args) => {
      if (args.p_with_content && ++reads === 2) { await direct(x, newer); throw new Unclear('synthetic') }
      assert.notEqual(name, RESTORE)
      return x.rpc(name, args)
    } }), /SCMDB_PUBLISH_OVERTAKEN/)
    assert.equal((await status(x)).version, '5.2.3-live.850')

    await direct(x, state('5.2.4-live.860'))
  },

  async 'SCMDB-006-01: the request is lost, another caller publishes the same content, the check fails: it stays'(x) {
    const version = '5.2.5-live.870'
    for (const moment of ['before the state is read', 'before the repeat']) {
      const source = state(version, { change: b => { if (b.source_guid === extra[0]) b.product_name = moment } })
      const other = randomUUID()
      let publishes = 0, reads = 0
      const rpc = async (name, args) => {
        if (name === 'publish_scmdb_live_v1') {
          publishes++
          if (publishes === (moment === 'before the repeat' ? 2 : 1)) await direct(x, source, false, undefined, other)
          if (publishes === 1) throw new Unclear('synthetic')
        }
        if (args.p_with_content && ++reads > 1) throw new Unclear('synthetic')
        assert.notEqual(name, 'restore_scmdb_live_v1', moment)
        return x.rpc(name, args)
      }
      await assert.rejects(run(x, source, { rpc }), error => error instanceof Unknown && /takes nothing back/.test(error.message))
      const now = await status(x)
      assert.deepEqual([now.operation_id, now.content_sha256], [other, source.manifest.content_sha256])
      // Not even its number is enough without the operation that wrote it.
      const before = await footprint(x)
      await assert.rejects(restore(x, { ...now, operation_id: randomUUID() }), /SCMDB_RESTORE_REFUSED/)
      assert.equal(await footprint(x), before)
    }
  },

  async 'a repeated request of the same operation never writes twice, whatever happened in between'(x) {
    const source = state('5.2.6-live.880')
    const operation = randomUUID()
    const send = (s = source, retry = false) => direct(x, s, retry, undefined, operation)
    const first = await send()
    const print = await footprint(x)
    const again = await send()
    assert.deepEqual([again.result, again.publication_id], ['PUBLISHED', first.publication_id])
    await assert.rejects(send(state('5.2.7-live.890')), /SCMDB_PUBLISH_INVALID/)
    assert.equal(await footprint(x), print)
    await restore(x, first)
    const restored = await footprint(x)
    await assert.rejects(send(source, true), /SCMDB_PUBLISH_RESTORED_BEFORE/)
    assert.equal(await footprint(x), restored)
  },

  async 'SCMDB-006-02: a direct import of the same version after the publication is never taken back'(x) {
    await openRelease(x.sql)
    const full = () => x.rpc('get_scmdb_live_publication_v1', { p_with_content: true })
    const names = ['p_source', 'p_channel', 'p_version', 'p_catalog_source_file', 'p_reward_source_file', 'p_blueprint_total', 'p_blueprint_valid',
      'p_blueprint_review_required', 'p_reward_total', 'p_duplicate_source_rows', 'p_blueprints', 'p_rewards']
    // The approved manual way: the import itself, as service_role.
    const importDirectly = c => x.sql(`WITH r AS (SELECT set_config('role', 'service_role', true)) SELECT public.sync_scmdb_blueprint_catalog(
      ${names.map((n, i) => `$${i + 1}${n.endsWith('s') && i > 9 ? '::jsonb' : ''}`).join(', ')}) FROM r`,
    names.map((n, i) => i > 9 ? JSON.stringify(c[n]) : c[n]))
    const named = name => b => { if (b.source_guid === extra[0]) b.product_name = name }
    const version = '5.2.8-live.900'
    const publicationA = state(version, { change: named('A') })
    await run(x, publicationA)
    const a = await status(x)
    await openRelease(x.sql)

    const b = await direct(x, state(version, { change: named('B') }))
    const content = JSON.parse(state(version, { change: named('imported') }).content).catalog
    await importDirectly(content)
    const imported = await footprint(x)
    await assert.rejects(restore(x, b), /SCMDB_RESTORE_CHANGED/)
    assert.equal(await footprint(x), imported)
    const now = await full()
    assert.deepEqual([now.dataset_id, now.publication_id, now.operation_id, now.content_sha256], [b.dataset_id, null, null, null],
      'no longer reported as the content of B')
    assert.equal(now.content.catalog.p_blueprints.find(r => r.source_guid === extra[0]).product_name, 'imported')

    // The content of B once more, but written by the import: still not the write of B.
    await importDirectly(JSON.parse(state(version, { change: named('B') }).content).catalog)
    await assert.rejects(restore(x, b), /SCMDB_RESTORE_CHANGED/)

    // The same inside a run: the import comes between its write and its check.
    let reads = 0
    await assert.rejects(run(x, state(version, { change: named('C') }), { rpc: async (name, args) => {
      if (args.p_with_content && ++reads === 2) { await importDirectly(content); throw new Unclear('synthetic') }
      assert.notEqual(name, 'restore_scmdb_live_v1')
      return x.rpc(name, args)
    }, waits: [] }), /SCMDB_PUBLISH_OVERTAKEN/)
    assert.equal((await full()).content.catalog.p_blueprints.find(r => r.source_guid === extra[0]).product_name, 'imported')

    // A row edited without the import is found by the checksum.
    const d = await direct(x, state(version, { change: named('D') }))
    await x.sql(`UPDATE public.scmdb_blueprint_catalog SET product_name = 'edited' WHERE dataset_id = $1
      AND blueprint_id = (SELECT id FROM public.blueprints WHERE source_guid = $2)`, [d.dataset_id, extra[0]])
    await assert.rejects(restore(x, d), /SCMDB_RESTORE_CHANGED/)

    // Without a foreign write the way back works, and what was active before is a known publication again.
    await direct(x, publicationA).then(() => assert.fail('older revision'), error => assert.match(error.message, /STALE/))
    const e = await direct(x, state(version, { change: named('E') }))
    const f = await direct(x, state(version, { change: named('F') }))
    await restore(x, f)
    const back = await status(x)
    assert.deepEqual([back.publication_id, back.operation_id], [e.publication_id, e.operation_id])
    assert.notEqual(back.publication_id, a.publication_id)
    assert.equal(await windowStatus(x), 'OPEN', 'the same version all the time')
  },

  async 'SCMDB-006-04: content edited without the import belongs to no publication, before and after the next one'(x) {
    const full = () => x.rpc('get_scmdb_live_publication_v1', { p_with_content: true })
    const known = s => [s.publication_id, s.operation_id, s.content_sha256, s.source_revision]
    const none = [null, null, null, null]
    const named = (build, name) => state(`5.2.8-live.${build}`, { change: b => { if (b.source_guid === extra[0]) b.product_name = name } })
    // Everything A ever recorded, without the payload of the way back.
    const record = async id => (await x.sql(`SELECT to_jsonb(p) - 'previous_content' AS r FROM private.scmdb_publications p WHERE id = $1`, [id]))[0].r
    const edits = {
      'item document': d => x.sql(`UPDATE public.scmdb_fabricator_sources SET item_document = item_document || '{"edited": true}' WHERE dataset_id = $1`, [d]),
      'catalog row': d => x.sql(`UPDATE public.scmdb_blueprint_catalog SET product_name = 'edited' WHERE dataset_id = $1
        AND blueprint_id = (SELECT id FROM public.blueprints WHERE source_guid = $2)`, [d, extra[0]]),
      'reward rows': d => x.sql(`UPDATE public.scmdb_blueprint_reward_sources SET contract_debug_name = 'edited' WHERE dataset_id = $1
        AND source_contract_id = (SELECT min(source_contract_id) FROM public.scmdb_blueprint_reward_sources WHERE dataset_id = $1)`, [d]),
    }
    const cases = Object.entries(edits)
    for (const [build, next, [what, edit]] of [...cases.map(c => [901, 901, c]), ...cases.map((c, i) => [902 + 2 * i, 903 + 2 * i, c])]) {
      const label = `${what}, then ${next === build ? 'the same version' : 'a newer build'}`
      const a = await direct(x, named(build, `A ${label}`))
      const proof = await record(a.publication_id)
      assert.equal((await status(x)).publication_id, a.publication_id)
      await edit(a.dataset_id)
      const edited = await full()
      assert.deepEqual(known(edited), none, `${label}: status before B`)

      const b = await direct(x, named(next, `B ${label}`))
      assert.equal((await status(x)).publication_id, b.publication_id, `${label}: status after B`)
      assert.equal((await record(b.publication_id)).previous_publication_id, null)

      await restore(x, b)
      const back = await full()
      assert.deepEqual([back.version, back.content], [edited.version, edited.content], `${label}: the edit is kept`)
      assert.deepEqual(known(back), none, `${label}: status after the way back`)
      assert.deepEqual(await record(a.publication_id), proof, `${label}: the record of A`)
      // A is not taken back over the edit either.
      await assert.rejects(restore(x, a), /SCMDB_RESTORE_(REFUSED|CHANGED)/)
    }

    // Without an edit A is known again after the way back, also twice, and its own record says the same as before.
    const a = await direct(x, named(908, 'A'))
    const { returned_at: never, ...proof } = await record(a.publication_id)
    assert.equal(never, null)
    for (let i = 0; i < 2; i++) {
      await restore(x, await direct(x, named(909, `B ${i}`)))
      assert.equal((await status(x)).publication_id, a.publication_id)
      const { returned_at: returned, ...now } = await record(a.publication_id)
      assert.deepEqual(now, proof)
      assert.ok(returned)
    }
    // An edit that comes only after the way back is noticed as well.
    await edits['item document'](a.dataset_id)
    assert.deepEqual(known(await status(x)), none)
  },

  async 'SCMDB-006-03: an older revision of the same version stays out, whatever the commit times say'(x) {
    const version = '5.2.9-live.910'
    const change = b => { if (b.source_guid === extra[0]) b.product_name = 'Y' }
    const head = async () => (await x.sql('SELECT revision FROM private.scmdb_source_head'))[0].revision
    const a = state(version)
    // C lies between A and B, but its commit time is later than that of both.
    const c = state(version, { change, committedAt: '2026-06-01T00:00:00Z' })
    const b = state(version, { committedAt: '2025-06-01T00:00:00Z' })
    assert.equal((await run(x, a)).result, 'PUBLISHED')
    const before = await footprint(x)
    assert.equal((await run(x, b)).result, 'UNCHANGED')
    assert.equal(await footprint(x), before, 'X is not activated again')
    assert.equal(await head(), b.manifest.source_revision, 'but B is known')
    for (const retryRestored of [false, true]) await assert.rejects(run(x, c, { retryRestored }), /SCMDB_PUBLISH_STALE/)
    assert.equal(await footprint(x), before)

    // SCMDB-006-05: the older revision is refused with the active content too, so no further target follows.
    for (const retryRestored of [false, true]) await assert.rejects(run(x, a, { retryRestored }), error => error instanceof Refused && /SCMDB_PUBLISH_STALE/.test(error.message))
    assert.deepEqual([await footprint(x), await head()], [before, b.manifest.source_revision])
    // The newest one again is the allowed repeat.
    assert.equal((await run(x, b)).result, 'UNCHANGED')

    // A rewritten history: neither before nor after B. The same version is refused, also with a later time.
    const other = 'f'.repeat(38)
    const rewritten = (v, n, options) => {
      const source = state(v, options)
      const own = [`${other}0${n}`, `${other}00`]
      Object.assign(source.manifest, { source_revision: own[0], source_history: own, source_committed_at: '2026-07-01T00:00:00Z' })
      return source
    }
    await assert.rejects(run(x, rewritten(version, 1, { change })), /SCMDB_PUBLISH_DIVERGED/)
    await assert.rejects(run(x, rewritten(version, 2)), /SCMDB_PUBLISH_DIVERGED/, 'the same content too')
    assert.deepEqual([await footprint(x), await head()], [before, b.manifest.source_revision])

    // A true successor of B with an earlier time than B is published.
    const d = state(version, { change, committedAt: '2025-01-01T00:00:00Z' })
    assert.equal((await run(x, d)).result, 'PUBLISHED')
    // A newer build is newer data also after a rewrite. From then on the new line counts, the old one does not.
    assert.equal((await run(x, rewritten('5.2.9-live.920', 3))).result, 'PUBLISHED')
    assert.equal(await head(), `${other}03`)
    await assert.rejects(run(x, state('5.2.9-live.920', { change })), /SCMDB_PUBLISH_DIVERGED/)

    // The way back takes the content back, not the knowledge of what is newest.
    const e = rewritten('5.2.9-live.930', 4)
    e.manifest.source_history.splice(1, 0, `${other}03`)
    await direct(x, e)
    await restore(x, await status(x))
    assert.deepEqual([(await status(x)).version, await head()], ['5.2.9-live.920', `${other}04`])

    const good = state('5.2.10-live.940')
    for (const source_history of [null, [], [good.manifest.source_revision, 'main'], [b.manifest.source_revision, good.manifest.source_revision]]) {
      await assert.rejects(direct(x, { ...good, manifest: { ...good.manifest, source_history } }), /SCMDB_PUBLISH_INVALID/)
    }
    // The operator step after a checked rewrite of the source history.
    await x.sql('DELETE FROM private.scmdb_source_head')
    assert.equal((await run(x, good)).result, 'PUBLISHED')
  },

  async 'without a token nothing runs any more'(x) {
    await x.sql(`SELECT private.scmdb_publisher_set('DEVELOP', NULL)`)
    await assert.rejects(status(x), error => error instanceof Refused && /SCMDB_PUBLISH_NOT_ALLOWED/.test(error.message))
    await x.sql(setToken)
    assert.equal((await status(x)).version, '5.2.10-live.940')
  },
}
