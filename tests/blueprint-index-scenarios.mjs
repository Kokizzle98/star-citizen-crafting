// Migration blueprints/009 and the shared acceptance GUID-01 of desktop and web:
// the version a desktop has on its disk decides nothing, the GUID in the active
// LIVE catalog does. Written once and run twice, like live-hotfix-scenarios.mjs:
// in PGlite and over HTTP with real sign-ins. The desktop is always simulated.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { openRelease, releaseIs } from './blueprint-sync-fixture.mjs'
import { catalog, HOTFIX, hotfixHelpers, importCatalog, LIVE, LIVE_5, MONDE, OTHER, TWIN } from './live-hotfix-scenarios.mjs'

/** The active version of the server in GUID-01; LIVE_5 is the older one on the disk of the desktop. */
export const SERVER = '5.0.0-live.13486822'
const v1 = { p_contract_version: 1 }
const REVIEW = catalog[2].source_guid
const twin = { ...catalog[1], source_guid: TWIN }

/** What a client computes from the answer or from its copy; the same steps as in BLUEPRINT_SYNC_V1.md. */
export function indexHash(index, entries = index.entries) {
  const line = fields => `${fields.join('\t')}\n`
  return createHash('sha256').update(
    line(['vector-blueprint-index-v1', index.channel, index.dataset, index.catalog_revision, index.count])
    + entries.map(e => line([e.source_guid, e.source_tag, e.product_entity_class, e.product_name ?? '', e.review_state])).join(''),
  ).digest('hex')
}

export function indexHelpers(d, h) {
  const x = hotfixHelpers(d, h)
  return {
    ...x,
    index: (session, known) => h.ok(session, 'get_blueprint_index_v1', known === undefined ? v1 : { ...v1, p_known_revision: known }),
    /** Another catalog and a release for it; afterwards the usual one again. */
    async with(version, rows, run) {
      try {
        await importCatalog(d, version, rows)
        await openRelease(d.sql)
        await run()
      } finally {
        await importCatalog(d, SERVER, catalog)
        await openRelease(d.sql)
      }
    },
  }
}

export const scenarios = {
  async 'the index is the complete active catalog, with entries that are never booked'(d, h) {
    const x = indexHelpers(d, h)
    const a = await h.account('A-One')
    await x.with(SERVER, [...catalog, twin], async () => {
      const index = await x.index(a.desktop)
      const state = await h.state(a.desktop)
      assert.deepEqual(Object.keys(index).sort(),
        ['catalog_revision', 'channel', 'count', 'dataset', 'entries', 'schema_version', 'sha256', 'unchanged'])
      assert.deepEqual([index.schema_version, index.channel, index.dataset, index.catalog_revision, index.count, index.unchanged],
        [1, state.catalog.channel, state.catalog.dataset, state.catalog_revision, 4, false])
      assert.deepEqual(index.entries, [...catalog, twin].map(({ source_guid, source_tag, product_entity_class, product_name, review_state }) =>
        ({ source_guid, source_tag, product_entity_class, product_name, review_state }))
        .sort((p, q) => p.source_guid < q.source_guid ? -1 : 1))
      assert.equal(index.sha256, indexHash(index))
      // Two meanings of one name, and one that is held back: both visible.
      assert.equal(index.entries.filter(e => e.product_name === 'Synthetic other').length, 2)
      assert.equal(index.entries.find(e => e.source_guid === REVIEW).review_state, 'REVIEW_REQUIRED')
      // A shortened or changed copy is noticed.
      assert.notEqual(index.sha256, indexHash(index, index.entries.slice(1)))
      assert.notEqual(index.sha256, indexHash(index, index.entries.map((e, i) => i ? e : { ...e, product_name: 'Other' })))
    })
  },

  async 'a known revision is answered without the entries, any other value with them'(d, h) {
    const x = indexHelpers(d, h)
    const a = await h.account('A-One')
    const full = await x.index(a.desktop)
    const { entries, ...head } = full
    assert.deepEqual(await x.index(a.desktop, full.catalog_revision), { ...head, unchanged: true })
    for (const known of [null, '', 'cat1_00000000000000000000000000000000', full.catalog_revision.toUpperCase()]) {
      assert.deepEqual(await x.index(a.desktop, known), full)
    }
    for (const known of [1, true, {}, [full.catalog_revision]]) {
      await h.fails(a.desktop, 'get_blueprint_index_v1', { ...v1, p_known_revision: known }, 'INVALID_INPUT', 'NONE')
    }
    await h.fails(a.desktop, 'get_blueprint_index_v1', { p_contract_version: 2 }, 'CLIENT_UPGRADE_REQUIRED', 'UPGRADE')
    await h.fails(a.desktop, 'get_blueprint_index_v1', { p_contract_version: '1' }, 'INVALID_INPUT', 'NONE')
  },

  async 'only a running desktop session reads the index, and reading changes nothing'(d, h) {
    const x = indexHelpers(d, h)
    const a = await h.account('A-One')
    const before = await h.counts(a.user)
    await x.index(a.desktop)
    assert.deepEqual(await h.counts(a.user), before)
    // It is there before anything may be booked, so the desktop is ready when a release opens.
    await d.sql('SELECT private.blueprint_window_close()')
    try { assert.equal((await x.index(a.desktop)).count, 3) } finally { await openRelease(d.sql) }
    await h.fails(a.session, 'get_blueprint_index_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
    await h.ok(a.desktop, 'end_desktop_session_v1', v1)
    await h.fails(a.desktop, 'get_blueprint_index_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
  },

  async 'GUID-01/1: MONDE-01 with an older version on the disk: owned once, B empty, C sees one holder'(d, h) {
    const x = indexHelpers(d, h)
    for (const [first, second] of [[LIVE, HOTFIX], [HOTFIX, LIVE]]) {
      // The desktop knows LIVE_5. Nothing it sends says so, and nothing asks for it.
      const a = await h.account('TestPilotA', 'TestPilotB')
      const c = await h.account('TestPilotC')
      const crew = await h.crew('Index crew', a, c)
      await h.join(a.session, crew, a.players[0])
      await h.join(c.session, crew, c.players[0])
      const before = await h.counts(a.user)
      const request = await x.find(a.desktop, a.players[0], first)
      assert.ok(!JSON.stringify(request).includes(LIVE_5) && !JSON.stringify(request).includes(SERVER))
      assert.equal((await h.state(a.desktop)).catalog.dataset, SERVER)
      const answer = await x.send(a.desktop, request)
      assert.deepEqual([answer.results[0].effect, answer.new_revision], ['ADDED', before.revision + 1])
      assert.deepEqual(await x.send(a.desktop, request), answer)
      // Now with the index of the server, and after a restart.
      const index = await x.index(a.desktop)
      assert.equal(index.entries.filter(e => e.product_name === 'Monde Legs Delta Camo').length, 1)
      const restarted = await d.desktop(a.session)
      for (const session of [a.desktop, restarted]) {
        for (const source of [second, first]) assert.equal((await x.book(session, a.players[0], source)).result, 'NO_CHANGE')
      }
      const [entry, ...others] = await x.entries(a.session, a.players[0])
      assert.deepEqual([entry.source_guid, entry.state, entry.recording_provenance, entry.technical_source, others.length],
        [MONDE, 'OWNED', 'WATCHER', first, 0])
      const after = await h.counts(a.user)
      assert.deepEqual([after.states, after.events, after.revision], [1, 1, before.revision + 1])
      assert.deepEqual(await x.entries(a.session, a.players[1]), [])
      const { blueprints } = await h.ok(c.session, 'get_crew_blueprint_view_v1', h.view(crew, c.players[0]))
      assert.deepEqual(blueprints.map(b => [b.source_guid, b.self_owned, b.holders.map(p => p.handle)]), [[MONDE, false, ['TestPilotA']]])
      // Someone who is not in the crew sees nothing of it.
      const e = await h.account('Outside')
      await h.fails(e.session, 'get_crew_blueprint_view_v1', h.view(crew, e.players[0]), 'CREW_ACCESS_DENIED')
    }
  },

  async 'GUID-01/2: a new GUID counts from its publication on; a removed, unknown or held back one is not booked'(d, h) {
    const x = indexHelpers(d, h)
    const a = await h.account('A-One')
    assert.equal((await x.book(a.desktop, a.players[0], LIVE, OTHER)).effect, 'ADDED')
    assert.equal((await x.book(a.desktop, a.players[0], LIVE, TWIN)).reason, 'UNKNOWN_BLUEPRINT')
    const old = await x.index(a.desktop)
    // OTHER leaves, TWIN comes under the same name.
    await x.with('5.0.1-live.1', [catalog[0], catalog[2], twin], async () => {
      const index = await x.index(a.desktop, old.catalog_revision)
      assert.deepEqual([index.unchanged, index.dataset], [false, '5.0.1-live.1'])
      assert.deepEqual(index.entries.map(e => e.source_guid).sort(), [MONDE, REVIEW, TWIN].sort())
      for (const guid of [OTHER, REVIEW, '00000000-0000-4000-8000-000000000000']) {
        assert.equal((await x.book(a.desktop, a.players[0], HOTFIX, guid)).reason, 'UNKNOWN_BLUEPRINT')
      }
      // The former holding stays, the new blueprint is another one.
      assert.deepEqual((await x.entries(a.session, a.players[0])).map(e => [e.source_guid, e.state]), [[OTHER, 'OWNED']])
      assert.equal((await x.book(a.desktop, a.players[0], HOTFIX, TWIN)).effect, 'ADDED')
      // By hand everything stays possible.
      const [{ id }] = await d.sql('SELECT id FROM public.blueprints WHERE source_guid = $1', [MONDE])
      const removed = await h.ok(a.session, 'set_blueprint_state_v1', await h.set(a.session, a.players[0], id, 'OWNED'))
      assert.equal(removed.results[0].effect, 'ADDED')
    })
    // The previous version is active again. It was written anew, so it has a new revision and is sent once more.
    const again = await x.index(a.desktop, old.catalog_revision)
    assert.deepEqual([again.unchanged, again.dataset, again.entries], [false, old.dataset, old.entries])
  },

  async 'GUID-01/3: no other channel, no pause, no other player, no removed entry'(d, h) {
    const x = indexHelpers(d, h)
    const a = await h.account('A-One')
    const b = await h.account('B-One')
    for (const source of ['GAME_LOG_PTU', 'GAME_LOG_EPTU', 'GAME_LOG_TECH-PREVIEW']) {
      await x.refuse(a.desktop, await x.find(a.desktop, a.players[0], source), 'INVALID_INPUT', 'NONE')
    }
    await x.refuse(a.desktop, await x.find(a.desktop, b.players[0], LIVE), 'LINK_NOT_ALLOWED', 'RELOAD')
    const paused = await x.find(a.desktop, a.players[0], LIVE)
    const change = async on => h.ok(a.session, 'set_blueprint_sync_v1',
      { ...v1, p_operation_id: (await x.find(a.desktop, a.players[0], LIVE)).p_operation_id, p_enabled: on })
    await change(false)
    await x.refuse(a.desktop, paused, 'SYNC_AREA_DISABLED', 'ENABLE_SYNC')
    await change(true)
    await x.refuse(a.desktop, paused, 'SYNC_GENERATION_CHANGED', 'DISCARD')
    // A release that has not begun yet, and none at all.
    try {
      await d.sql(`SELECT private.blueprint_window_open('${SERVER}', now() + interval '2 days', 'synthetic-test', now() + interval '1 day')`)
      await releaseIs(d.sql, 'PENDING')
      await x.refuse(a.desktop, await x.find(a.desktop, a.players[0], LIVE), 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')
      await d.sql('SELECT private.blueprint_window_close()')
      await x.refuse(a.desktop, await x.find(a.desktop, a.players[0], LIVE), 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')
    } finally {
      await openRelease(d.sql)
    }
    assert.equal((await h.counts(a.user)).states, 0)
    const { blueprint_id: id } = await x.book(a.desktop, a.players[0], LIVE)
    await h.ok(a.session, 'set_blueprint_state_v1', await h.set(a.session, a.players[0], id, 'REMOVED_BY_USER'))
    assert.equal((await x.book(a.desktop, a.players[0], HOTFIX)).reason, 'READD_CONFIRMATION_REQUIRED')
    assert.equal((await x.entries(a.session, a.players[0]))[0].state, 'REMOVED_BY_USER')
  },

  async 'GUID-01/3: a catalog that changes between prepare and commit ends the find, also under the same version'(d, h) {
    const x = indexHelpers(d, h)
    const a = await h.account('A-One')
    const old = await x.index(a.desktop)
    await x.with(SERVER, catalog, async () => {
      const waiting = await x.find(a.desktop, a.players[0], LIVE)
      await importCatalog(d, SERVER, [catalog[0], twin])
      const now = await x.index(a.desktop, old.catalog_revision)
      assert.deepEqual([now.unchanged, now.dataset, now.count], [false, SERVER, 2])
      assert.equal(now.catalog_revision, (await h.state(a.desktop)).catalog_revision)
      await x.refuse(a.desktop, waiting, 'CATALOG_MISMATCH', 'RELOAD')
      const second = await x.find(a.desktop, a.players[0], LIVE)
      await importCatalog(d, '5.0.1-live.1', catalog)
      await x.refuse(a.desktop, second, 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')
      await openRelease(d.sql)
      await x.refuse(a.desktop, second, 'SYNC_GENERATION_CHANGED', 'DISCARD')
      assert.equal((await h.counts(a.user)).states, 0)
      assert.equal((await x.book(a.desktop, a.players[0], LIVE)).effect, 'ADDED')
    })
  },

  async 'GUID-01/4: no index is better than an incomplete one'(d, h) {
    const x = indexHelpers(d, h)
    const a = await h.account('A-One')
    const old = await x.index(a.desktop)
    await x.with(SERVER, catalog, async () => {
      await d.sql(`DELETE FROM public.scmdb_blueprint_catalog c USING public.blueprints b, public.scmdb_blueprint_datasets s
        WHERE b.id = c.blueprint_id AND s.id = c.dataset_id AND s.status = 'ACTIVE' AND b.source_guid = $1`, [OTHER])
      for (const known of [null, old.catalog_revision, (await h.state(a.desktop)).catalog_revision]) {
        await h.fails(a.desktop, 'get_blueprint_index_v1', { ...v1, p_known_revision: known }, 'CATALOG_MISMATCH', 'RELOAD')
      }
    })
    const status = to => d.sql('UPDATE public.scmdb_blueprint_datasets SET status = $1 WHERE version = $2', [to, SERVER])
    await status('SUPERSEDED')
    try { await h.fails(a.desktop, 'get_blueprint_index_v1', v1, 'CATALOG_MISMATCH', 'RELOAD') } finally {
      await status('ACTIVE')
      await openRelease(d.sql)
    }
  },
}
