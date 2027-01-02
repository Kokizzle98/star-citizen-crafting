// Migration blueprints/007: finds from LIVE and HOTFIX in one regular state.
// Names H1 to H6 are those of the shared acceptance list of desktop and web.
// Written once and run twice: in PGlite (live-hotfix.test.mjs) and over HTTP
// with real sign-ins (integration/live-hotfix/run.mjs). The desktop is always
// simulated: these are the requests it is expected to send.

import assert from 'node:assert/strict'
import { acquisition, openRelease, releaseIs, syntheticRecipe, uuid7 } from './blueprint-sync-fixture.mjs'

/** MONDE-01, the shared reference find; the other blueprints are synthetic. */
export const MONDE = 'f43c9684-1a3a-4783-9469-4a61fe0ccc98'
export const LIVE_5 = '5.0.0-live.13468618'
export const OTHER = 'abcdef01-0000-4000-8000-0000000000a1'
export const TWIN = 'abcdef01-0000-4000-8000-0000000000a2'
const REVIEW = 'abcdef01-0000-4000-8000-0000000000a3'
export const LIVE = 'GAME_LOG_LIVE'
export const HOTFIX = 'GAME_LOG_HOTFIX'
const SOURCES = [LIVE, HOTFIX]
const v1 = { p_contract_version: 1 }

const row = (guid, name, review = false) => ({
  source_guid: guid, source_tag: 'synthetic', product_entity_class: 'synthetic', product_name: name, gear: 'Armor', type: null,
  subtype: null, manufacturer: null, recipe: syntheticRecipe, scmdb_is_default: false, cig_data_error: review, scmdb_suggested_name: null,
  review_state: review ? 'REVIEW_REQUIRED' : 'VALID', issues: review ? ['CIG_DATA_ERROR'] : [],
})
export const catalog = [row(MONDE, 'Monde Legs Delta Camo'), row(OTHER, 'Synthetic other'), row(REVIEW, 'Synthetic review', true)]

/** One run of the real catalog import; no rewards, because nothing here reads them. */
export const importCatalog = (d, version, rows) => {
  const review = rows.filter(r => r.review_state !== 'VALID').length
  return d.sql(`SELECT public.sync_scmdb_blueprint_catalog('SCMDB', 'LIVE', $1, 'synthetic', 'synthetic', $2, $3, $4, 0, 0, $5::jsonb, '[]'::jsonb)`,
    [version, rows.length, rows.length - review, review, JSON.stringify(rows)])
}

export function hotfixHelpers(d, h) {
  const x = {
    find: async (session, player, source, guid = MONDE, op = uuid7()) =>
      acquisition(await h.pin(session), player, guid, op, source),
    send: (session, request) => h.ok(session, 'commit_blueprint_import_v1', request),
    book: async (session, player, source, guid) => (await x.send(session, await x.find(session, player, source, guid))).results[0],
    refuse: (session, request, code, hint) => h.fails(session, 'commit_blueprint_import_v1', request, code, hint),
    entries: async (session, player) => (await h.state(session)).entries.filter(e => e.game_account_id === player),
    /** Runs with another catalog or release and leaves the usual one behind. */
    async around(run) {
      try { await run() } finally {
        await importCatalog(d, LIVE_5, catalog)
        await openRelease(d.sql)
      }
    },
  }
  return x
}

export const scenarios = {
  async 'H1: the server names its sources next to an unchanged LIVE window'(d, h) {
    const a = await h.account('A-One')
    const state = await h.state(a.desktop)
    const prepared = await h.ok(a.desktop, 'prepare_blueprint_sync_v1', v1)
    for (const answer of [state, prepared]) {
      assert.deepEqual(answer.supported_watcher_sources, SOURCES)
      assert.match(answer.catalog_revision, /^cat1_[0-9a-f]{32}$/)
      assert.equal(answer.contract_version, 1)
      assert.deepEqual([answer.catalog.channel, answer.catalog.dataset], ['LIVE', LIVE_5])
      assert.deepEqual([answer.acquisition_window.channel, answer.acquisition_window.dataset, answer.acquisition_window.status],
        ['LIVE', LIVE_5, 'OPEN'])
    }
    assert.equal(prepared.catalog_revision, state.catalog_revision)
    // The support is a property of the server, not of the release.
    await d.sql('SELECT private.blueprint_window_close()')
    try {
      const closed = await h.state(a.desktop)
      assert.deepEqual([closed.supported_watcher_sources, closed.acquisition_window.status], [SOURCES, 'REVOKED'])
    } finally {
      await openRelease(d.sql)
    }
    // A desktop that knows none of this keeps working.
    assert.equal((await hotfixHelpers(d, h).book(a.desktop, a.players[0], LIVE)).effect, 'ADDED')
  },

  async 'H2: a HOTFIX find of A is owned once, B stays empty, C sees one holder'(d, h) {
    const x = hotfixHelpers(d, h)
    const a = await h.account('TestPilotA', 'TestPilotB')
    const c = await h.account('TestPilotC')
    const [playerA, playerB] = a.players
    const crew = await h.crew('Hotfix crew', a, c)
    for (const player of a.players) await h.join(a.session, crew, player)
    await h.join(c.session, crew, c.players[0])
    const before = await h.counts(a.user)

    const answer = await x.send(a.desktop, await x.find(a.desktop, playerA, HOTFIX))
    assert.deepEqual([answer.results[0].result, answer.results[0].effect, answer.new_revision], ['ACCEPTED', 'ADDED', before.revision + 1])
    const after = await h.counts(a.user)
    assert.deepEqual([after.states, after.events, after.revision], [1, 1, before.revision + 1])
    const [entry] = await x.entries(a.session, playerA)
    assert.deepEqual([entry.source_guid, entry.state, entry.recording_provenance, entry.technical_source, entry.acquisition_provenance],
      [MONDE, 'OWNED', 'WATCHER', HOTFIX, 'UNKNOWN'])
    assert.deepEqual(await x.entries(a.session, playerB), [])
    const { blueprints } = await h.ok(c.session, 'get_crew_blueprint_view_v1', h.view(crew, c.players[0]))
    assert.deepEqual(blueprints.map(b => [b.source_guid, b.self_owned, b.holders.map(p => p.handle)]), [[MONDE, false, ['TestPilotA']]])
  },

  async 'H3: the other channel, a repetition and a restart add nothing and keep the first origin'(d, h) {
    const x = hotfixHelpers(d, h)
    for (const [first, second] of [SOURCES, [...SOURCES].reverse()]) {
      const a = await h.account('A-One', 'A-Two')
      const request = await x.find(a.desktop, a.players[0], first)
      const answer = await x.send(a.desktop, request)
      const stored = await x.entries(a.session, a.players[0])
      const { events, revision } = await h.counts(a.user)
      assert.deepEqual(await x.send(a.desktop, request), answer, 'the same request, the same answer')
      await x.refuse(a.desktop, { ...request, p_entries: [{ ...request.p_entries[0], technical_source: second }] }, 'IDEMPOTENCY_CONFLICT', 'RELOAD')
      const restarted = await d.desktop(a.session)
      for (const [session, source] of [[a.desktop, second], [a.desktop, first], [restarted, second], [restarted, first]]) {
        const again = await x.send(session, await x.find(session, a.players[0], source))
        assert.deepEqual([again.results[0].result, again.new_revision], ['NO_CHANGE', revision])
      }
      assert.deepEqual(await x.entries(a.session, a.players[0]), stored)
      assert.equal(stored[0].technical_source, first)
      const counts = await h.counts(a.user)
      assert.deepEqual([counts.states, counts.events, counts.revision], [1, events, revision])
      // The other own player is another holding, with its own origin.
      assert.equal((await x.book(a.desktop, a.players[1], second)).effect, 'ADDED')
      assert.equal((await x.entries(a.session, a.players[1]))[0].technical_source, second)
    }
  },

  async 'H4: a request keeps its account, player and catalog'(d, h) {
    const x = hotfixHelpers(d, h)
    const a = await h.account('A-One', 'A-Two')
    const b = await h.account('B-One')
    for (const source of SOURCES) {
      const request = await x.find(a.desktop, a.players[0], source, OTHER)
      await x.refuse(b.desktop, request, 'PIN_INVALID', 'RELOAD')
      await x.refuse(b.desktop, { ...request, p_target_game_account_id: b.players[0] }, 'PIN_INVALID', 'RELOAD')
      await x.refuse(a.desktop, { ...request, p_target_game_account_id: b.players[0] }, 'LINK_NOT_ALLOWED', 'RELOAD')
    }
    const booked = await x.find(a.desktop, a.players[0], HOTFIX)
    const answer = await x.send(a.desktop, booked)
    // Afterwards the same request for another player is a conflict, not a second booking.
    await x.refuse(a.desktop, { ...booked, p_target_game_account_id: a.players[1] }, 'IDEMPOTENCY_CONFLICT', 'RELOAD')
    const waiting = await x.find(a.desktop, a.players[0], HOTFIX, OTHER)
    await h.revoke(a.session, a.players[0])
    await x.refuse(a.desktop, waiting, 'REVISION_CONFLICT', 'RELOAD')
    await x.refuse(a.desktop, await x.find(a.desktop, a.players[0], HOTFIX, OTHER), 'LINK_REVOKED', 'RELOAD')
    assert.deepEqual(await x.send(a.desktop, booked), answer)
    assert.deepEqual(await x.entries(a.session, a.players[1]), [])
    assert.equal((await h.counts(b.user)).states, 0)
  },

  async 'H4: a corrected catalog of the same version ends old pins, an unchanged one does not'(d, h) {
    const x = hotfixHelpers(d, h)
    // Only with 006 a correction keeps the release. Before, it ends it and nothing is taken over until it is opened again.
    const [{ keeps }] = await d.sql(`SELECT to_regclass('public.scmdb_fabricator_sources') IS NOT NULL AS keeps`)
    await x.around(async () => {
      for (const source of SOURCES) {
        await importCatalog(d, LIVE_5, catalog)
        await openRelease(d.sql)
        const a = await h.account('A-One')
        const start = await h.state(a.session)
        const kept = await x.find(a.desktop, a.players[0], source)
        await importCatalog(d, LIVE_5, catalog)
        assert.equal((await h.state(a.session)).catalog_revision, start.catalog_revision, 'nothing was written')
        assert.equal((await x.send(a.desktop, kept)).results[0].effect, 'ADDED')

        // The GUID of the find is no longer the one the name stood for.
        const waiting = await x.find(a.desktop, a.players[0], source, OTHER)
        await importCatalog(d, LIVE_5, [catalog[0], catalog[2], row(TWIN, 'Synthetic other')])
        const now = await h.state(a.session)
        assert.notEqual(now.catalog_revision, start.catalog_revision)
        if (keeps) {
          assert.deepEqual([now.sync_generation, now.acquisition_window], [start.sync_generation, start.acquisition_window])
          await x.refuse(a.desktop, waiting, 'CATALOG_MISMATCH', 'RELOAD')
        } else {
          await x.refuse(a.desktop, waiting, 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')
          await openRelease(d.sql)
          await x.refuse(a.desktop, waiting, 'SYNC_GENERATION_CHANGED', 'DISCARD')
        }
        assert.equal((await x.book(a.desktop, a.players[0], source, OTHER)).reason, 'UNKNOWN_BLUEPRINT')
        assert.equal((await x.book(a.desktop, a.players[0], source, TWIN)).effect, 'ADDED')
      }
    })
  },

  async 'H4: catalog rows written directly end old pins as well, under the same dataset'(d, h) {
    const x = hotfixHelpers(d, h)
    const table = 'scmdb_blueprint_catalog'
    const dataset = async () => (await d.sql(`SELECT to_jsonb(d) AS row FROM public.scmdb_blueprint_datasets d WHERE d.status = 'ACTIVE'`))[0].row
    const blueprint = async guid => (await d.sql('SELECT id FROM public.blueprints WHERE source_guid = $1', [guid]))[0].id
    await x.around(async () => {
      // Another dataset, and a blueprint that is not in the active one.
      await importCatalog(d, '4.9.0-live.13000000', [row(OTHER, 'Synthetic other'), row(TWIN, 'Synthetic twin')])
      const elsewhere = { dataset_id: (await dataset()).id, blueprint_id: await blueprint(OTHER) }
      await importCatalog(d, LIVE_5, catalog)
      const active = { dataset_id: (await dataset()).id, blueprint_id: await blueprint(OTHER) }
      const [{ stored }] = await d.sql(`SELECT to_jsonb(c) AS stored FROM public.scmdb_blueprint_catalog c
        WHERE c.dataset_id = $1 AND c.blueprint_id = $2`, [active.dataset_id, active.blueprint_id])
      const guid = value => d.sql('UPDATE public.blueprints SET source_guid = $1 WHERE id = $2', [value, active.blueprint_id])

      const changes = {
        'marked for review': [() => d.serverWrite(table, active, { review_state: 'REVIEW_REQUIRED', issues: ['CIG_DATA_ERROR'], cig_data_error: true }), false],
        'another name': [() => d.serverWrite(table, active, { product_name: 'Synthetic corrected' }), true],
        'another blueprint': [async () => d.serverWrite(table, active, { blueprint_id: await blueprint(TWIN) }), false],
        'row removed': [() => d.serverWrite(table, active, null), false],
        'removed and put back': [async () => { await d.serverWrite(table, active, null); await d.serverWrite(table, null, stored) }, true],
        'another GUID': [() => guid('abcdef01-0000-4000-8000-0000000000a9'), false],
      }
      for (const [name, [change, remains]] of Object.entries(changes)) {
        await openRelease(d.sql)
        const a = await h.account('A-One')
        const [before, start] = [await dataset(), await h.state(a.session)]
        const waiting = await x.find(a.desktop, a.players[0], HOTFIX, OTHER)
        const counts = await h.counts(a.user)
        await change()
        const now = await h.state(a.session)
        assert.deepEqual(await dataset(), before, `${name}: the dataset row is untouched`)
        assert.deepEqual([now.sync_generation, now.acquisition_window], [start.sync_generation, start.acquisition_window], name)
        assert.notEqual(now.catalog_revision, start.catalog_revision, name)
        await x.refuse(a.desktop, waiting, 'CATALOG_MISMATCH', 'RELOAD')
        assert.deepEqual(await h.counts(a.user), counts, `${name}: nothing is booked`)
        const fresh = await x.book(a.desktop, a.players[0], HOTFIX, OTHER)
        assert.equal(remains ? fresh.effect : fresh.reason, remains ? 'ADDED' : 'UNKNOWN_BLUEPRINT', name)
        await guid(OTHER)
        await importCatalog(d, LIVE_5, catalog)
      }

      await openRelease(d.sql)
      const a = await h.account('A-One')
      const kept = await x.find(a.desktop, a.players[0], LIVE, OTHER)
      const { catalog_revision } = await h.state(a.session)
      await d.serverWrite(table, active, { product_name: stored.product_name })
      await d.serverWrite(table, { ...active, product_name: 'Nobody' }, null)
      await d.serverWrite(table, elsewhere, { product_name: 'Synthetic elsewhere' })
      await importCatalog(d, LIVE_5, catalog)
      assert.equal((await h.state(a.session)).catalog_revision, catalog_revision, 'no change of the active content')
      assert.equal((await x.send(a.desktop, kept)).results[0].effect, 'ADDED')
    })
  },

  async 'H4: another LIVE version ends the one release for both sources'(d, h) {
    const x = hotfixHelpers(d, h)
    const a = await h.account('A-One')
    await x.around(async () => {
      const waiting = await Promise.all(SOURCES.map(source => x.find(a.desktop, a.players[0], source)))
      await importCatalog(d, '5.0.1-live.13500000', catalog)
      for (const request of waiting) await x.refuse(a.desktop, request, 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')
      assert.equal((await h.state(a.session)).acquisition_window, null)
      await openRelease(d.sql)
      for (const request of waiting) await x.refuse(a.desktop, request, 'SYNC_GENERATION_CHANGED', 'DISCARD')
      assert.equal((await h.counts(a.user)).states, 0)
      assert.equal((await x.book(a.desktop, a.players[0], HOTFIX)).effect, 'ADDED')
    })
  },

  async 'H5: closed, not yet begun, withdrawn and switched off hold both sources alike'(d, h) {
    const x = hotfixHelpers(d, h)
    const a = await h.account('A-One')
    const player = a.players[0]
    const toggle = enabled => h.ok(a.session, 'set_blueprint_sync_v1', { ...v1, p_operation_id: uuid7(), p_enabled: enabled })
    const both = make => Promise.all(SOURCES.map(make))
    const pinned = () => both(source => x.find(a.desktop, player, source))
    const refused = async (requests, code, hint) => { for (const r of requests) await x.refuse(a.desktop, r, code, hint) }
    await x.around(async () => {
      const withdrawn = await pinned()
      await d.sql('SELECT private.blueprint_window_close()')
      await refused(withdrawn, 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')
      const closed = await pinned()
      await refused(closed, 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')

      await d.sql(`SELECT private.blueprint_window_open($1, now() + interval '1 day', 'synthetic-test', now() + interval '1 hour')`, [LIVE_5])
      const pending = await h.state(a.desktop)
      const early = await pinned()
      await refused(early, 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')
      await d.sql(`UPDATE private.blueprint_release_windows SET opened_at = created_at WHERE id = (private.blueprint_current_window()).id`)
      await releaseIs(d.sql, 'OPEN')
      const open = await h.state(a.desktop)
      assert.deepEqual([pending.acquisition_window.status, open.acquisition_window.status, open.sync_generation],
        ['PENDING', 'OPEN', pending.sync_generation], 'only the status shows the beginning')
      await refused([...withdrawn, ...closed, ...early], 'SYNC_GENERATION_CHANGED', 'DISCARD')

      const paused = await pinned()
      await toggle(false)
      await refused(paused, 'SYNC_AREA_DISABLED', 'ENABLE_SYNC')
      await toggle(true)
      await refused(paused, 'SYNC_GENERATION_CHANGED', 'DISCARD')
      const none = await h.counts(a.user)
      assert.deepEqual([none.states, none.events, none.used_pins], [0, 0, 0])
      assert.equal((await x.book(a.desktop, player, HOTFIX)).effect, 'ADDED', 'a new find after it')
    })
  },

  async 'H5: a removed entry and a wiped one do not come back through the other channel'(d, h) {
    const x = hotfixHelpers(d, h)
    const a = await h.account('A-One')
    const player = a.players[0]
    const { id } = (await d.sql('SELECT id FROM public.blueprints WHERE source_guid = $1', [MONDE]))[0]
    const booked = await x.find(a.desktop, player, LIVE)
    const answer = await x.send(a.desktop, booked)
    await h.ok(a.session, 'set_blueprint_state_v1', await h.set(a.session, player, id, 'REMOVED_BY_USER'))
    for (const source of SOURCES) assert.equal((await x.book(a.desktop, player, source)).reason, 'READD_CONFIRMATION_REQUIRED')
    assert.equal((await x.entries(a.session, player))[0].state, 'REMOVED_BY_USER')
    await h.ok(a.session, 'set_blueprint_state_v1', await h.set(a.session, player, id, 'OWNED', { p_readd: true }))
    assert.equal((await x.entries(a.session, player))[0].technical_source, 'WEB_UI', 'by hand stays by hand')

    // There is no wipe function yet. Its effect is entered here as the operator: release closed, state gone.
    const waiting = await x.find(a.desktop, player, HOTFIX)
    await d.sql('SELECT private.blueprint_window_close()')
    await d.sql('DELETE FROM public.player_blueprint_states WHERE user_id = $1', [a.user.id])
    await openRelease(d.sql)
    assert.deepEqual(await x.send(a.desktop, booked), answer)
    await x.refuse(a.desktop, waiting, 'SYNC_GENERATION_CHANGED', 'DISCARD')
    assert.equal((await h.counts(a.user)).states, 0, 'an old answer creates nothing')
    assert.equal((await x.book(a.desktop, player, HOTFIX)).effect, 'ADDED')
  },

  async 'H6: PTU and every unknown source are refused and store nothing'(d, h) {
    const x = hotfixHelpers(d, h)
    const a = await h.account('A-One')
    const request = await x.find(a.desktop, a.players[0], HOTFIX)
    const before = await h.counts(a.user)
    for (const source of ['GAME_LOG_PTU', 'GAME_LOG_EPTU', 'GAME_LOG_TECH_PREVIEW', 'GAME_LOG', 'HOTFIX', 'game_log_hotfix', 'GAME_LOG_HOTFIX ',
      'WEB_UI', '', null, 1, [HOTFIX], { source: HOTFIX }]) {
      await x.refuse(a.desktop, { ...request, p_operation_id: uuid7(), p_entries: [{ ...request.p_entries[0], technical_source: source }] }, 'INVALID_INPUT', 'NONE')
    }
    const { technical_source: _, ...without } = request.p_entries[0]
    await x.refuse(a.desktop, { ...request, p_entries: [without] }, 'INVALID_INPUT', 'NONE')
    for (const extra of [{ channel: 'HOTFIX' }, { build: '13486822' }, { raw_line: 'x' }, { recording_provenance: 'MANUAL' }]) {
      await x.refuse(a.desktop, { ...request, p_entries: [{ ...request.p_entries[0], ...extra }] }, 'INVALID_INPUT', 'NONE')
    }
    assert.deepEqual(await h.counts(a.user), before)
    await assert.rejects(d.sql(`INSERT INTO public.player_blueprint_states
      (user_id, game_account_id, blueprint_id, state, recording_provenance, technical_source, state_changed_at)
      SELECT $1, $2, id, 'OWNED', 'WATCHER', 'GAME_LOG_PTU', now() FROM public.blueprints LIMIT 1`, [a.user.id, a.players[0]]))
    assert.equal((await x.send(a.desktop, request)).results[0].effect, 'ADDED')
  },

  async 'H6: an unknown GUID and one marked for review are not booked'(d, h) {
    const x = hotfixHelpers(d, h)
    const a = await h.account('A-One')
    for (const source of SOURCES) for (const guid of ['ffffffff-0000-4000-8000-000000000001', REVIEW, 'Monde Legs Delta Camo']) {
      const result = await x.book(a.desktop, a.players[0], source, guid)
      assert.deepEqual([result.result, result.reason], ['REJECTED', 'UNKNOWN_BLUEPRINT'], guid)
    }
    assert.equal((await h.counts(a.user)).states, 0)
    const { id } = (await d.sql('SELECT id FROM public.blueprints WHERE source_guid = $1', [REVIEW]))[0]
    assert.equal((await h.ok(a.session, 'set_blueprint_state_v1', await h.set(a.session, a.players[0], id, 'OWNED'))).results[0].effect, 'ADDED',
      'by hand as before')
  },

  async 'H6: a GUID that leaves the catalog keeps its history and returns without a new event'(d, h) {
    const x = hotfixHelpers(d, h)
    const a = await h.account('A-One')
    const c = await h.account('C-One')
    const crew = await h.crew('Catalog crew', a, c)
    await h.join(a.session, crew, a.players[0])
    await h.join(c.session, crew, c.players[0])
    const seen = async () => (await h.ok(c.session, 'get_crew_blueprint_view_v1', h.view(crew, c.players[0]))).blueprints.map(b => b.source_guid)
    await x.book(a.desktop, a.players[0], HOTFIX)
    const entry = await x.entries(a.session, a.players[0])
    const counts = await h.counts(a.user)
    assert.deepEqual(await seen(), [MONDE])
    await x.around(async () => {
      await importCatalog(d, '5.0.1-live.13500000', [...catalog.slice(1), row(TWIN, 'Monde Legs Delta Camo')])
      await openRelease(d.sql)
      assert.deepEqual(await x.entries(a.session, a.players[0]), entry, 'still owned, with its origin')
      assert.deepEqual(await seen(), [], 'neither the old GUID nor the new one of the same name')
      for (const source of SOURCES) assert.equal((await x.book(a.desktop, a.players[0], source)).reason, 'UNKNOWN_BLUEPRINT')

      await importCatalog(d, '5.0.2-live.13600000', catalog)
      assert.deepEqual(await seen(), [MONDE])
      const now = await h.counts(a.user)
      assert.deepEqual([now.states, now.events, now.revision], [counts.states, counts.events, counts.revision])
    })
  },

  async 'HOTFIX is open to the registered desktop session only'(d, h) {
    const x = hotfixHelpers(d, h)
    const a = await h.account('A-One')
    const foreign = await d.desktop(a.session, { foreign: true })
    const ended = await d.desktop(a.session)
    await h.ok(ended, 'end_desktop_session_v1', v1)
    const request = await x.find(a.desktop, a.players[0], HOTFIX)
    const before = await h.counts(a.user)
    for (const session of [a.session, foreign, ended]) {
      await h.fails(session, 'prepare_blueprint_sync_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
      await x.refuse(session, request, 'AUTH_REQUIRED', 'RELOGIN')
    }
    assert.deepEqual(await h.counts(a.user), before)
    assert.equal((await x.send(a.desktop, request)).results[0].effect, 'ADDED')
  },
}
