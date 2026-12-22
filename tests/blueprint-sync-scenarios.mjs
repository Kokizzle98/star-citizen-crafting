// Behaviour of the player-bound blueprint sync, written once and run twice:
//   - tests/blueprint-sync.test.mjs: database functions in PGlite (npm test);
//   - tests/integration/blueprint-sync/run.mjs: real sign-ins over HTTP.
// All accounts, players and blueprints are synthetic.

import assert from 'node:assert/strict'
import { acquisition, guids, liveVersion, openRelease, releaseIs, uuid7 } from './blueprint-sync-fixture.mjs'

let counter = 0
const v1 = { p_contract_version: 1 }
const one = async promise => (await promise)[0]

/** Moves one end of the current release to now instead of waiting for it. Nothing else changes. */
const releaseTimes = d => {
  const move = async (change, status) => {
    await d.sql(`UPDATE private.blueprint_release_windows SET ${change} WHERE id = (private.blueprint_current_window()).id`)
    await releaseIs(d.sql, status)
  }
  return {
    begin: () => move('opened_at = created_at', 'OPEN'),
    end: () => move(`valid_until = opened_at + interval '1 microsecond'`, 'EXPIRED'),
  }
}

/** Shared helpers on top of a driver (see createSyncDriver). */
export function helpers(d) {
  const h = {
    async ok(session, name, params) {
      const { data, error } = await d.rpc(session, name, params)
      assert.equal(error, undefined, `${name}: ${JSON.stringify(error)}`)
      return data
    },
    async fails(session, name, params, code, hint) {
      const { data, error } = await d.rpc(session, name, params)
      assert.equal(data, undefined, `${name} should fail with ${code}, got ${JSON.stringify(data)}`)
      assert.equal(error.code, code)
      if (hint) assert.equal(error.hint, hint)
      return error
    },
    /** Someone who has never signed in from the desktop. */
    async person(...handles) {
      const n = ++counter
      const user = await d.createUser(`pilot_${process.pid % 1000}_${n}`)
      const session = await d.login(user)
      const players = []
      for (const handle of handles) players.push(await h.addPlayer(session, handle))
      return { user, session, players }
    },
    /** The web session makes the changes by hand, the desktop session the automatic takeover. */
    async account(...handles) {
      const person = await h.person(...handles)
      return { ...person, desktop: await d.desktop(person.session) }
    },
    addPlayer: async (session, handle) =>
      (await h.ok(session, 'create_player_v1', { ...v1, p_operation_id: uuid7(), p_handle: handle })).game_account_id,
    revoke: async (session, player) => h.ok(session, 'revoke_player_v1', {
      ...v1, p_operation_id: uuid7(), p_game_account_id: player, p_expected_revision: await h.revision(session) }),
    state: session => h.ok(session, 'get_blueprint_state_v1', v1),
    revision: async session => (await h.state(session)).account_revision,
    generation: async session => (await h.state(session)).sync_generation,
    pin: async session => (await h.ok(session, 'prepare_blueprint_sync_v1', v1)).read_pin,
    commit: async (session, target, guid = guids.X, op = uuid7()) =>
      h.ok(session, 'commit_blueprint_import_v1', acquisition(await h.pin(session), target, guid, op)),
    set: async (session, target, blueprint, state, extra = {}) => ({
      ...v1, p_operation_id: uuid7(), p_expected_revision: await h.revision(session),
      p_target_game_account_id: target, p_blueprint_id: blueprint, p_state: state, p_readd: false, ...extra }),
    async crew(name, ...accounts) {
      const { id } = await one(d.sql(
        'INSERT INTO public.groups (name, created_by_user_id) VALUES ($1, $2) RETURNING id', [name, accounts[0].user.id]))
      for (const a of accounts) {
        await d.sql('INSERT INTO public.group_members (group_id, user_id) VALUES ($1, $2)', [id, a.user.id])
      }
      return id
    },
    membership: async (session, group, player, action) => ({
      ...v1, p_operation_id: uuid7(), p_expected_revision: await h.revision(session),
      p_group_id: group, p_game_account_id: player, p_action: action }),
    join: async (session, group, player) =>
      h.ok(session, 'set_player_crew_membership_v1', await h.membership(session, group, player, 'JOIN')),
    view: (group, player) => ({ ...v1, p_group_id: group, p_game_account_id: player }),
    /** Own, available and without a known owner, exactly as the web page derives it. */
    async groups(session, group, player) {
      const view = await h.ok(session, 'get_crew_blueprint_view_v1', h.view(group, player))
      assert.equal(view.complete, false, 'no source proves complete holdings')
      const by = Object.fromEntries(view.blueprints.map(b => [b.source_guid, b]))
      const keys = Object.keys(guids)
      return {
        own: keys.filter(k => by[guids[k]]?.self_owned),
        available: keys.filter(k => by[guids[k]] && !by[guids[k]].self_owned && by[guids[k]].holders.length > 0),
        unknown: keys.filter(k => !by[guids[k]]),
      }
    },
    blueprint: async key => (await one(d.sql('SELECT id FROM public.blueprints WHERE source_guid = $1', [guids[key]]))).id,
    /** What is really stored for one account. */
    counts: async user => one(d.sql(`SELECT
      (SELECT count(*)::int FROM public.player_blueprint_states WHERE user_id = $1) AS states,
      (SELECT count(*)::int FROM public.blueprint_events WHERE user_id = $1) AS events,
      (SELECT count(*)::int FROM public.blueprint_operations WHERE user_id = $1
        AND result ? 'counts') AS answers,
      (SELECT count(*)::int FROM public.blueprint_read_pins WHERE user_id = $1) AS pins,
      (SELECT count(*)::int FROM public.blueprint_read_pins WHERE user_id = $1 AND consumed_at IS NOT NULL) AS used_pins,
      coalesce((SELECT revision::int FROM public.blueprint_accounts WHERE user_id = $1), 0) AS revision`, [user.id])),
    entry: (state, player, key = 'X') =>
      state.entries.find(e => e.game_account_id === player && e.source_guid === guids[key]),
  }
  return h
}

export const scenarios = {
  async 'two accounts, two players, one shared crew'(d, h) {
    const a = await h.account('A-One', 'A-Two')
    const b = await h.account('B-One')
    const [a1, a2] = a.players
    const [b1] = b.players
    const red = await h.crew('Red', a, b)
    const blue = await h.crew('Blue', a, b)
    await h.join(a.session, red, a1)
    await h.join(a.session, blue, a2)
    await h.join(b.session, red, b1)
    await h.join(b.session, blue, b1)

    assert.deepEqual((await h.state(a.session)).entries, [], 'both players start empty')
    assert.deepEqual(await h.groups(b.session, red, b1), { own: [], available: [], unknown: ['X', 'Y', 'Z'] })

    const result = await h.commit(a.desktop, a1)
    assert.equal(result.results[0].effect, 'ADDED')
    const state = await h.state(a.session)
    assert.equal(h.entry(state, a1).state, 'OWNED')
    assert.equal(h.entry(state, a1).crew_visibility, 'PLAYER_CREW')
    assert.equal(h.entry(state, a2), undefined, 'the second player stays empty')

    assert.deepEqual(await h.groups(a.session, red, a1), { own: ['X'], available: [], unknown: ['Y', 'Z'] })
    assert.deepEqual(await h.groups(b.session, red, b1), { own: [], available: ['X'], unknown: ['Y', 'Z'] })
    assert.deepEqual(await h.groups(b.session, blue, b1), { own: [], available: [], unknown: ['X', 'Y', 'Z'] })
    assert.deepEqual(await h.groups(a.session, blue, a2), { own: [], available: [], unknown: ['X', 'Y', 'Z'] })
    assert.deepEqual((await h.state(b.session)).entries, [], 'seeing is not owning')

    await h.ok(b.session, 'set_player_crew_membership_v1', await h.membership(b.session, red, b1, 'LEAVE'))
    await h.fails(b.session, 'get_crew_blueprint_view_v1', h.view(red, b1), 'CREW_ACCESS_DENIED')

    await h.commit(a.desktop, a2)
    await d.logout(a.session)
    const again = await d.login(a.user)
    const entries = (await h.state(again)).entries
    assert.deepEqual(entries.map(e => e.game_account_id).sort(), [a1, a2].sort())
  },

  async 'the confirmation is only a label in the crew'(d, h) {
    const a = await h.account('Label-A')
    const b = await h.account('Label-B')
    const crew = await h.crew('Label', a, b)
    const [player] = a.players
    // Being a member of the crew as a user is not enough: the player joins.
    await h.fails(a.session, 'get_crew_blueprint_view_v1', h.view(crew, player), 'CREW_ACCESS_DENIED')
    await h.join(a.session, crew, player)
    await h.join(b.session, crew, b.players[0])
    await h.commit(a.desktop, player)
    const [before, own] = [await h.groups(b.session, crew, b.players[0]), await h.groups(a.session, crew, player)]
    for (const status of ['UNVERIFIED', 'PENDING', 'VERIFIED', 'STALE', 'CONFLICT']) {
      await d.sql('UPDATE public.game_accounts SET verification_status = $2, verified_at = now() WHERE id = $1', [player, status])
      assert.deepEqual(await h.groups(b.session, crew, b.players[0]), before)
      assert.deepEqual(await h.groups(a.session, crew, player), own)
      const [{ holders }] = (await h.ok(b.session, 'get_crew_blueprint_view_v1', h.view(crew, b.players[0]))).blueprints
      assert.equal(holders.length, 1)
      assert.deepEqual(Object.keys(holders[0]).sort(), ['confirmed', 'handle', 'nickname'], 'no status detail, no id')
      assert.equal(holders[0].confirmed, status === 'VERIFIED', status)
    }
    await h.revoke(a.session, player)
    assert.deepEqual((await h.groups(b.session, crew, b.players[0])).available, [])
  },

  async 'leaving the crew as a user ends the access of all own players'(d, h) {
    const a = await h.account('A-One')
    const b = await h.account('B-One')
    const red = await h.crew('Red', a, b)
    await h.join(a.session, red, a.players[0])
    await h.join(b.session, red, b.players[0])
    await h.commit(a.desktop, a.players[0])
    await d.sql('DELETE FROM public.group_members WHERE group_id = $1 AND user_id = $2', [red, b.user.id])
    await h.fails(b.session, 'get_crew_blueprint_view_v1', h.view(red, b.players[0]), 'CREW_ACCESS_DENIED')
    await h.fails(b.session, 'set_player_crew_membership_v1',
      await h.membership(b.session, red, b.players[0], 'JOIN'), 'NOT_A_CREW_MEMBER')
  },

  async 'the crew view does not reveal why access is refused'(d, h) {
    const a = await h.account('A-One')
    const b = await h.account('B-One')
    const red = await h.crew('Red', a)
    await h.join(a.session, red, a.players[0])
    const answers = []
    for (const view of [h.view(red, b.players[0]), h.view(red, a.players[0]), h.view(uuid7(), b.players[0])]) {
      answers.push(await h.fails(b.session, 'get_crew_blueprint_view_v1', view, 'CREW_ACCESS_DENIED'))
    }
    assert.deepEqual(answers[1], answers[0])
    assert.deepEqual(answers[2], answers[0])
  },

  async 'the server checks target, pin and session itself'(d, h) {
    const a = await h.account('A-One')
    const b = await h.account('B-One')
    const pin = await h.pin(a.desktop)
    await h.fails(a.desktop, 'commit_blueprint_import_v1', acquisition(pin, b.players[0]), 'LINK_NOT_ALLOWED', 'RELOAD')
    await h.fails(a.desktop, 'commit_blueprint_import_v1', acquisition(pin, 'UNASSIGNED'), 'TARGET_NOT_ALLOWED', 'RELOAD')
    await h.fails(b.desktop, 'commit_blueprint_import_v1', acquisition(pin, b.players[0]), 'PIN_INVALID', 'RELOAD')
    await h.fails(b.desktop, 'commit_blueprint_import_v1', acquisition(pin, a.players[0]), 'PIN_INVALID', 'RELOAD')
    assert.equal((await h.counts(a.user)).states, 0)
    assert.equal((await h.counts(b.user)).states, 0)
    assert.equal((await h.commit(a.desktop, a.players[0])).results[0].effect, 'ADDED')
  },

  async 'an operation id belongs to one request'(d, h) {
    const a = await h.account('A-One', 'A-Two')
    const request = acquisition(await h.pin(a.desktop), a.players[0])
    const first = await h.ok(a.desktop, 'commit_blueprint_import_v1', request)
    assert.deepEqual(await h.ok(a.desktop, 'commit_blueprint_import_v1', request), first, 'same request, same answer')
    for (const changed of [
      { p_target_game_account_id: a.players[1] },
      { p_entries: acquisition(null, null, guids.Y).p_entries },
      { p_read_pin: await h.pin(a.desktop) },
    ]) {
      await h.fails(a.desktop, 'commit_blueprint_import_v1', { ...request, ...changed }, 'IDEMPOTENCY_CONFLICT', 'RELOAD')
    }
    const { revision, ...counts } = await h.counts(a.user)
    assert.deepEqual(counts, { states: 1, events: 1, answers: 1, pins: 2, used_pins: 1 })
    assert.equal(revision, first.new_revision)

    // The stored answer survives everything that would refuse a new request.
    await h.revoke(a.session, a.players[0])
    assert.deepEqual(await h.ok(a.desktop, 'commit_blueprint_import_v1', request), first)
    assert.equal((await h.commit(a.desktop, a.players[1])).results[0].effect, 'ADDED')
  },

  async 'a second report of an owned blueprint changes nothing'(d, h) {
    const a = await h.account('A-One')
    const stale = await h.pin(a.desktop)
    const first = await h.commit(a.desktop, a.players[0])
    await h.fails(a.desktop, 'commit_blueprint_import_v1', acquisition(stale, a.players[0]), 'REVISION_CONFLICT', 'RELOAD')
    const second = await h.commit(a.desktop, a.players[0])
    assert.equal(second.results[0].result, 'NO_CHANGE')
    assert.equal(second.new_revision, first.new_revision)
    const counts = await h.counts(a.user)
    assert.deepEqual([counts.states, counts.events, counts.answers], [1, 1, 2])
  },

  async 'a removed blueprint comes back only by an explicit manual step'(d, h) {
    const a = await h.account('A-One', 'A-Two')
    const [a1, a2] = a.players
    const x = await h.blueprint('X')
    await h.commit(a.desktop, a1)
    await h.ok(a.session, 'set_blueprint_state_v1', await h.set(a.session, a1, x, 'REMOVED_BY_USER'))

    const before = await h.counts(a.user)
    const refused = await h.commit(a.desktop, a1)
    assert.deepEqual([refused.results[0].result, refused.results[0].reason], ['REJECTED', 'READD_CONFIRMATION_REQUIRED'])
    assert.equal(refused.new_revision, before.revision)
    await h.fails(a.desktop, 'commit_blueprint_import_v1',
      { ...acquisition(await h.pin(a.desktop), a1), p_readd_refs: [{ source_guid: guids.X }] }, 'INVALID_INPUT')

    assert.equal((await h.commit(a.desktop, a2)).results[0].effect, 'ADDED', 'the other player is independent')
    assert.equal(h.entry(await h.state(a.session), a1).state, 'REMOVED_BY_USER')

    const plain = await h.ok(a.session, 'set_blueprint_state_v1', await h.set(a.session, a1, x, 'OWNED'))
    assert.equal(plain.results[0].reason, 'READD_CONFIRMATION_REQUIRED')
    const readd = await h.ok(a.session, 'set_blueprint_state_v1', await h.set(a.session, a1, x, 'OWNED', { p_readd: true }))
    assert.equal(readd.results[0].effect, 'READDED')
    assert.deepEqual(
      (await d.sql('SELECT event_type FROM public.blueprint_events WHERE user_id = $1 ORDER BY seq', [a.user.id]))
        .map(r => r.event_type), ['ADDED', 'REMOVED', 'ADDED', 'READDED'])
  },

  async 'only the agreed payload is accepted'(d, h) {
    const a = await h.account('A-One')
    const pin = await h.pin(a.desktop)
    const base = acquisition(pin, a.players[0])
    const [entry] = base.p_entries
    const cases = [
      [{ p_entries: [] }, 'INVALID_INPUT'],
      [{ p_entries: [entry, entry] }, 'TOO_MANY_ITEMS'],
      [{ p_entries: [{ ...entry, technical_source: 'ARCHIVE' }] }, 'INVALID_INPUT'],
      [{ p_entries: [{ ...entry, recording_provenance: 'MANUAL' }] }, 'INVALID_INPUT'],
      [{ p_entries: [{ ...entry, raw_line: 'x' }] }, 'INVALID_INPUT'],
      [{ p_entries: [{ ...entry, observed_at_client: 'yesterday' }] }, 'INVALID_INPUT'],
      [{ p_entries: 'x' }, 'INVALID_INPUT'],
      [{ p_target_game_account_id: null }, 'INVALID_INPUT'],
      [{ p_target_game_account_id: 'A-One' }, 'INVALID_INPUT'],
      [{ p_read_pin: 'bp1_x' }, 'INVALID_INPUT'],
      [{ p_contract_version: '1' }, 'INVALID_INPUT'],
      [{ p_contract_version: 2 }, 'CLIENT_UPGRADE_REQUIRED'],
      [{ p_operation_id: null }, 'INVALID_INPUT'],
      [{ p_operation_id: crypto.randomUUID() }, 'OPERATION_ID_INVALID'],
      [{ p_operation_id: uuid7(-3600_000) }, 'OPERATION_ID_STALE'],
      [{ p_operation_id: uuid7(3600_000) }, 'OPERATION_ID_STALE'],
    ]
    for (const [change, code] of cases) {
      await h.fails(a.desktop, 'commit_blueprint_import_v1', { ...base, p_operation_id: uuid7(), ...change }, code)
    }
    const unknown = await h.ok(a.desktop, 'commit_blueprint_import_v1',
      acquisition(pin, a.players[0], 'ffffffff-0000-4000-8000-000000000001'))
    assert.equal(unknown.results[0].reason, 'UNKNOWN_BLUEPRINT')
    const counts = await h.counts(a.user)
    assert.deepEqual([counts.states, counts.events, counts.answers], [0, 0, 1])
  },

  async 'reading never prepares or writes'(d, h) {
    const a = await h.account('A-One')
    const before = await h.counts(a.user)
    const state = await h.state(a.session)
    assert.equal('read_pin' in state, false)
    assert.deepEqual(await h.counts(a.user), before)
    const fresh = await d.createUser(`pilot_${process.pid % 1000}_${++counter}`)
    await h.state(await d.login(fresh))
    assert.equal((await d.sql('SELECT 1 AS x FROM public.blueprint_accounts WHERE user_id = $1', [fresh.id])).length, 0)
  },

  async 'expired pin, preparation limit and switched-off sync'(d, h) {
    const a = await h.account('A-One')
    const pin = await h.pin(a.desktop)
    await d.sql(`UPDATE public.blueprint_read_pins SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [a.user.id])
    await h.fails(a.desktop, 'commit_blueprint_import_v1', acquisition(pin, a.players[0]), 'PIN_EXPIRED', 'RELOAD')

    await d.sql('UPDATE public.blueprint_accounts SET sync_enabled = false WHERE user_id = $1', [a.user.id])
    const request = acquisition(await h.pin(a.desktop), a.players[0])
    await h.fails(a.desktop, 'commit_blueprint_import_v1', request, 'SYNC_AREA_DISABLED', 'ENABLE_SYNC')
    assert.equal((await h.state(a.session)).sync_areas.BLUEPRINTS, false)
    assert.equal((await h.counts(a.user)).used_pins, 0)
    await d.sql('UPDATE public.blueprint_accounts SET sync_enabled = true WHERE user_id = $1', [a.user.id])
    await h.fails(a.desktop, 'commit_blueprint_import_v1', request, 'SYNC_GENERATION_CHANGED', 'DISCARD')
    assert.equal((await h.commit(a.desktop, a.players[0])).results[0].effect, 'ADDED')

    await d.sql(`INSERT INTO public.blueprint_read_pins (pin_hash, user_id, account_revision, dataset_id, dataset_version, issued_at, expires_at)
      SELECT sha256(uuid_send(gen_random_uuid())), $1, 0, gen_random_uuid(), 'x', now(), now() + interval '1 day'
      FROM generate_series(1, 117) n`, [a.user.id])
    const limited = await h.fails(a.desktop, 'prepare_blueprint_sync_v1', v1, 'RATE_LIMITED', 'RETRY_LATER')
    assert.ok(JSON.parse(limited.details).retry_after_s > 0)
  },

  async 'the switch: off between prepare and commit books nothing, on again accepts only new pins'(d, h) {
    const a = await h.account('A-One')
    const toggle = (enabled, op = uuid7()) => ({ ...v1, p_operation_id: op, p_enabled: enabled })
    const switchTo = async enabled => h.ok(a.session, 'set_blueprint_sync_v1', toggle(enabled))
    assert.equal((await h.state(a.session)).sync_areas.BLUEPRINTS, true)
    const prepared = acquisition(await h.pin(a.desktop), a.players[0])
    const revision = await h.revision(a.session)

    const off = toggle(false)
    const answer = await h.ok(a.session, 'set_blueprint_sync_v1', off)
    assert.deepEqual(answer, { status: 'COMMITTED', operation_id: off.p_operation_id, result: 'ACCEPTED', enabled: false, new_revision: revision })
    await h.fails(a.desktop, 'commit_blueprint_import_v1', prepared, 'SYNC_AREA_DISABLED', 'ENABLE_SYNC')
    // Preparing stays possible and tells the client the current value.
    const during = await h.ok(a.desktop, 'prepare_blueprint_sync_v1', v1)
    assert.equal(during.sync_areas.BLUEPRINTS, false)
    const paused = acquisition(during.read_pin, a.players[0], guids.Y)
    await h.fails(a.desktop, 'commit_blueprint_import_v1', paused, 'SYNC_AREA_DISABLED', 'ENABLE_SYNC')
    assert.equal((await switchTo(false)).result, 'NO_CHANGE')

    assert.deepEqual(await switchTo(true).then(r => [r.result, r.new_revision]), ['ACCEPTED', revision + 1])
    // Nothing from before or during the pause is taken over afterwards.
    for (const old of [prepared, paused]) await h.fails(a.desktop, 'commit_blueprint_import_v1', old, 'SYNC_GENERATION_CHANGED', 'DISCARD')
    const counts = await h.counts(a.user)
    assert.deepEqual([counts.states, counts.events, counts.used_pins], [0, 0, 0])
    assert.equal((await h.commit(a.desktop, a.players[0], guids.Z)).results[0].effect, 'ADDED')

    // A repeated old request returns its first answer and switches nothing.
    assert.deepEqual(await h.ok(a.session, 'set_blueprint_sync_v1', off), answer)
    assert.equal((await h.state(a.session)).sync_areas.BLUEPRINTS, true)
    await h.fails(a.session, 'set_blueprint_sync_v1', { ...off, p_enabled: true }, 'IDEMPOTENCY_CONFLICT')
    for (const value of ['true', 1, null]) await h.fails(a.session, 'set_blueprint_sync_v1', toggle(value), 'INVALID_INPUT')
    await h.fails(null, 'set_blueprint_sync_v1', toggle(false), 'permission denied for function set_blueprint_sync_v1')
  },

  async 'the switch belongs to one account and leaves manual changes alone'(d, h) {
    const a = await h.account('A-One')
    const b = await h.account('B-One')
    await h.ok(a.session, 'set_blueprint_sync_v1', { ...v1, p_operation_id: uuid7(), p_enabled: false })
    assert.equal((await h.commit(b.desktop, b.players[0])).results[0].effect, 'ADDED')
    assert.equal((await h.ok(a.session, 'set_blueprint_state_v1',
      await h.set(a.session, a.players[0], await h.blueprint('X'), 'OWNED'))).status, 'COMMITTED')
    assert.equal((await h.state(a.session)).sync_areas.BLUEPRINTS, false)
  },

  async 'the counter rises with every effective change and never with an idle call'(d, h) {
    const a = await h.account('A-One')
    const b = await h.account('B-One')
    const other = await h.generation(b.session)
    let last = await h.generation(a.session)
    const rises = async (what, by = 1) => {
      const now = await h.generation(a.session)
      assert.equal(now, last + by, what)
      last = now
    }
    const toggle = enabled => h.ok(a.session, 'set_blueprint_sync_v1', { ...v1, p_operation_id: uuid7(), p_enabled: enabled })
    await toggle(true); await rises('already on', 0)
    await toggle(false); await rises('off')
    await toggle(false); await rises('already off', 0)
    await toggle(true); await rises('on')
    await h.commit(a.desktop, a.players[0]); await rises('an ordinary change', 0)
    assert.equal(await h.generation(b.session), other, 'the switch of another account')

    await d.sql(`SELECT private.blueprint_window_extend(now() + interval '2 days')`); await rises('extended', 0)
    assert.equal((await one(d.sql('SELECT private.blueprint_window_close() AS s'))).s, 'REVOKED'); await rises('closed')
    await d.sql('SELECT private.blueprint_window_close()'); await rises('closed again', 0)
    await openRelease(d.sql); await rises('opened')
    await openRelease(d.sql); await rises('replaced')

    // There and back again between two reads.
    const status = (value, version) => d.sql('UPDATE public.scmdb_blueprint_datasets SET status = $1 WHERE version = $2', [value, version])
    await d.sql(`UPDATE public.scmdb_blueprint_datasets SET updated_at = now() WHERE version = $1`, [liveVersion]); await rises('same dataset', 0)
    await d.sql(`INSERT INTO public.scmdb_blueprint_datasets (source, channel, version, catalog_source_file, reward_source_file,
      status, blueprint_total, blueprint_valid, blueprint_review_required, reward_total, duplicate_source_rows)
      VALUES ('SCMDB', 'LIVE', '9.9.9-live.2', 'synthetic', 'synthetic', 'SUPERSEDED', 0, 0, 0, 0, 0)`); await rises('not active', 0)
    try {
      await status('SUPERSEDED', liveVersion)
      await status('ACTIVE', '9.9.9-live.2')
      const second = await h.state(a.session)
      assert.deepEqual([second.catalog.dataset, second.acquisition_window], ['9.9.9-live.2', null], 'a release of another dataset does not count')
      await assert.rejects(d.sql(`SELECT private.blueprint_window_open('${liveVersion}', now() + interval '1 day', 'synthetic-test')`), /WINDOW_DATASET_NOT_ACTIVE/)
    } finally {
      await status('SUPERSEDED', '9.9.9-live.2')
      await status('ACTIVE', liveVersion)
    }
    assert.ok(await h.generation(a.session) > last, 'A, B, A')
    assert.equal((await h.state(a.session)).acquisition_window.status, 'REVOKED')
    await d.sql(`DELETE FROM public.scmdb_blueprint_datasets WHERE version = '9.9.9-live.2'`)
    await openRelease(d.sql)
  },

  async 'the release: seven fields, its limits and nothing without it'(d, h) {
    const a = await h.account('A-One')
    const shown = async () => (await h.state(a.session)).acquisition_window
    const open = (from, until, source = 'synthetic-test') =>
      d.sql(`SELECT private.blueprint_window_open('${liveVersion}', ${until}, $1, ${from}) AS status`, [source])
    const { begin, end } = releaseTimes(d)
    const commit = async (pin, guid) => d.rpc(a.desktop, 'commit_blueprint_import_v1', acquisition(pin, a.players[0], guid))
    const prepared = await h.ok(a.desktop, 'prepare_blueprint_sync_v1', v1)
    const state = await h.state(a.session)
    for (const key of ['sync_generation', 'acquisition_window', 'sync_areas']) assert.deepEqual(prepared[key], state[key], key)
    assert.deepEqual(Object.keys(state.acquisition_window).sort(),
      ['area', 'channel', 'dataset', 'opened_at', 'source', 'status', 'valid_until'])
    const { opened_at, valid_until, ...rest } = state.acquisition_window
    assert.deepEqual(rest, { area: 'BLUEPRINTS', channel: 'LIVE', dataset: state.catalog.dataset, source: 'synthetic-test', status: 'OPEN' })
    for (const time of [opened_at, valid_until]) assert.match(time, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)

    // Refused releases change nothing.
    for (const [from, until, source] of [["now() - interval '1 second'", "now() + interval '1 day'"], ['NULL', 'NULL'],
      ['NULL', "now() - interval '1 day'"], ['NULL', "'infinity'"], ['NULL', "now() + interval '1 day'", null],
      ['NULL', "now() + interval '1 day'", ' ']]) await assert.rejects(open(from, until, source === undefined ? 'synthetic-test' : source))
    assert.deepEqual([await shown(), await h.generation(a.session)], [state.acquisition_window, state.sync_generation])

    try {
      // Withdrawn after preparing.
      await d.sql('SELECT private.blueprint_window_close()')
      assert.deepEqual((await commit(prepared.read_pin)).error.code, 'ACQUISITION_WINDOW_CLOSED')
      const whileClosed = await h.pin(a.desktop)
      assert.equal((await commit(whileClosed)).error.hint, 'DISCARD')

      // Not yet begun: a pin from that time stays without effect afterwards.
      await open("now() + interval '1 hour'", "now() + interval '1 day'")
      assert.equal((await shown()).status, 'PENDING')
      const early = await h.pin(a.desktop)
      assert.equal((await commit(early)).error.code, 'ACQUISITION_WINDOW_CLOSED')
      await begin()
      assert.equal((await shown()).status, 'OPEN')
      for (const pin of [prepared.read_pin, whileClosed, early]) assert.equal((await commit(pin)).error.code, 'SYNC_GENERATION_CHANGED')

      // Extending keeps a prepared find; the end closes, and then nothing can be extended.
      await open('NULL', "now() + interval '1 day'")
      await releaseIs(d.sql, 'OPEN')
      const kept = await h.pin(a.desktop)
      await d.sql(`SELECT private.blueprint_window_extend(now() + interval '2 days')`)
      await assert.rejects(d.sql('SELECT private.blueprint_window_extend(now())'), /WINDOW_NOT_EXTENDED/)
      assert.equal((await commit(kept)).data.results[0].effect, 'ADDED')
      const late = await h.pin(a.desktop)
      await end()
      assert.equal((await shown()).status, 'EXPIRED')
      assert.equal((await commit(late, guids.Y)).error.code, 'ACQUISITION_WINDOW_CLOSED')
      await assert.rejects(d.sql(`SELECT private.blueprint_window_extend(now() + interval '1 day')`), /WINDOW_NOT_OPEN/)

      // No release at all; changes by hand still work.
      await d.sql('DELETE FROM private.blueprint_release_windows')
      assert.equal(await shown(), null)
      assert.equal((await commit(await h.pin(a.desktop), guids.Y)).error.code, 'ACQUISITION_WINDOW_CLOSED')
      assert.equal((await h.ok(a.session, 'set_blueprint_state_v1',
        await h.set(a.session, a.players[0], await h.blueprint('Y'), 'OWNED'))).status, 'COMMITTED')
    } finally {
      await openRelease(d.sql)
    }
    assert.equal((await h.counts(a.user)).states, 2)
    assert.equal((await h.commit(a.desktop, a.players[0], guids.Z)).results[0].effect, 'ADDED')
  },

  async 'the ends of a release: exact to the microsecond, and a pin from before the beginning never counts'(d, h) {
    const a = await h.account('A-One')
    const { begin, end } = releaseTimes(d)
    // The rule itself, at given times: the beginning belongs to the release, the end does not.
    const at = await d.sql(`SELECT private.blueprint_window_status(w, t) AS status
      FROM (SELECT private.blueprint_current_window() AS w) c, LATERAL unnest(ARRAY[
        (w).opened_at - interval '1 microsecond', (w).opened_at,
        (w).valid_until - interval '1 microsecond', (w).valid_until]) WITH ORDINALITY u(t, n) ORDER BY n`)
    assert.deepEqual(at.map(r => r.status), ['PENDING', 'OPEN', 'OPEN', 'EXPIRED'])

    const prepare = () => h.ok(a.desktop, 'prepare_blueprint_sync_v1', v1)
    const refused = (pin, code) => h.fails(a.desktop, 'commit_blueprint_import_v1', acquisition(pin, a.players[0]), code, 'DISCARD')
    try {
      await d.sql(`SELECT private.blueprint_window_open($1, now() + interval '1 day', 'synthetic-test', now() + interval '1 hour')`, [liveVersion])
      const early = await prepare()
      assert.equal(early.acquisition_window.status, 'PENDING', 'the answer with the pin says so itself')
      await refused(early.read_pin, 'ACQUISITION_WINDOW_CLOSED')

      // The beginning is no change of the counter. Only the status shows it.
      await begin()
      const open = await prepare()
      assert.deepEqual([open.acquisition_window.status, open.sync_generation], ['OPEN', early.sync_generation])
      await refused(early.read_pin, 'SYNC_GENERATION_CHANGED')
      const none = await h.counts(a.user)
      assert.deepEqual([none.states, none.events, none.used_pins], [0, 0, 0])
      const request = acquisition(open.read_pin, a.players[0])
      const answer = await h.ok(a.desktop, 'commit_blueprint_import_v1', request)
      assert.equal(answer.results[0].effect, 'ADDED')
      await refused(early.read_pin, 'SYNC_GENERATION_CHANGED')

      // After the end: neither a pin from the release nor one from afterwards, also not in the next release.
      const kept = await h.pin(a.desktop)
      await end()
      const late = await prepare()
      assert.deepEqual([late.acquisition_window.status, late.sync_generation], ['EXPIRED', early.sync_generation])
      for (const pin of [kept, late.read_pin]) await refused(pin, 'ACQUISITION_WINDOW_CLOSED')
      assert.deepEqual(await h.ok(a.desktop, 'commit_blueprint_import_v1', request), answer, 'the stored answer stays')
      await openRelease(d.sql)
      for (const pin of [early.read_pin, kept, late.read_pin]) await refused(pin, 'SYNC_GENERATION_CHANGED')
      const counts = await h.counts(a.user)
      assert.deepEqual([counts.states, counts.events, counts.used_pins], [1, 1, 1])
    } finally {
      await openRelease(d.sql)
    }
  },

  async 'a pause: a booked find keeps its answer, an old one is dropped, a new one is booked once'(d, h) {
    const a = await h.account('A-One')
    const toggle = enabled => h.ok(a.session, 'set_blueprint_sync_v1', { ...v1, p_operation_id: uuid7(), p_enabled: enabled })
    const booked = acquisition(await h.pin(a.desktop), a.players[0])
    const answer = await h.ok(a.desktop, 'commit_blueprint_import_v1', booked)
    const waiting = acquisition(await h.pin(a.desktop), a.players[0], guids.Y)
    await toggle(false)
    await toggle(true)
    // An ordinary change on top must not hide the reason behind REVISION_CONFLICT.
    await h.ok(a.session, 'set_blueprint_state_v1', await h.set(a.session, a.players[0], await h.blueprint('X'), 'REMOVED_BY_USER'))
    await h.fails(a.desktop, 'commit_blueprint_import_v1', waiting, 'SYNC_GENERATION_CHANGED', 'DISCARD')
    await d.sql(`UPDATE public.blueprint_read_pins SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [a.user.id])
    await h.fails(a.desktop, 'commit_blueprint_import_v1', waiting, 'SYNC_GENERATION_CHANGED', 'DISCARD')
    await d.sql('SELECT private.blueprint_window_close()')
    assert.deepEqual(await h.ok(a.desktop, 'commit_blueprint_import_v1', booked), answer, 'the stored answer comes first')
    await openRelease(d.sql)
    const fresh = acquisition(await h.pin(a.desktop), a.players[0], guids.Z)
    const first = await h.ok(a.desktop, 'commit_blueprint_import_v1', fresh)
    assert.deepEqual(await h.ok(a.desktop, 'commit_blueprint_import_v1', fresh), first)
    const counts = await h.counts(a.user)
    assert.deepEqual([counts.answers, counts.events, counts.states], [3, 3, 2])
  },

  async 'a catalog change between prepare and commit is refused'(d, h) {
    const a = await h.account('A-One')
    const request = acquisition(await h.pin(a.desktop), a.players[0])
    const { id } = await one(d.sql(`SELECT id FROM public.scmdb_blueprint_datasets WHERE channel = 'LIVE' AND status = 'ACTIVE'`))
    await d.sql(`UPDATE public.scmdb_blueprint_datasets SET status = 'SUPERSEDED' WHERE id = $1`, [id])
    try {
      await h.fails(a.desktop, 'commit_blueprint_import_v1', request, 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')
      await h.fails(a.desktop, 'prepare_blueprint_sync_v1', v1, 'CATALOG_MISMATCH', 'RELOAD')
      assert.equal((await h.state(a.session)).catalog, null)
    } finally {
      await d.sql(`UPDATE public.scmdb_blueprint_datasets SET status = 'ACTIVE' WHERE id = $1`, [id])
    }
    // The dataset is back, its release is not.
    assert.equal((await h.state(a.session)).acquisition_window.status, 'REVOKED')
    await h.fails(a.desktop, 'commit_blueprint_import_v1', request, 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')
    await openRelease(d.sql)
    await h.fails(a.desktop, 'commit_blueprint_import_v1', request, 'SYNC_GENERATION_CHANGED', 'DISCARD')
    assert.equal((await h.counts(a.user)).states, 0)
  },

  async 'an abort inside the transaction leaves nothing behind'(d, h) {
    const a = await h.account('A-One')
    const request = acquisition(await h.pin(a.desktop), a.players[0])
    const before = await h.counts(a.user)
    // Fails at the very last write, after state, event, revision and pin.
    await d.sql(`CREATE FUNCTION private.test_abort() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'TEST_ABORT'; END $$`)
    await d.sql(`CREATE TRIGGER test_abort BEFORE INSERT ON public.blueprint_operations
      FOR EACH ROW WHEN (NEW.pin_hash IS NOT NULL) EXECUTE FUNCTION private.test_abort()`)
    try {
      await h.fails(a.desktop, 'commit_blueprint_import_v1', request, 'TEST_ABORT')
    } finally {
      await d.sql('DROP TRIGGER test_abort ON public.blueprint_operations')
      await d.sql('DROP FUNCTION private.test_abort()')
    }
    assert.deepEqual(await h.counts(a.user), before)
    assert.equal((await h.ok(a.desktop, 'commit_blueprint_import_v1', request)).results[0].effect, 'ADDED')
  },

  async 'own players: create, limits, revoke one and keep the other'(d, h) {
    const a = await h.account('A-One', 'A-Two')
    const b = await h.account()
    const [a1, a2] = a.players
    const create = handle => ({ ...v1, p_operation_id: uuid7(), p_handle: handle })
    await h.fails(a.session, 'create_player_v1', create('  a-ONE '), 'PLAYER_ALREADY_LINKED', 'RELOAD')
    for (const bad of ['', '   ', 'x'.repeat(61), 'a\nb', 7, null]) {
      await h.fails(a.session, 'create_player_v1', create(bad), 'INVALID_INPUT')
    }
    await h.ok(b.session, 'create_player_v1', create('A-One')) // no hint about the other account
    const repeated = create('A-Three')
    const created = await h.ok(a.session, 'create_player_v1', repeated)
    assert.deepEqual(await h.ok(a.session, 'create_player_v1', repeated), created)
    await h.addPlayer(a.session, 'A-Four')
    await h.addPlayer(a.session, 'A-Five')
    await h.fails(a.session, 'create_player_v1', create('A-Six'), 'PLAYER_LIMIT_REACHED')

    const rows = await d.sql(`SELECT verification_status, verification_method, is_primary, verified_at
      FROM public.game_accounts WHERE user_id = $1`, [a.user.id])
    assert.equal(rows.length, 5)
    for (const row of rows) {
      assert.deepEqual(row, { verification_status: 'UNVERIFIED', verification_method: 'NONE', is_primary: false, verified_at: null })
    }

    await d.sql('UPDATE public.profiles SET primary_game_account_id = $1 WHERE id = $2', [a1, a.user.id])
    const red = await h.crew('Red', a)
    await h.join(a.session, red, a1)
    await h.join(a.session, red, a2)
    const old = acquisition(await h.pin(a.desktop), a1)
    const stale = { ...v1, p_operation_id: uuid7(), p_game_account_id: a1, p_expected_revision: 0 }
    await h.fails(a.session, 'revoke_player_v1', stale, 'REVISION_CONFLICT', 'RELOAD')
    await h.fails(b.session, 'revoke_player_v1', stale, 'LINK_NOT_ALLOWED')
    await h.revoke(a.session, a1)

    // The request prepared before the revocation is refused; so is a new one.
    await h.fails(a.desktop, 'commit_blueprint_import_v1', old, 'REVISION_CONFLICT', 'RELOAD')
    await h.fails(a.desktop, 'commit_blueprint_import_v1', acquisition(await h.pin(a.desktop), a1), 'LINK_REVOKED', 'RELOAD')
    assert.equal((await h.commit(a.desktop, a2)).results[0].effect, 'ADDED')
    await h.fails(a.session, 'get_crew_blueprint_view_v1', h.view(red, a1), 'CREW_ACCESS_DENIED')
    assert.deepEqual((await h.groups(a.session, red, a2)).own, ['X'])

    const { players } = await h.state(a.session)
    assert.equal(players.find(p => p.game_account_id === a1).link_status, 'REVOKED')
    assert.equal(players.find(p => p.game_account_id === a2).link_status, 'ACTIVE')
    assert.equal((await one(d.sql('SELECT primary_game_account_id AS p FROM public.profiles WHERE id = $1', [a.user.id]))).p, null)
    assert.notEqual(await h.addPlayer(a.session, 'A-One'), a1, 'the same name again is a new, empty player')
  },

  async 'manual changes: revision, age of the request and target'(d, h) {
    const a = await h.account('A-One')
    const x = await h.blueprint('X')
    const base = await h.set(a.session, a.players[0], x, 'OWNED')
    await h.fails(a.session, 'set_blueprint_state_v1', { ...base, p_expected_revision: 99 }, 'REVISION_CONFLICT', 'RELOAD')
    await h.fails(a.session, 'set_blueprint_state_v1', { ...base, p_operation_id: uuid7(-25 * 3600_000) }, 'OPERATION_ID_STALE')
    await h.fails(a.session, 'set_blueprint_state_v1', { ...base, p_target_game_account_id: 'UNASSIGNED' }, 'TARGET_NOT_ALLOWED')
    await h.fails(a.session, 'set_blueprint_state_v1', { ...base, p_state: 'MISSING' }, 'INVALID_INPUT')
    const first = await h.ok(a.session, 'set_blueprint_state_v1', base)
    assert.deepEqual(await h.ok(a.session, 'set_blueprint_state_v1', base), first)
    assert.equal(h.entry(await h.state(a.session), a.players[0]).recording_provenance, 'MANUAL')
    // An operation id used by one function cannot be reused by another one.
    await h.fails(a.desktop, 'commit_blueprint_import_v1',
      acquisition(await h.pin(a.desktop), a.players[0], guids.Y, base.p_operation_id), 'IDEMPOTENCY_CONFLICT')
  },

  async 'the previous web version can neither read nor write after the cutover'(d, h) {
    const a = await h.account('A-One')
    const x = await h.blueprint('X')
    await h.commit(a.desktop, a.players[0])
    const before = await h.counts(a.user)
    for (const [name, params] of [['mark_blueprint_owned', { p_blueprint_id: x }],
      ['unmark_blueprint_owned', { p_blueprint_id: x }], ['get_active_crew_blueprint_status', {}]]) {
      await h.fails(a.session, name, params, 'CLIENT_UPGRADE_REQUIRED', 'UPGRADE')
    }
    assert.equal((await d.select(a.session, 'user_blueprint_ownership')).error?.sqlstate, '42501')
    assert.deepEqual(await h.counts(a.user), before)
  },

  async 'entries without a player stay reachable and move only on purpose'(d, h) {
    const a = await h.account()
    const [x, y, z] = [await h.blueprint('X'), await h.blueprint('Y'), await h.blueprint('Z')]
    for (const id of [x, y]) await h.ok(a.session, 'set_blueprint_state_v1', await h.set(a.session, 'UNASSIGNED', id, 'OWNED'))
    const first = await h.addPlayer(a.session, 'A-One')
    const second = await h.addPlayer(a.session, 'A-Two')
    const b = await h.account('B-One')
    const red = await h.crew('Red', a, b)
    for (const player of [first, second]) await h.join(a.session, red, player)
    await h.join(b.session, red, b.players[0])

    // Neither a new player nor the crew takes the entries over, in a new session too.
    await d.logout(a.session)
    a.session = await d.login(a.user)
    const unassigned = async () => (await h.state(a.session)).entries.filter(e => e.game_account_id === null)
    assert.deepEqual((await unassigned()).map(e => [e.source_guid, e.state, e.crew_visibility]).sort(),
      [[guids.X, 'OWNED', 'NOT_VISIBLE'], [guids.Y, 'OWNED', 'NOT_VISIBLE']])
    assert.deepEqual((await h.groups(b.session, red, b.players[0])).available, [])

    const move = async (ids, extra = {}) => ({ ...v1, p_operation_id: uuid7(), p_expected_revision: await h.revision(a.session),
      p_from_game_account_id: 'UNASSIGNED', p_to_game_account_id: second, p_blueprint_ids: ids, ...extra })
    const before = await h.counts(a.user)
    for (const [extra, code] of [
      [{ p_to_game_account_id: b.players[0] }, 'LINK_NOT_ALLOWED'],
      [{ p_to_game_account_id: 'UNASSIGNED' }, 'INVALID_INPUT'],
      [{ p_from_game_account_id: first }, 'TARGET_NOT_ALLOWED'],
      [{ p_expected_revision: 0 }, 'REVISION_CONFLICT'],
      [{ p_operation_id: uuid7(-25 * 3600_000) }, 'OPERATION_ID_STALE'],
      [{ p_blueprint_ids: [] }, 'INVALID_INPUT'],
      [{ p_blueprint_ids: [x, x] }, 'INVALID_INPUT'],
      [{ p_blueprint_ids: 'x' }, 'INVALID_INPUT'],
      [{ p_blueprint_ids: Array.from({ length: 2001 }, () => x) }, 'TOO_MANY_ITEMS'],
    ]) await h.fails(a.session, 'move_blueprint_state_v1', await move([x], extra), code)
    const foreign = await h.ok(b.session, 'move_blueprint_state_v1',
      await move([x], { p_expected_revision: await h.revision(b.session), p_to_game_account_id: b.players[0] }))
    assert.equal(foreign.results[0].reason, 'NOT_FOUND', 'another account sees and takes nothing')
    assert.equal((await d.rpc(null, 'move_blueprint_state_v1', await move([x]))).error.sqlstate, '42501')
    assert.deepEqual(await h.counts(a.user), before)

    // The player already has Y: both entries stay, and the rest still moves.
    await h.commit(a.desktop, second, guids.Y)
    const request = await move([x, y, z])
    const answer = await h.ok(a.session, 'move_blueprint_state_v1', request)
    assert.deepEqual(await h.ok(a.session, 'move_blueprint_state_v1', request), answer, 'sent twice, done once')
    assert.deepEqual(Object.fromEntries(answer.results.map(r => [r.blueprint_id, r.effect ?? r.reason])),
      { [x]: 'MOVED', [y]: 'TARGET_STATE_EXISTS', [z]: 'NOT_FOUND' })
    assert.deepEqual(answer.counts, { accepted: 1, no_change: 0, rejected: 2 })
    assert.equal(answer.new_revision, before.revision + 2)
    const state = await h.state(a.session)
    assert.deepEqual(state.entries.filter(e => e.blueprint_id === x).map(e => [e.game_account_id, e.state, e.recording_provenance]),
      [[second, 'OWNED', 'MANUAL']], 'exactly once, with its origin')
    assert.deepEqual((await unassigned()).map(e => e.blueprint_id), [y])
    assert.deepEqual((await h.groups(b.session, red, b.players[0])).available, ['X', 'Y'])
    assert.equal(h.entry(state, first), undefined)

    // A removal at the player is not undone by an assignment.
    await h.ok(a.session, 'set_blueprint_state_v1', await h.set(a.session, second, y, 'REMOVED_BY_USER'))
    assert.equal((await h.ok(a.session, 'move_blueprint_state_v1', await move([y]))).results[0].reason, 'TARGET_STATE_EXISTS')
    await h.revoke(a.session, second)
    await h.fails(a.session, 'move_blueprint_state_v1', await move([y]), 'LINK_REVOKED')
    assert.equal((await unassigned()).length, 1)
  },

  async 'the crew view shows known owners and never vouches for complete holdings'(d, h) {
    const a = await h.account('A-One')
    const b = await h.account('B-One')
    const red = await h.crew('Red', a, b)
    for (const account of [a, b]) await h.join(account.session, red, account.players[0])
    const seen = () => h.groups(b.session, red, b.players[0]) // asserts complete: false
    assert.deepEqual(await seen(), { own: [], available: [], unknown: ['X', 'Y', 'Z'] }, 'empty')
    await h.commit(a.desktop, a.players[0], guids.X)
    assert.deepEqual(await seen(), { own: [], available: ['X'], unknown: ['Y', 'Z'] }, 'partial')
    await h.commit(a.desktop, a.players[0], guids.Y)
    await h.commit(b.desktop, b.players[0], guids.Z)
    assert.deepEqual(await seen(), { own: ['Z'], available: ['X', 'Y'], unknown: [] }, 'every blueprint has a known owner')

    // Without an active catalog the answer names none and still claims nothing.
    await d.sql(`UPDATE public.scmdb_blueprint_datasets SET status = 'SUPERSEDED' WHERE status = 'ACTIVE'`)
    try {
      const view = await h.ok(b.session, 'get_crew_blueprint_view_v1', h.view(red, b.players[0]))
      assert.deepEqual([view.complete, view.catalog], [false, null])
    } finally {
      await d.sql(`UPDATE public.scmdb_blueprint_datasets SET status = 'ACTIVE' WHERE status = 'SUPERSEDED'`)
      await openRelease(d.sql)
    }
    await d.sql('DELETE FROM public.group_members WHERE group_id = $1 AND user_id = $2', [red, b.user.id])
    await h.fails(b.session, 'get_crew_blueprint_view_v1', h.view(red, b.players[0]), 'CREW_ACCESS_DENIED')
  },

  async 'session rules: age, inactivity, end, ban and foreign OAuth client'(d, h) {
    const a = await h.account('A-One')
    const rows = [
      [`created_at = now() - interval '91 days'`, 'AUTH_REQUIRED'],
      [`created_at = now() - interval '89 days', updated_at = now(), refreshed_at = NULL`, null],
      [`refreshed_at = (now() - interval '31 days') AT TIME ZONE 'UTC'`, 'AUTH_REQUIRED'],
      [`refreshed_at = (now() - interval '29 days') AT TIME ZONE 'UTC'`, null],
      [`not_after = now() - interval '1 second'`, 'AUTH_REQUIRED'],
      [`not_after = now() + interval '1 hour'`, null],
    ]
    for (const [change, code] of rows) {
      await d.sql(`UPDATE auth.sessions SET ${change} WHERE user_id = $1`, [a.user.id])
      if (code) await h.fails(a.session, 'get_blueprint_state_v1', v1, code, 'RELOGIN')
      else await h.state(a.session)
    }
    await d.sql(`UPDATE auth.users SET banned_until = now() + interval '1 day' WHERE id = $1`, [a.user.id])
    await h.fails(a.desktop, 'prepare_blueprint_sync_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
    await d.sql('UPDATE auth.users SET banned_until = NULL WHERE id = $1', [a.user.id])
    await h.state(a.session)
    await d.logout(a.session)
    await h.fails(a.session, 'get_blueprint_state_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
  },

  async 'an expired desktop session neither prepares nor commits'(d, h) {
    const a = await h.account('A-One')
    const session = change => d.sql(
      `UPDATE auth.sessions SET ${change} WHERE user_id = $1 AND oauth_client_id IS NOT NULL`, [a.user.id])
    const user = change => d.sql(`UPDATE auth.users SET ${change} WHERE id = $1`, [a.user.id])
    const ends = {
      'older than 90 days': [() => session(`created_at = now() - interval '91 days'`), () => session('created_at = now()')],
      'not renewed for 30 days': [() => session(`refreshed_at = (now() - interval '31 days') AT TIME ZONE 'UTC'`),
        () => session(`refreshed_at = now() AT TIME ZONE 'UTC'`)],
      'end reached': [() => session(`not_after = now() - interval '1 second'`), () => session('not_after = NULL')],
      'account banned': [() => user(`banned_until = now() + interval '1 day'`), () => user('banned_until = NULL')],
    }
    for (const [name, [expire, renew]] of Object.entries(ends)) {
      // Prepared while the session was still valid, so only its end can be the reason.
      const request = acquisition(await h.pin(a.desktop), a.players[0])
      const before = await h.counts(a.user)
      await expire()
      await h.fails(a.desktop, 'prepare_blueprint_sync_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
      await h.fails(a.desktop, 'commit_blueprint_import_v1', request, 'AUTH_REQUIRED', 'RELOGIN')
      assert.deepEqual(await h.counts(a.user), before, `${name}: no booking, no pin issued or used, no answer stored`)
      await renew()
      if (name === 'account banned') await h.ok(a.desktop, 'commit_blueprint_import_v1', request)
    }
  },

  async 'the automatic takeover belongs to the registered desktop client alone'(d, h) {
    const a = await h.account('A-One')
    const refused = async (session, request) => {
      await h.fails(session, 'prepare_blueprint_sync_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
      await h.fails(session, 'commit_blueprint_import_v1', request, 'AUTH_REQUIRED', 'RELOGIN')
    }
    assert.equal((await h.state(a.session)).acquisition_window.status, 'OPEN')
    const foreign = await d.desktop(a.session, { foreign: true })
    const ended = await d.desktop(a.session)
    // Everything is valid except the session: own player, open release, pin of
    // the desktop, and the entry claims WATCHER and GAME_LOG_LIVE.
    const ofEnded = acquisition(await h.pin(ended), a.players[0])
    await h.ok(ended, 'end_desktop_session_v1', v1)
    const request = acquisition(await h.pin(a.desktop), a.players[0])
    const before = await h.counts(a.user)
    for (const session of [a.session, foreign, ended]) {
      await refused(session, request)
      await refused(session, ofEnded)
    }
    assert.deepEqual(await h.counts(a.user), before, 'no booking, no pin issued or used, no answer stored')

    // The same request passes from the desktop, once.
    const answer = await h.ok(a.desktop, 'commit_blueprint_import_v1', request)
    assert.equal(answer.results[0].effect, 'ADDED')
    const booked = await h.counts(a.user)
    assert.deepEqual([booked.states, booked.events, booked.used_pins], [1, 1, 1])
    for (const session of [a.session, foreign, ended]) await refused(session, request)
    assert.deepEqual(await h.ok(a.desktop, 'commit_blueprint_import_v1', request), answer)
    assert.deepEqual(await h.counts(a.user), booked)

    // Changes by hand stay with the web session and keep their own origin.
    const y = await h.blueprint('Y')
    await h.ok(a.session, 'set_blueprint_state_v1', await h.set(a.session, a.players[0], y, 'OWNED'))
    await h.fails(a.desktop, 'set_blueprint_state_v1', await h.set(a.session, a.players[0], y, 'REMOVED_BY_USER'), 'AUTH_REQUIRED')
    assert.deepEqual(await d.sql(`SELECT b.source_guid, s.recording_provenance, s.technical_source
      FROM public.player_blueprint_states s JOIN public.blueprints b ON b.id = s.blueprint_id
      WHERE s.user_id = $1 ORDER BY s.recording_provenance DESC`, [a.user.id]), [
      { source_guid: guids.X, recording_provenance: 'WATCHER', technical_source: 'GAME_LOG_LIVE' },
      { source_guid: guids.Y, recording_provenance: 'MANUAL', technical_source: 'WEB_UI' }])
  },

  async 'the desktop session alone is not enough: player, registration, release, generation and pin'(d, h) {
    const a = await h.account('A-One')
    const b = await h.account('B-One')
    const commit = (request, code, hint) => h.fails(a.desktop, 'commit_blueprint_import_v1', request, code, hint)
    const pin = await h.pin(a.desktop)
    const request = acquisition(pin, a.players[0])
    await commit(acquisition(pin, b.players[0]), 'LINK_NOT_ALLOWED', 'RELOAD')
    await commit(acquisition(await h.pin(b.desktop), a.players[0]), 'PIN_INVALID', 'RELOAD')
    await commit(acquisition('bp1_' + '0'.repeat(32), a.players[0]), 'PIN_INVALID', 'RELOAD')

    const [{ client_id: client }] = await d.sql('DELETE FROM private.blueprint_desktop_client RETURNING client_id')
    try {
      await h.fails(a.desktop, 'prepare_blueprint_sync_v1', v1, 'AUTH_REQUIRED', 'RELOGIN')
      await commit(request, 'AUTH_REQUIRED', 'RELOGIN')
      await h.state(a.session)
    } finally {
      await d.sql('INSERT INTO private.blueprint_desktop_client (client_id) VALUES ($1)', [client])
    }
    await d.sql('SELECT private.blueprint_window_close()')
    try {
      await commit(request, 'ACQUISITION_WINDOW_CLOSED', 'DISCARD')
    } finally {
      await openRelease(d.sql)
    }
    await commit(request, 'SYNC_GENERATION_CHANGED', 'DISCARD')
    for (const { user } of [a, b]) {
      const counts = await h.counts(user)
      assert.deepEqual([counts.states, counts.events, counts.used_pins], [0, 0, 0])
    }
    assert.equal((await h.commit(a.desktop, a.players[0])).results[0].effect, 'ADDED')
    assert.equal((await h.counts(a.user)).states, 1)
  },

  async 'no direct table access and no anonymous call'(d, h) {
    const a = await h.account('A-One')
    const b = await h.account('B-One')
    await h.commit(a.desktop, a.players[0])
    for (const table of ['blueprint_accounts', 'player_blueprint_states', 'blueprint_events', 'blueprint_read_pins',
      'blueprint_operations', 'player_group_memberships']) {
      for (const session of [a.session, b.session]) {
        assert.equal((await d.select(session, table)).error?.sqlstate, '42501', table)
      }
    }
    assert.deepEqual((await d.select(b.session, 'game_accounts')).data.map(r => r.id), b.players, 'only own players')
    for (const [name, params] of [['get_blueprint_state_v1', v1], ['prepare_blueprint_sync_v1', v1],
      ['commit_blueprint_import_v1', acquisition('bp1_' + '0'.repeat(32), a.players[0])],
      ['create_player_v1', { ...v1, p_operation_id: uuid7(), p_handle: 'x' }]]) {
      assert.equal((await d.rpc(null, name, params)).error.sqlstate, '42501', name)
    }
  },
}
