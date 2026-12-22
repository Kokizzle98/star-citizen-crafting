// Behaviour of the RSI profile check, run in PGlite and against the local
// integration stack like blueprint-sync-scenarios.mjs. The public profile is
// always synthetic: a test states what the page shows.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { uuid7 } from './blueprint-sync-fixture.mjs'

const v1 = { p_contract_version: 1 }
const sha256 = text => createHash('sha256').update(text).digest('hex')

export function verificationHelpers(d, h) {
  const caller = (account, request) => ({
    p_user_id: account.user.id, p_session_id: account.session.sessionId, p_request_id: request.request_id })
  const v = {
    /** The operator's switch; tests with a proof turn it on first. */
    since: at => d.sql('UPDATE private.player_verification_settings SET enabled_since = $1::timestamptz', [at]),
    start: (session, player) => h.ok(session, 'start_player_verification_v1', { ...v1, p_game_account_id: player }),
    begin: (account, request) => d.serverRpc('begin_rsi_profile_check_v1', caller(account, request)),
    finish: (account, request, handle, lines, outcome = 'PROFILE') => d.serverRpc('finish_rsi_profile_check_v1', {
      ...caller(account, request), p_outcome: outcome, p_profile_handle: handle, p_line_hashes: lines.map(sha256) }),
    waitForNextAttempt: request => d.sql(
      `UPDATE public.player_verification_requests SET last_attempt_at = NULL WHERE id = $1`, [request.request_id]),
    /** One whole check: the profile shows `handle` with these lines. */
    async check(account, request, handle, lines, outcome) {
      await v.waitForNextAttempt(request)
      const begin = await v.begin(account, request)
      if (begin.error) return begin.error.code
      if (begin.data.result !== 'READ_PROFILE') return begin.data.result
      const { data, error } = await v.finish(account, request, handle, lines, outcome)
      return error ? error.code : data.result
    },
    technical: async (account, request) => assert.equal(await v.check(account, request, null, [], 'UNREADABLE'), 'UNREADABLE'),
    async reviewer(...handles) {
      const account = await h.account(...handles)
      await d.sql('INSERT INTO private.player_verification_reviewers (user_id) VALUES ($1)', [account.user.id])
      return account
    },
    disputes: account => h.ok(account.session, 'get_player_disputes_v1', v1),
    /** Request a code and show it on the profile of the account's first player. */
    async prove(account) {
      const request = await v.start(account.session, account.players[0])
      return v.check(account, request, request.handle, [request.code])
    },
    /** Two accounts use one name; the first one is confirmed. */
    async rivals(handle) {
      const [a, b] = [await h.account(handle), await h.account(handle.toLowerCase())]
      assert.equal(await v.prove(a), 'VERIFIED')
      return { a, b }
    },
    async withResponsePeriod(work) {
      await d.sql(`UPDATE private.player_verification_settings SET response_period = interval '7 days'`)
      try { await work() } finally { await d.sql('UPDATE private.player_verification_settings SET response_period = NULL') }
    },
    row: async player => (await d.sql(`SELECT verification_status AS status, verification_method AS method, is_primary,
      verified_at IS NOT NULL AS dated FROM public.game_accounts WHERE id = $1`, [player]))[0],
    events: player => d.sql(`SELECT channel, reviewer_id FROM public.player_verification_events
      WHERE game_account_id = $1`, [player]),
    request: async request => (await d.sql(`SELECT close_reason, code_hash IS NULL AS erased
      FROM public.player_verification_requests WHERE id = $1`, [request.request_id]))[0],
  }
  return v
}

const unverified = { status: 'UNVERIFIED', method: 'NONE', is_primary: false, dated: false }
const verified = { status: 'VERIFIED', method: 'RSI_PROFILE_VERIFICATION', is_primary: false, dated: true }

export const LONG_ON = '2000-01-01T00:00:00Z'

export const verificationScenarios = {
  async 'switched off, nobody gets confirmed, whoever calls which function'(d, h, v) {
    const [open, manual] = [await h.account('Synth-Off-Open'), await h.account('Synth-Off-Manual')]
    const [ro, rm] = [await v.start(open.session, open.players[0]), await v.start(manual.session, manual.players[0])]
    await v.technical(open, ro)
    await v.technical(manual, rm)
    await h.ok(manual.session, 'request_manual_verification_v1', { ...v1, p_request_id: rm.request_id })
    const reviewer = await v.reviewer()
    const { a: confirmed, b: rival } = await v.rivals('Synth-Off-Rivals')
    const kept = await h.account('Synth-Off-Kept')
    assert.equal(await v.prove(kept), 'VERIFIED')
    assert.equal(await v.prove(rival), 'RECHECK')
    assert.equal(await v.prove(confirmed), 'PROOF_RECORDED')
    await d.sql(`UPDATE public.player_verification_dispute_parties SET informed_at = now() - interval '1 year'
      WHERE game_account_id = $1`, [rival.players[0]])

    const everything = () => d.sql('SELECT id, verification_status, verified_at FROM public.game_accounts ORDER BY id')
    const events = async () => (await d.sql('SELECT count(*)::int AS n FROM public.player_verification_events'))[0].n
    const [rows, count] = [await everything(), await events()]
    const off = 'VERIFICATION_DISABLED'
    try {
      for (const setting of [null, '2999-01-01T00:00:00Z', 'no row']) {
        if (setting === 'no row') await d.sql('DELETE FROM private.player_verification_settings')
        else await v.since(setting)
        const fresh = await h.account(`Synth-Off-New-${String(setting).slice(0, 4).replace(' ', '')}`)
        await h.fails(fresh.session, 'start_player_verification_v1', { ...v1, p_game_account_id: fresh.players[0] }, off, 'NONE')
        await h.fails(open.session, 'request_manual_verification_v1', { ...v1, p_request_id: ro.request_id }, off)
        await v.waitForNextAttempt(ro)
        assert.equal((await v.begin(open, ro)).error.code, off)
        for (const outcome of ['PROFILE', 'UNREADABLE', 'BLOCKED']) {
          assert.equal((await v.finish(open, ro, 'Synth-Off-Open', [ro.code], outcome)).error.code, off)
        }
        await h.fails(reviewer.session, 'list_manual_verifications_v1', v1, off)
        await h.fails(reviewer.session, 'decide_manual_verification_v1', {
          ...v1, p_request_id: rm.request_id, p_profile_handle: 'Synth-Off-Manual', p_line: rm.code }, off)
        // Opening the account page settles disputes: not while it is off.
        if (setting !== 'no row') await d.sql(`UPDATE private.player_verification_settings SET response_period = interval '7 days'`)
        for (const row of await v.disputes(confirmed)) assert.equal(row.respond_until, null)
        // No role reaches the inner functions directly.
        for (const session of [open.session, reviewer.session]) {
          assert.ok((await d.rpc(session, 'verification_set_verified', {})).error)
        }
        assert.deepEqual((await everything()).filter(r => rows.some(o => o.id === r.id)), rows, 'nobody confirmed, nobody devalued')
        assert.equal(await events(), count)

        // Everything that needs no confirmation goes on, and so does protection.
        assert.equal((await h.commit(fresh.desktop, fresh.players[0])).results[0].effect, 'ADDED')
        await h.revoke(fresh.session, fresh.players[0])
        assert.equal((await h.state(kept.session)).players[0].verification_status, 'VERIFIED')
      }
      await h.ok(open.session, 'cancel_player_verification_v1', { ...v1, p_request_id: ro.request_id })
      assert.equal((await v.request(ro)).close_reason, 'CANCELLED')
    } finally {
      await d.sql(`INSERT INTO private.player_verification_settings (enabled_since) VALUES (now())
        ON CONFLICT (singleton) DO UPDATE SET enabled_since = now(), response_period = interval '7 days'`)
    }
    // Switched on again: codes from before are void, periods start again.
    await h.fails(reviewer.session, 'decide_manual_verification_v1', {
      ...v1, p_request_id: rm.request_id, p_profile_handle: 'Synth-Off-Manual', p_line: rm.code }, 'VERIFICATION_CLOSED')
    await d.sql(`UPDATE private.player_verification_settings SET response_period = interval '7 days'`)
    await v.disputes(confirmed)
    assert.equal((await v.row(confirmed.players[0])).status, 'CONFLICT')
    await d.sql('UPDATE private.player_verification_settings SET response_period = NULL')
    await v.since(LONG_ON)
    assert.equal(await v.prove(manual), 'VERIFIED')
  },

  async 'each player has its own code and its own status'(d, h, v) {
    const a = await h.account('Synth-Alpha', 'Synth-Beta')
    const [alpha, beta] = a.players
    const ra = await v.start(a.session, alpha)
    const rb = await v.start(a.session, beta)
    assert.match(ra.code, /^VECTOR-[0-9A-F]{32}$/)
    assert.notEqual(ra.code, rb.code)
    assert.equal(Date.parse(ra.expires_at) - Date.parse(ra.server_time), 15 * 60_000)
    assert.equal((await d.sql(`SELECT count(*)::int AS n FROM public.player_verification_requests r
      WHERE to_jsonb(r)::text LIKE '%' || $1 || '%'`, [ra.code]))[0].n, 0, 'the clear code is not stored')

    assert.equal(await v.check(a, ra, 'Synth-Alpha', [rb.code]), 'CODE_NOT_FOUND', 'swapped codes')
    assert.equal(await v.check(a, ra, 'Synth-Beta', [ra.code]), 'WRONG_PROFILE')
    assert.equal(await v.check(a, ra, 'Synth-Alpha', [`${ra.code}X`]), 'CODE_NOT_FOUND', 'no partial match')
    assert.equal(await v.check(a, ra, 'Synth-Alpha', [ra.code, ra.code]), 'CODE_REPEATED')
    assert.deepEqual(await v.row(alpha), unverified)

    const before = await h.state(a.session)
    assert.equal(await v.check(a, ra, 'synth-alpha', [rb.code, ra.code]), 'VERIFIED', 'an old extra line does not matter')
    assert.deepEqual(await v.row(alpha), verified)
    assert.deepEqual(await v.row(beta), unverified)
    assert.deepEqual(await v.events(alpha), [{ channel: 'AUTOMATIC', reviewer_id: null }])
    assert.deepEqual(await v.request(ra), { close_reason: 'VERIFIED', erased: true })
    const after = await h.state(a.session)
    assert.equal(after.account_revision, before.account_revision)
    assert.deepEqual(after.entries, before.entries)
    assert.equal(after.players.find(p => p.game_account_id === alpha).verification_status, 'VERIFIED')

    assert.equal(await v.check(a, ra, 'Synth-Alpha', [ra.code]), 'VERIFICATION_CLOSED', 'a code works once')
    await h.fails(a.session, 'start_player_verification_v1', { ...v1, p_game_account_id: alpha }, 'ALREADY_VERIFIED')
    assert.equal(await v.check(a, rb, 'Synth-Beta', [rb.code]), 'VERIFIED')
  },

  async 'typing or failing to prove a confirmed name changes nothing'(d, h, v) {
    const { a, b } = await v.rivals('Synth-Typed')
    const claim = await v.start(b.session, b.players[0])
    assert.equal(await v.check(b, claim, 'Synth-Typed', []), 'CODE_NOT_FOUND')
    assert.equal(await v.check(b, claim, null, [], 'UNREADABLE'), 'UNREADABLE')
    await d.sql(`UPDATE public.player_verification_requests SET expires_at = now() WHERE id = $1`, [claim.request_id])
    assert.equal(await v.check(b, claim, 'Synth-Typed', [claim.code]), 'VERIFICATION_EXPIRED')
    assert.deepEqual(await v.row(a.players[0]), verified)
    assert.deepEqual(await v.disputes(a), [])
    // Two unconfirmed entries reserve nothing: the first valid proof counts.
    const [c, e] = [await h.account('Synth-Free'), await h.account('synth-free')]
    assert.equal(await v.prove(e), 'VERIFIED')
    assert.deepEqual(await v.row(c.players[0]), unverified)
  },

  async 'a valid counter-proof suspends both, and exactly one fresh proof decides'(d, h, v) {
    for (const winner of ['holder', 'claimant']) {
      const { a, b } = await v.rivals(`Synth-Decide-${winner}`)
      const before = await h.state(a.session)
      const early = await v.start(b.session, b.players[0])
      assert.equal(await v.check(b, early, `Synth-Decide-${winner}`, [early.code]), 'RECHECK')
      assert.equal(await v.check(b, early, `Synth-Decide-${winner}`, [early.code]), 'VERIFICATION_CLOSED', 'the old proof does not count')
      for (const account of [a, b]) assert.equal((await v.row(account.players[0])).status, 'CONFLICT')
      assert.deepEqual(await v.disputes(a), [{ game_account_id: a.players[0], status: 'RECHECK', respond_until: null }])
      // Holdings, crews and other rights stay where they are.
      const during = await h.state(a.session)
      assert.equal(during.account_revision, before.account_revision)
      assert.deepEqual(during.entries, before.entries)

      const [wins, loses] = winner === 'holder' ? [a, b] : [b, a]
      assert.equal(await v.prove(wins), 'PROOF_RECORDED')
      assert.equal((await v.row(wins.players[0])).status, 'CONFLICT', 'being first is not winning')
      await h.fails(wins.session, 'start_player_verification_v1', { ...v1, p_game_account_id: wins.players[0] }, 'VERIFICATION_CONFLICT')
      // Without an agreed period a missing proof decides nothing, however late.
      await d.sql(`UPDATE public.player_verification_dispute_parties SET informed_at = now() - interval '1 year'
        WHERE game_account_id = $1`, [loses.players[0]])
      assert.equal((await v.disputes(wins))[0].status, 'PROOF_RECORDED')
      await v.withResponsePeriod(async () => assert.deepEqual(await v.disputes(wins), []))
      assert.deepEqual(await v.row(wins.players[0]), verified)
      assert.deepEqual(await v.row(loses.players[0]), unverified)
      assert.equal((await h.state(wins.session)).entries.length, 0, 'nothing was transferred')
      // The same two players do not start over: a second round needs a person.
      assert.equal(await v.prove(loses), 'CLARIFICATION')
    }
  },

  async 'two proofs or none, a technical problem or an uninformed owner need a person'(d, h, v) {
    const both = await v.rivals('Synth-Both')
    assert.equal(await v.prove(both.b), 'RECHECK')
    assert.equal(await v.prove(both.a), 'PROOF_RECORDED')
    assert.equal(await v.prove(both.b), 'CLARIFICATION')
    for (const account of [both.a, both.b]) {
      assert.equal((await v.disputes(account))[0].status, 'CLARIFICATION')
      await h.fails(account.session, 'start_player_verification_v1', { ...v1, p_game_account_id: account.players[0] }, 'VERIFICATION_CONFLICT')
    }
    // The name stays reserved, also for a third account with a valid proof.
    const third = await h.account('Synth-Both')
    assert.equal(await v.prove(third), 'CONFLICT')
    assert.deepEqual(await v.row(third.players[0]), unverified)

    const overdue = account => d.sql(`UPDATE public.player_verification_dispute_parties
      SET informed_at = now() - interval '1 year' WHERE game_account_id = $1`, [account.players[0]])
    const none = await v.rivals('Synth-None')
    assert.equal(await v.prove(none.b), 'RECHECK')
    await v.disputes(none.a)
    await overdue(none.a); await overdue(none.b)
    const hindered = await v.rivals('Synth-Hindered')
    assert.equal(await v.prove(hindered.b), 'RECHECK')
    const failed = await v.start(hindered.a.session, hindered.a.players[0])
    await v.technical(hindered.a, failed)
    assert.equal(await v.prove(hindered.b), 'PROOF_RECORDED')
    await overdue(hindered.a)
    const uninformed = await v.rivals('Synth-Uninformed')
    assert.equal(await v.prove(uninformed.b), 'RECHECK')
    assert.equal(await v.prove(uninformed.b), 'PROOF_RECORDED')
    await v.withResponsePeriod(async () => {
      assert.equal((await v.disputes(none.b))[0].status, 'CLARIFICATION')
      assert.equal((await v.disputes(hindered.b))[0].status, 'CLARIFICATION')
      assert.equal((await v.disputes(uninformed.b))[0].status, 'PROOF_RECORDED', 'the holder has not seen it yet')
      await d.sql(`UPDATE public.player_verification_disputes SET opened_at = now() - interval '1 year' WHERE normalized_handle = 'synth-uninformed'`)
      assert.equal((await v.disputes(uninformed.b))[0].status, 'CLARIFICATION')
    })
    assert.equal((await v.row(uninformed.a.players[0])).status, 'CONFLICT')
  },

  async 'a party that removes its player ends its side; the other still proves again'(d, h, v) {
    const { a, b } = await v.rivals('Synth-Leaves')
    assert.equal(await v.prove(b), 'RECHECK')
    await h.revoke(a.session, a.players[0])
    assert.equal((await v.disputes(b))[0].status, 'RECHECK')
    assert.equal(await v.prove(b), 'VERIFIED')
    const gone = await v.rivals('Synth-Gone')
    assert.equal(await v.prove(gone.b), 'RECHECK')
    for (const account of [gone.a, gone.b]) await h.revoke(account.session, account.players[0])
    assert.equal(await v.prove(await h.account('Synth-Gone')), 'VERIFIED', 'the name is free again')
  },

  async 'a stale confirmation protects the name and can be renewed'(d, h, v) {
    const { a, b } = await v.rivals('Synth-Stale')
    await d.sql(`UPDATE public.game_accounts SET verification_status = 'STALE' WHERE id = $1`, [a.players[0]])
    assert.equal(await v.prove(a), 'VERIFIED')
    await d.sql(`UPDATE public.game_accounts SET verification_status = 'STALE' WHERE id = $1`, [a.players[0]])
    const waiting = await v.start(a.session, a.players[0])
    assert.equal(await v.prove(b), 'RECHECK')
    assert.equal(await v.check(a, waiting, 'Synth-Stale', [waiting.code]), 'RECHECK', 'a code from before does not count')
  },

  async 'sales need the confirmation of exactly the named player'(d, h, v) {
    const { a, b } = await v.rivals('Synth-Seller')
    const second = (await h.ok(a.session, 'create_player_v1', { ...v1, p_operation_id: uuid7(), p_handle: 'Synth-Seller-2' })).game_account_id
    const sale = async (user, player) => {
      try { await d.sql('SELECT private.player_sale_check($1, $2)', [user, player]); return 'ALLOWED' } catch (error) { return error.message.match(/[A-Z]+(_[A-Z]+)+/)[0] }
    }
    assert.equal(await sale(a.user.id, a.players[0]), 'ALLOWED')
    assert.equal(await sale(a.user.id, second), 'PLAYER_VERIFICATION_REQUIRED', 'nothing is inherited')
    assert.equal(await sale(b.user.id, a.players[0]), 'LINK_NOT_ALLOWED')
    assert.equal(await sale(null, a.players[0]), 'LINK_NOT_ALLOWED')
    for (const status of ['UNVERIFIED', 'PENDING', 'STALE', 'CONFLICT']) {
      await d.sql(`UPDATE public.game_accounts SET verification_status = $2 WHERE id = $1`, [a.players[0], status])
      assert.equal(await sale(a.user.id, a.players[0]), 'PLAYER_VERIFICATION_REQUIRED', status)
    }
    await h.revoke(a.session, a.players[0])
    assert.equal(await sale(a.user.id, a.players[0]), 'LINK_REVOKED')
  },

  async 'replacing, cancelling, renaming, revoking and time end a code at once'(d, h, v) {
    const a = await h.account('Synth-One', 'Synth-Two')
    const [one, two] = a.players
    const first = await v.start(a.session, one)
    const second = await v.start(a.session, one)
    assert.deepEqual(await v.request(first), { close_reason: 'REPLACED', erased: true })
    assert.equal(await v.check(a, first, 'Synth-One', [first.code]), 'VERIFICATION_CLOSED')

    // A late answer after cancelling changes nothing.
    assert.equal((await v.begin(a, second)).data.result, 'READ_PROFILE')
    await h.ok(a.session, 'cancel_player_verification_v1', { ...v1, p_request_id: second.request_id })
    assert.equal((await v.finish(a, second, 'Synth-One', [second.code])).error.code, 'VERIFICATION_CLOSED')

    const third = await v.start(a.session, one)
    await d.sql(`UPDATE public.game_accounts SET handle = 'Synth-Renamed', normalized_handle = 'synth-renamed' WHERE id = $1`, [one])
    assert.deepEqual(await v.request(third), { close_reason: 'PLAYER_CHANGED', erased: true })

    const fourth = await v.start(a.session, two)
    assert.equal((await v.begin(a, fourth)).data.result, 'READ_PROFILE')
    await h.revoke(a.session, two)
    assert.equal((await v.finish(a, fourth, 'Synth-Two', [fourth.code])).error.code, 'VERIFICATION_CLOSED')

    const fifth = await v.start(a.session, one)
    await d.sql(`UPDATE public.player_verification_requests SET expires_at = now() WHERE id = $1`, [fifth.request_id])
    assert.equal(await v.check(a, fifth, 'Synth-Renamed', [fifth.code]), 'VERIFICATION_EXPIRED')
    // The next request of anybody erases the check value of expired ones.
    const other = await h.account('Synth-Else')
    await v.start(other.session, other.players[0])
    assert.deepEqual(await v.request(fifth), { close_reason: 'EXPIRED', erased: true })
    assert.deepEqual(await v.row(one), unverified)
  },

  async 'limits and an answer that RSI refuses'(d, h, v) {
    const a = await h.account('Synth-Limit')
    const request = await v.start(a.session, a.players[0])
    assert.equal((await v.begin(a, request)).data.result, 'READ_PROFILE')
    assert.equal((await v.begin(a, request)).error.code, 'RATE_LIMITED', 'two clicks in a row')
    for (let i = 1; i < 10; i++) assert.equal(await v.check(a, request, 'Synth-Limit', []), 'CODE_NOT_FOUND')
    assert.equal(await v.check(a, request, 'Synth-Limit', [request.code]), 'RATE_LIMITED')

    const next = await v.start(a.session, a.players[0])
    try {
      assert.equal(await v.check(a, next, null, [], 'BLOCKED'), 'PAUSED')
      const b = await h.account('Synth-Paused')
      const rb = await v.start(b.session, b.players[0])
      assert.equal(await v.check(b, rb, 'Synth-Paused', [rb.code]), 'PAUSED', 'nobody reads a profile during the pause')
      assert.deepEqual(await v.row(b.players[0]), unverified)
    } finally {
      await d.sql('DELETE FROM private.player_verification_pause')
    }
    for (let i = 0; i < 8; i++) await v.start(a.session, a.players[0])
    await h.fails(a.session, 'start_player_verification_v1', { ...v1, p_game_account_id: a.players[0] }, 'RATE_LIMITED')

    const b = await h.account('ab', 'Synth.Dot')
    for (const player of b.players) {
      await h.fails(b.session, 'start_player_verification_v1', { ...v1, p_game_account_id: player }, 'HANDLE_NOT_CHECKABLE')
    }
  },

  async 'nobody can confirm a player directly'(d, h, v) {
    const a = await h.account('Synth-Direct')
    const b = await h.account('Synth-Foreign')
    const request = await v.start(a.session, a.players[0])
    await h.fails(b.session, 'start_player_verification_v1', { ...v1, p_game_account_id: a.players[0] }, 'LINK_NOT_ALLOWED')
    await h.ok(b.session, 'cancel_player_verification_v1', { ...v1, p_request_id: request.request_id })
    assert.equal((await v.request(request)).close_reason, null, 'a foreign request stays open')
    assert.equal((await v.begin(b, request)).error.code, 'VERIFICATION_CLOSED')

    for (const table of ['player_verification_requests', 'player_verification_events',
      'player_verification_disputes', 'player_verification_dispute_parties']) {
      assert.equal((await d.select(a.session, table)).error.sqlstate, '42501')
    }
    const rights = await d.sql(`SELECT p.proname AS name, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') AS signed_in,
        has_function_privilege('service_role', p.oid, 'EXECUTE') AS server
      FROM pg_proc p WHERE p.proname LIKE '%verification%' OR p.proname LIKE '%rsi_profile_check%'
        OR p.proname IN ('get_player_disputes_v1', 'player_sale_check')`)
    assert.equal(rights.length, 21)
    for (const { name, anon, signed_in: signedIn, server } of rights) {
      const expected = /rsi_profile_check/.test(name) ? [false, false, true] : [false, /_v1$/.test(name), false]
      assert.deepEqual([anon, signedIn, server], expected, name)
    }
    // The web server cannot act for a session that has ended.
    await d.logout(a.session)
    assert.equal((await v.begin(a, request)).error.code, 'AUTH_REQUIRED')
    assert.equal((await v.finish(a, request, 'Synth-Direct', [request.code])).error.code, 'AUTH_REQUIRED')
    assert.deepEqual(await v.row(a.players[0]), unverified)
  },

  async 'the manual exception needs a technical problem and an independent reviewer'(d, h, v) {
    const a = await h.account('Synth-Manual')
    const reviewer = await v.reviewer('Synth-Reviewer')
    const request = await v.start(a.session, a.players[0])
    const ask = { ...v1, p_request_id: request.request_id }
    const decide = (session, handle, line, id = request.request_id) => d.rpc(session, 'decide_manual_verification_v1',
      { ...v1, p_request_id: id, p_profile_handle: handle, p_line: line })

    await h.fails(a.session, 'request_manual_verification_v1', ask, 'MANUAL_CHECK_NOT_AVAILABLE')
    assert.equal((await decide(reviewer.session, 'Synth-Manual', request.code)).error.code, 'VERIFICATION_CLOSED', 'nobody asked')
    await v.technical(a, request)
    await h.ok(a.session, 'request_manual_verification_v1', ask)

    const list = await h.ok(reviewer.session, 'list_manual_verifications_v1', v1)
    const entry = list.find(r => r.request_id === request.request_id)
    assert.deepEqual(Object.keys(entry).sort(), ['expires_at', 'handle', 'request_id'], 'no account and no code')
    await h.fails(a.session, 'list_manual_verifications_v1', v1, 'REVIEWER_REQUIRED')
    assert.equal((await decide(a.session, 'Synth-Manual', request.code)).error.code, 'REVIEWER_REQUIRED')

    // Whoever uses the same name is not independent.
    const involved = await v.reviewer('synth-manual')
    assert.equal((await decide(involved.session, 'Synth-Manual', request.code)).error.code, 'REVIEWER_REQUIRED')
    assert.ok(!(await h.ok(involved.session, 'list_manual_verifications_v1', v1)).some(r => r.request_id === request.request_id))

    assert.equal((await decide(reviewer.session, 'Synth-Other', request.code)).data.result, 'WRONG_PROFILE')
    assert.equal((await decide(reviewer.session, 'Synth-Manual', `${request.code}X`)).data.result, 'CODE_NOT_FOUND')

    // A reviewer never confirms an own player.
    const own = await v.start(reviewer.session, reviewer.players[0])
    await v.technical(reviewer, own)
    await h.ok(reviewer.session, 'request_manual_verification_v1', { ...v1, p_request_id: own.request_id })
    assert.equal((await decide(reviewer.session, 'Synth-Reviewer', own.code, own.request_id)).error.code, 'REVIEWER_REQUIRED')
    assert.ok(!(await h.ok(reviewer.session, 'list_manual_verifications_v1', v1)).some(r => r.request_id === own.request_id))

    // Withdrawn rights end at the next call.
    await d.sql('DELETE FROM private.player_verification_reviewers WHERE user_id = $1', [reviewer.user.id])
    assert.equal((await decide(reviewer.session, 'Synth-Manual', request.code)).error.code, 'REVIEWER_REQUIRED')
    await d.sql('INSERT INTO private.player_verification_reviewers (user_id) VALUES ($1)', [reviewer.user.id])
    assert.equal((await decide(reviewer.session, 'Synth-Manual', request.code)).data.result, 'VERIFIED')
    assert.deepEqual(await v.row(a.players[0]), verified)
    assert.deepEqual(await v.events(a.players[0]), [{ channel: 'MANUAL', reviewer_id: reviewer.user.id }])
  },

  async 'an abort while confirming leaves the player and the code unchanged'(d, h, v) {
    const a = await h.account('Synth-Abort')
    const request = await v.start(a.session, a.players[0])
    await d.sql(`CREATE FUNCTION private.test_verification_abort() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'TEST_ABORT'; END $$`)
    await d.sql(`CREATE TRIGGER test_abort BEFORE INSERT ON public.player_verification_events
      FOR EACH ROW EXECUTE FUNCTION private.test_verification_abort()`)
    try {
      assert.equal(await v.check(a, request, 'Synth-Abort', [request.code]), 'TEST_ABORT')
    } finally {
      await d.sql('DROP TRIGGER test_abort ON public.player_verification_events')
      await d.sql('DROP FUNCTION private.test_verification_abort()')
    }
    assert.deepEqual(await v.row(a.players[0]), unverified)
    assert.equal((await v.request(request)).close_reason, null)
    assert.equal(await v.check(a, request, 'Synth-Abort', [request.code]), 'VERIFIED')
  },
}
