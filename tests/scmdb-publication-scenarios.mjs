// Behaviour of the automatic LIVE publication (migration blueprints/006 and
// scripts/scmdb-publish). Runs against PGlite in `npm test` and against real
// PostgreSQL and PostgREST in tests/integration/scmdb-publish.
//
// `x.rpc(name, args, token)` calls like the workflow, `x.sql` is the superuser.

import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { serializeSyncPayload } from '../scripts/scmdb-publish/payload-hash.mjs'
import { prepareContent } from '../scripts/scmdb-publish/prepare.mjs'
import { publish, Refused, Unclear, Unknown } from '../scripts/scmdb-publish/publish.mjs'
import { guids as seedGuids, openRelease } from './blueprint-sync-fixture.mjs'

export const token = randomBytes(32).toString('base64url')
export const setToken = `SELECT private.scmdb_publisher_set('DEVELOP', '${createHash('sha256').update(token).digest('hex')}')`

const mirror = JSON.parse((await prepareContent({
  sourceDir: fileURLToPath(new URL('../data/scmdb', import.meta.url)), revision: 'a'.repeat(40), committedAt: '2026-01-01T00:00:00Z',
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
export function state(version, { drop = [], change = () => {}, revision = ++committed } = {}) {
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
  return prepared(content, revision)
}

/** Any content in the form of prepare.mjs. A higher `revision` is a later commit. */
export function prepared(content, revision = ++committed) {
  const { bytes, sha256 } = serializeSyncPayload(content)
  return { content: bytes, manifest: {
    version: content.catalog.p_version, content_sha256: sha256, source_revision: revisionOf(revision),
    source_committed_at: new Date(Date.UTC(2026, 0, 1) + revision * 1000).toISOString(),
  } }
}

export const run = (x, source, options = {}) =>
  publish({ rpc: x.rpc, target: 'DEVELOP', waits: [1, 1, 1], ...source, ...options })
export const direct = (x, { content, manifest }, retry = false, key) => x.rpc('publish_scmdb_live_v1', {
  p_content: content.toString('utf8'), p_content_sha256: manifest.content_sha256, p_source_revision: manifest.source_revision,
  p_source_committed_at: manifest.source_committed_at, p_retry_restored: retry }, key)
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
      await assert.rejects(x.rpc('restore_scmdb_live_v1', { p_publication_id: 1, p_reason: 'x' }, wrong), /SCMDB_PUBLISH_NOT_ALLOWED/)
    }
    await assert.rejects(run(x, source, { target: 'PRODUCTION' }), /SCMDB_PUBLISH_WRONG_TARGET/)
    assert.equal(await footprint(x), before)
    const [rights] = await x.sql(`SELECT
      has_function_privilege('authenticated', 'public.publish_scmdb_live_v1(text, text, text, timestamptz, boolean)', 'EXECUTE') AS a,
      has_function_privilege('service_role', 'public.publish_scmdb_live_v1(text, text, text, timestamptz, boolean)', 'EXECUTE') AS s,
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
    const { publication_id: id } = await status(x)
    await assert.rejects(x.rpc('restore_scmdb_live_v1', { p_publication_id: id - 1, p_reason: 'x' }), /SCMDB_RESTORE_REFUSED/)
    // A failed check of data that a later run has replaced does not undo the later run.
    const later = state('5.2.1-live.800')
    let reads = 0
    const overtaken = async (name, args) => {
      if (args.p_with_content && ++reads === 2) await direct(x, later)
      return x.rpc(name, args)
    }
    await assert.rejects(run(x, state('5.2.0-live.750'), { rpc: overtaken }), /SCMDB_PUBLISH_OVERTAKEN/)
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
        await x.rpc(RESTORE, { p_publication_id: (await status(x)).publication_id, p_reason: 'test' })
      }
      assert.equal(await full(), start)
    }

    // A newer run in between is left as it is.
    const newer = state('5.2.3-live.850', { drop: [extra[1]] })
    let reads = 0
    await assert.rejects(run(x, state('5.2.2-live.840', { drop: [extra[0]] }), { ...once, rpc: async (name, args) => {
      if (args.p_with_content && ++reads === 2) { await direct(x, newer); throw new Unclear('synthetic') }
      assert.notEqual(name, RESTORE)
      return x.rpc(name, args)
    } }), /SCMDB_PUBLISH_OVERTAKEN/)
    assert.equal((await status(x)).version, '5.2.3-live.850')

    await direct(x, state('5.2.4-live.860'))
  },

  async 'without a token nothing runs any more'(x) {
    await x.sql(`SELECT private.scmdb_publisher_set('DEVELOP', NULL)`)
    await assert.rejects(status(x), error => error instanceof Refused && /SCMDB_PUBLISH_NOT_ALLOWED/.test(error.message))
    await x.sql(setToken)
    assert.equal((await status(x)).version, '5.2.4-live.860')
  },
}
