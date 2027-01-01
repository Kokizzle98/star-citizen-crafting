// Behaviour of the crew management, written once and run twice:
//   - tests/crew-management.test.mjs: database functions in PGlite (npm test);
//   - tests/integration/crew-management/run.mjs: real sign-ins over HTTP.
// All accounts, players, crews and blueprints are synthetic.

import assert from 'node:assert/strict'
import { uuid7 } from './blueprint-sync-fixture.mjs'

const v1 = { p_contract_version: 1 }

const byId = pairs => [...pairs].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))

/** The own players of a crew page, each id with its own state. The place in the
 * list says nothing: with the same created_at the database sorts by id. Every
 * entry counts, so a missing, repeated or extra player fails too. */
export function assertOwnPlayers(crew, expected) {
  assert.deepEqual(byId(crew.own_players.map(p => [p.game_account_id, p.joined])), byId(expected))
}

/** `h` are the helpers of blueprint-sync-scenarios.mjs. */
export function crewHelpers(d, h) {
  const c = {
    /** One change with a new operation id. */
    call: (session, name, params = {}) => h.ok(session, name, { ...v1, p_operation_id: uuid7(), ...params }),
    refuse: (session, name, params, code) => h.fails(session, name, { ...v1, p_operation_id: uuid7(), ...params }, code),
    overview: session => h.ok(session, 'get_my_crews_v1', v1),
    crew: (session, group) => h.ok(session, 'get_crew_v1', { ...v1, p_group_id: group }),
    nickname: async session => (await c.overview(session)).nickname,
    create: async (session, name = 'Crew Rot') => (await c.call(session, 'create_crew_v1', { p_name: name })).group_id,
    async invite(from, group, to) {
      await c.call(from.session, 'invite_crew_member_v1', { p_group_id: group, p_nickname: await c.nickname(to.session) })
      return (await c.overview(to.session)).invitations.at(-1).invite_id
    },
    accept: (session, invite, ...players) =>
      c.call(session, 'respond_crew_invite_v1', { p_invite_id: invite, p_accept: true, p_game_account_ids: players }),
    async join(from, group, to, ...players) { return c.accept(to.session, await c.invite(from, group, to), ...players) },
    member: async (session, group, name) => (await c.crew(session, group)).members.find(m => m.nickname === name),
    async role(owner, group, target, role) {
      return c.call(owner.session, 'change_crew_role_v1',
        { p_group_id: group, p_nickname: await c.nickname(target.session), p_role: role })
    },
    /** What is really stored about one account in one crew. */
    stored: async (group, account) => (await d.sql(`SELECT
      (SELECT role FROM public.group_members WHERE group_id = $1 AND user_id = $2) AS role,
      (SELECT count(*)::int FROM public.player_group_memberships WHERE group_id = $1 AND user_id = $2) AS players,
      (SELECT string_agg(status, ',' ORDER BY created_at, id) FROM public.group_invites
        WHERE group_id = $1 AND invited_user_id = $2) AS invites`, [group, account.user.id]))[0],
    audit: async group => (await d.sql(
      'SELECT id, action FROM public.crew_audit_log WHERE group_id = $1 ORDER BY id', [group])).map(r => r.action),
    archive: group => d.sql('UPDATE public.groups SET archived_at = now() WHERE id = $1', [group]),
  }
  return c
}

export const crewScenarios = {
  async 'P1 to P7: invitation, own player, crew change and leaving'(d, h, c) {
    const a = await h.account('A-One', 'A-Two')
    const b = await h.account('B-One')
    const [a1, a2] = a.players
    const [b1] = b.players
    const red = await c.create(a.session, 'Rot')
    await h.join(a.session, red, a1)
    const blue = await c.create(b.session, 'Blau')
    await h.join(b.session, blue, b1)
    await h.commit(a.desktop, a1)

    // P2: an invitation shows the crew and the sender, but opens nothing.
    const invite = await c.invite(a, red, b)
    const [shown] = (await c.overview(b.session)).invitations
    assert.deepEqual([shown.crew_name, shown.invited_by], ['Rot', await c.nickname(a.session)])
    assert.deepEqual(Object.keys(shown).sort(), ['created_at', 'crew_description', 'crew_name', 'invite_id', 'invited_by'])
    await h.fails(b.session, 'get_crew_v1', { ...v1, p_group_id: red }, 'NOT_A_CREW_MEMBER')
    await h.fails(b.session, 'get_crew_blueprint_view_v1', h.view(red, b1), 'CREW_ACCESS_DENIED')
    assert.equal((await d.select(b.session, 'group_members')).data.some(m => m.group_id === red), false)

    const before = await h.revision(b.session)
    assert.equal((await c.accept(b.session, invite, b1)).result, 'ACCEPTED')
    assert.equal(await h.revision(b.session), before + 1)
    assert.deepEqual(await c.stored(red, b), { role: 'MEMBER', players: 1, invites: 'ACCEPTED' })
    const overview = await c.overview(b.session)
    assert.deepEqual(overview.crews.map(x => [x.name, x.active]), [['Blau', true], ['Rot', false]], 'the active crew stays')

    // P3 to P5: available in red only, nothing mixed.
    assert.deepEqual(await h.groups(b.session, red, b1), { own: [], available: ['X'], unknown: ['Y', 'Z'] })
    const view = await h.ok(b.session, 'get_crew_blueprint_view_v1', h.view(red, b1))
    assert.deepEqual(view.blueprints[0].holders,
      [{ nickname: await c.nickname(a.session), handle: 'A-One', confirmed: false }])
    assert.deepEqual(await h.groups(b.session, blue, b1), { own: [], available: [], unknown: ['X', 'Y', 'Z'] })

    // P6: the second player has neither the ownership nor the crew.
    await h.fails(a.session, 'get_crew_blueprint_view_v1', h.view(red, a2), 'CREW_ACCESS_DENIED')
    await d.logout(a.session)
    const again = await d.login(a.user)
    assertOwnPlayers(await c.crew(again, red), [[a1, true], [a2, false]])
    assert.deepEqual((await h.state(again)).entries.map(e => e.game_account_id), [a1])

    // P7: leaving ends the view; blue, the ownership and the player stay.
    await c.call(b.session, 'leave_crew_v1', { p_group_id: red })
    for (const session of [b.session, await d.login(b.user)]) {
      await h.fails(session, 'get_crew_blueprint_view_v1', h.view(red, b1), 'CREW_ACCESS_DENIED')
      await h.fails(session, 'get_crew_v1', { ...v1, p_group_id: red }, 'NOT_A_CREW_MEMBER')
    }
    assert.deepEqual(await c.stored(red, b), { role: null, players: 0, invites: 'ACCEPTED' })
    assert.deepEqual(await h.groups(b.session, blue, b1), { own: [], available: [], unknown: ['X', 'Y', 'Z'] })
    assert.deepEqual(await h.groups(again, red, a1), { own: ['X'], available: [], unknown: ['Y', 'Z'] })
    assert.deepEqual(await c.audit(red), ['CREW_CREATED', 'MEMBER_INVITED', 'INVITE_ACCEPTED', 'MEMBER_LEFT'])
  },

  async 'a new account sets a nickname once and starts its first crew'(d, h, c) {
    const taken = await h.account()
    const user = await d.createUser(`fresh_${uuid7().slice(-6)}`)
    await d.sql('DELETE FROM public.profiles WHERE id = $1', [user.id])
    const session = await d.login(user)
    assert.equal(await c.nickname(session), null)
    await c.refuse(session, 'create_crew_v1', { p_name: 'Rot' }, 'NICKNAME_REQUIRED')
    for (const bad of ['ab', 'with space', 'x'.repeat(25), 7, null]) {
      await c.refuse(session, 'set_my_nickname_v1', { p_nickname: bad }, 'INVALID_NICKNAME')
    }
    await c.refuse(session, 'set_my_nickname_v1',
      { p_nickname: (await c.nickname(taken.session)).toUpperCase() }, 'NICKNAME_TAKEN')
    const nickname = `new_${uuid7().slice(-6)}`
    await c.call(session, 'set_my_nickname_v1', { p_nickname: ` ${nickname} ` })
    await c.refuse(session, 'set_my_nickname_v1', { p_nickname: `${nickname}2` }, 'NICKNAME_ALREADY_SET')

    // First accepted crew becomes active; no player is no obstacle for the crew itself.
    const invite = await c.invite(taken, await c.create(taken.session, 'Erste'), { session })
    await c.refuse(session, 'respond_crew_invite_v1', { p_invite_id: invite, p_accept: true, p_game_account_ids: [] }, 'PLAYER_REQUIRED')
    assert.equal((await c.overview(session)).invitations.length, 1, 'the invitation is kept')
    const player = await h.addPlayer(session, 'Fresh-One')
    await c.accept(session, invite, player)
    assert.deepEqual((await c.overview(session)).crews.map(x => [x.name, x.active, x.players]), [['Erste', true, ['Fresh-One']]])
  },

  async 'the owner decides about own players; administration works without one'(d, h, c) {
    const a = await h.account('A-One', 'A-Two')
    const group = await c.create(a.session)
    const crew = await c.crew(a.session, group)
    assert.deepEqual([crew.role, crew.active], ['OWNER', true])
    assertOwnPlayers(crew, a.players.map(id => [id, false]))
    await h.fails(a.session, 'get_crew_blueprint_view_v1', h.view(group, a.players[0]), 'CREW_ACCESS_DENIED')
    await c.call(a.session, 'update_crew_v1', { p_group_id: group, p_name: ' Neu ', p_description: ' Zeile 1\nZeile 2 ' })
    const changed = await c.crew(a.session, group)
    assert.deepEqual([changed.name, changed.description], ['Neu', 'Zeile 1\nZeile 2'])
    for (const [name, code] of [['ab', 'INVALID_CREW_NAME'], ['x'.repeat(61), 'INVALID_CREW_NAME'], [null, 'INVALID_CREW_NAME']]) {
      await c.refuse(a.session, 'create_crew_v1', { p_name: name }, code)
      await c.refuse(a.session, 'update_crew_v1', { p_group_id: group, p_name: name }, code)
    }
    await c.refuse(a.session, 'update_crew_v1', { p_group_id: group, p_name: 'Neu', p_description: 'x'.repeat(501) }, 'DESCRIPTION_TOO_LONG')
    assert.equal((await c.crew(a.session, group)).name, 'Neu')
  },

  async 'who can be invited, and what an invitation shows'(d, h, c) {
    const a = await h.account('A-One')
    const b = await h.account('B-One')
    const other = await h.account('C-One')
    const group = await c.create(a.session)
    const invitation = async nickname => ({ p_group_id: group, p_nickname: nickname })
    const nameB = await c.nickname(b.session)
    await c.refuse(a.session, 'invite_crew_member_v1', await invitation('nobody_here'), 'PROFILE_NOT_FOUND')
    await c.refuse(a.session, 'invite_crew_member_v1', await invitation('B-One'), 'PROFILE_NOT_FOUND')
    await c.refuse(a.session, 'invite_crew_member_v1', await invitation(nameB.slice(0, -1) + '%'), 'PROFILE_NOT_FOUND')
    await c.refuse(a.session, 'invite_crew_member_v1', await invitation(await c.nickname(a.session)), 'CANNOT_INVITE_SELF')
    await c.refuse(other.session, 'invite_crew_member_v1', await invitation(nameB), 'NOT_A_CREW_MEMBER')

    const first = await c.invite(a, group, b)
    await c.refuse(a.session, 'invite_crew_member_v1', await invitation(nameB.toUpperCase()), 'INVITE_ALREADY_PENDING')
    assert.deepEqual((await c.crew(a.session, group)).invitations.map(i => [i.invite_id, i.nickname]), [[first, nameB]])
    assert.deepEqual((await c.overview(other.session)).invitations, [], 'only own invitations')

    // Wrong recipient, sender as recipient, foreign crew: one answer.
    const answer = { p_invite_id: first, p_accept: true }
    await c.refuse(other.session, 'respond_crew_invite_v1', { ...answer, p_game_account_ids: other.players }, 'INVITE_NOT_PENDING')
    await c.refuse(a.session, 'respond_crew_invite_v1', { ...answer, p_game_account_ids: a.players }, 'INVITE_NOT_PENDING')
    await c.refuse(other.session, 'revoke_crew_invite_v1', { p_invite_id: first }, 'INVITE_NOT_PENDING')
    await c.refuse(b.session, 'revoke_crew_invite_v1', { p_invite_id: first }, 'INVITE_NOT_PENDING')

    // Declined, invited again, withdrawn, invited again, accepted.
    await c.call(b.session, 'respond_crew_invite_v1', { p_invite_id: first, p_accept: false })
    await c.refuse(b.session, 'respond_crew_invite_v1', { ...answer, p_game_account_ids: b.players }, 'INVITE_NOT_PENDING')
    const second = await c.invite(a, group, b)
    await c.call(a.session, 'revoke_crew_invite_v1', { p_invite_id: second })
    assert.deepEqual((await c.overview(b.session)).invitations, [])
    await c.refuse(b.session, 'respond_crew_invite_v1', { p_invite_id: second, p_accept: true, p_game_account_ids: b.players }, 'INVITE_NOT_PENDING')
    await c.refuse(a.session, 'revoke_crew_invite_v1', { p_invite_id: second }, 'INVITE_NOT_PENDING')
    await c.join(a, group, b, b.players[0])
    assert.deepEqual(await c.stored(group, b), { role: 'MEMBER', players: 1, invites: 'DECLINED,REVOKED,ACCEPTED' })
    await c.refuse(a.session, 'invite_crew_member_v1', await invitation(nameB), 'ALREADY_A_CREW_MEMBER')

    const text = JSON.stringify([await c.crew(b.session, group), await c.overview(b.session)])
    for (const secret of [a.user.id, a.players[0], b.user.id]) assert.equal(text.includes(secret), false, 'no internal id')
    assert.equal((await c.crew(b.session, group)).invitations, null, 'a member sees no invitations')
  },

  async 'accepting is all or nothing'(d, h, c) {
    const a = await h.account('A-One')
    const b = await h.account('B-One', 'B-Two', 'B-Three')
    const group = await c.create(a.session)
    const invite = await c.invite(a, group, b)
    await h.revoke(b.session, b.players[2])
    const untouched = { role: null, players: 0, invites: 'PENDING' }
    for (const [players, code] of [
      [[b.players[0], a.players[0]], 'LINK_NOT_ALLOWED'], [[b.players[0], b.players[2]], 'LINK_REVOKED'],
      [[b.players[0], 'x'], 'INVALID_INPUT'], ['x', 'INVALID_INPUT'], [null, 'PLAYER_REQUIRED'],
    ]) {
      const revision = await h.revision(b.session)
      await c.refuse(b.session, 'respond_crew_invite_v1', { p_invite_id: invite, p_accept: true, p_game_account_ids: players }, code)
      assert.deepEqual(await c.stored(group, b), untouched, code)
      assert.equal(await h.revision(b.session), revision)
    }

    // Double click or lost answer: the same request gives the same answer.
    const request = { ...v1, p_operation_id: uuid7(), p_invite_id: invite, p_accept: true, p_game_account_ids: b.players.slice(0, 2) }
    const revision = await h.revision(b.session)
    const first = await h.ok(b.session, 'respond_crew_invite_v1', request)
    assert.deepEqual(await h.ok(b.session, 'respond_crew_invite_v1', request), first)
    assert.equal(await h.revision(b.session), revision + 1)
    assert.deepEqual(await c.stored(group, b), { role: 'MEMBER', players: 2, invites: 'ACCEPTED' })
    await h.fails(b.session, 'respond_crew_invite_v1', { ...request, p_accept: false }, 'IDEMPOTENCY_CONFLICT')
    await c.refuse(b.session, 'respond_crew_invite_v1', { p_invite_id: invite, p_accept: true, p_game_account_ids: [b.players[0]] }, 'INVITE_NOT_PENDING')
  },

  async 'taking out one player keeps the account and its other players'(d, h, c) {
    const a = await h.account('A-One')
    const b = await h.account('B-One', 'B-Two')
    const [b1, b2] = b.players
    const group = await c.create(a.session)
    await h.join(a.session, group, a.players[0])
    await h.commit(a.desktop, a.players[0])
    await c.join(a, group, b, b1, b2)
    await h.commit(b.desktop, b1)

    const leave = async player =>
      h.ok(b.session, 'set_player_crew_membership_v1', await h.membership(b.session, group, player, 'LEAVE'))
    await leave(b1)
    await h.fails(b.session, 'get_crew_blueprint_view_v1', h.view(group, b1), 'CREW_ACCESS_DENIED')
    assert.deepEqual((await h.groups(b.session, group, b2)).available, ['X'], 'the other player still sees the crew')
    await leave(b2)
    assert.deepEqual(await c.stored(group, b), { role: 'MEMBER', players: 0, invites: 'ACCEPTED' })
    for (const player of [b1, b2]) await h.fails(b.session, 'get_crew_blueprint_view_v1', h.view(group, player), 'CREW_ACCESS_DENIED')
    assert.equal((await c.crew(b.session, group)).members.length, 2, 'the administration page stays')
    assert.equal(h.entry(await h.state(b.session), b1).state, 'OWNED')

    // Leaving with the account and coming back revives no player.
    await h.ok(b.session, 'set_player_crew_membership_v1', await h.membership(b.session, group, b1, 'JOIN'))
    await c.call(b.session, 'leave_crew_v1', { p_group_id: group })
    await c.join(a, group, b, b2)
    assertOwnPlayers(await c.crew(b.session, group), [[b1, false], [b2, true]])
    // No player of somebody else, for any role.
    await h.fails(a.session, 'set_player_crew_membership_v1', await h.membership(a.session, group, b1, 'JOIN'), 'LINK_NOT_ALLOWED')
    await h.fails(a.session, 'set_player_crew_membership_v1', await h.membership(a.session, group, b2, 'LEAVE'), 'PLAYER_NOT_IN_CREW')
  },

  async 'players created at the same moment keep their own crew state'(d, h, c) {
    const a = await h.account('A-One')
    const b = await h.account('B-One', 'B-Two')
    await d.sql('UPDATE public.game_accounts SET created_at = now() WHERE user_id = $1', [b.user.id])
    const [first, second] = [...b.players].sort()
    const group = await c.create(a.session)
    // Once the player the list shows first stays out, once the other one.
    for (const [out, back] of [[first, second], [second, first]]) {
      await c.join(a, group, b, out, back)
      await c.call(b.session, 'leave_crew_v1', { p_group_id: group })
      await c.join(a, group, b, back)
      const crew = await c.crew(b.session, group)
      assert.deepEqual(crew.own_players.map(p => p.game_account_id), [first, second], 'the same moment: sorted by id')
      const right = [[out, false], [back, true]]
      assertOwnPlayers(crew, right)
      // The comparison itself: swapped, missing, repeated and extra players fail.
      const [p1, p2] = crew.own_players
      for (const [name, own_players] of Object.entries({
        swapped: [{ ...p1, joined: p2.joined }, { ...p2, joined: p1.joined }],
        missing: [p1], repeated: [p1, p1], 'repeated as well': [p1, p2, p2],
        extra: [p1, p2, { ...p2, game_account_id: a.players[0] }],
      })) assert.throws(() => assertOwnPlayers({ own_players }, right), { code: 'ERR_ASSERTION' }, name)
      assertOwnPlayers({ own_players: [p2, p1] }, right)
      await c.call(b.session, 'leave_crew_v1', { p_group_id: group })
    }
  },

  async 'role matrix'(d, h, c) {
    const [owner, admin, admin2, member, member2, outsider] =
      [await h.account('O-1'), await h.account('Ad-1'), await h.account('Ad-2'), await h.account('M-1'), await h.account('M-2'), await h.account('X-1')]
    const group = await c.create(owner.session)
    for (const x of [admin, admin2, member, member2]) await c.join(owner, group, x, x.players[0])
    await c.role(owner, group, admin, 'ADMIN')
    await c.role(owner, group, admin2, 'ADMIN')
    const name = new Map()
    for (const x of [owner, admin, admin2, member, member2, outsider]) name.set(x, await c.nickname(x.session))
    const on = (target, extra = {}) => ({ p_group_id: group, p_nickname: name.get(target), ...extra })
    const pending = await c.invite(owner, group, outsider)

    // MEMBER: nothing but the own players and leaving.
    for (const [rpc, params] of [
      ['update_crew_v1', { p_group_id: group, p_name: 'Fremd' }], ['invite_crew_member_v1', on(outsider)],
      ['revoke_crew_invite_v1', { p_invite_id: pending }], ['change_crew_role_v1', on(member2, { p_role: 'ADMIN' })],
      ['change_crew_role_v1', on(member, { p_role: 'ADMIN' })], ['remove_crew_member_v1', on(member2)],
    ]) await c.refuse(member.session, rpc, params, 'ADMIN_REQUIRED')
    await c.refuse(member.session, 'transfer_crew_ownership_v1', on(member), 'OWNER_REQUIRED')

    // Somebody outside learns nothing.
    for (const [rpc, params] of [['update_crew_v1', { p_group_id: group, p_name: 'Fremd' }], ['remove_crew_member_v1', on(member)],
      ['change_crew_role_v1', on(member, { p_role: 'ADMIN' })], ['transfer_crew_ownership_v1', on(outsider)], ['leave_crew_v1', { p_group_id: group }]]) {
      await c.refuse(outsider.session, rpc, params, 'NOT_A_CREW_MEMBER')
      await c.refuse(outsider.session, rpc, { ...params, p_group_id: crypto.randomUUID() }, 'NOT_A_CREW_MEMBER')
    }

    // ADMIN: MEMBER <-> ADMIN, removes only MEMBER, never touches an owner.
    await c.role(admin, group, member, 'ADMIN')
    await c.role(admin, group, member, 'MEMBER')
    assert.equal((await c.role(admin, group, member, 'MEMBER')).result, 'NO_CHANGE')
    await c.refuse(admin.session, 'change_crew_role_v1', on(owner, { p_role: 'MEMBER' }), 'TARGET_IS_OWNER')
    await c.refuse(admin.session, 'change_crew_role_v1', on(admin, { p_role: 'MEMBER' }), 'SELF_ROLE_CHANGE_FORBIDDEN')
    await c.refuse(admin.session, 'change_crew_role_v1', on(member, { p_role: 'OWNER' }), 'INVALID_ROLE')
    await c.refuse(admin.session, 'remove_crew_member_v1', on(owner), 'TARGET_IS_OWNER')
    await c.refuse(admin.session, 'remove_crew_member_v1', on(admin2), 'OWNER_REQUIRED')
    await c.refuse(admin.session, 'remove_crew_member_v1', on(admin), 'USE_LEAVE_CREW')
    await c.refuse(admin.session, 'remove_crew_member_v1', on(outsider), 'TARGET_NOT_MEMBER')
    await c.refuse(admin.session, 'transfer_crew_ownership_v1', on(admin), 'OWNER_REQUIRED')
    await c.call(admin.session, 'update_crew_v1', { p_group_id: group, p_name: 'Vom Admin' })
    await c.call(admin.session, 'revoke_crew_invite_v1', { p_invite_id: pending })

    // Removing has the size of leaving: account and players, only this crew.
    const elsewhere = await c.create(member.session, 'Woanders')
    await h.join(member.session, elsewhere, member.players[0])
    await d.rpc(member.session, 'set_active_group', { p_group_id: group })
    const revision = await h.revision(member.session)
    await c.call(admin.session, 'remove_crew_member_v1', on(member))
    assert.deepEqual(await c.stored(group, member), { role: null, players: 0, invites: 'ACCEPTED' })
    assert.equal(await h.revision(member.session), revision + 1, 'an older page of the member is refused')
    assert.deepEqual((await c.overview(member.session)).crews.map(x => [x.name, x.active, x.players]), [['Woanders', true, ['M-1']]])
    await c.join(admin, group, member, member.players[0])

    // The rights of a demoted admin end at once.
    await c.role(owner, group, admin, 'MEMBER')
    await c.refuse(admin.session, 'remove_crew_member_v1', on(member), 'ADMIN_REQUIRED')
    await c.call(owner.session, 'remove_crew_member_v1', on(admin2))

    // The last owner stays until the crew is handed over.
    await c.refuse(owner.session, 'leave_crew_v1', { p_group_id: group }, 'LAST_OWNER_PROTECTED')
    await c.refuse(owner.session, 'change_crew_role_v1', on(owner, { p_role: 'MEMBER' }), 'SELF_ROLE_CHANGE_FORBIDDEN')
    await c.refuse(owner.session, 'transfer_crew_ownership_v1', on(owner), 'TARGET_ALREADY_OWNER')
    await c.refuse(owner.session, 'transfer_crew_ownership_v1', on(outsider), 'TARGET_NOT_MEMBER')
    await c.call(owner.session, 'transfer_crew_ownership_v1', on(member))
    assert.deepEqual((await c.crew(member.session, group)).members.map(m => [m.nickname, m.role]).slice(0, 2),
      [[name.get(member), 'OWNER'], [name.get(owner), 'ADMIN']])
    await c.refuse(owner.session, 'transfer_crew_ownership_v1', on(owner), 'OWNER_REQUIRED')
    await c.call(owner.session, 'leave_crew_v1', { p_group_id: group })
    await c.refuse(member.session, 'leave_crew_v1', { p_group_id: group }, 'LAST_OWNER_PROTECTED')
  },

  async 'an archived crew is closed for everything but leaving'(d, h, c) {
    const a = await h.account('A-One')
    const b = await h.account('B-One')
    const x = await h.account('X-One')
    const group = await c.create(a.session)
    await h.join(a.session, group, a.players[0])
    await c.join(a, group, b, b.players[0])
    const invite = await c.invite(a, group, x)
    await c.archive(group)
    const nickname = await c.nickname(b.session)
    for (const [rpc, params] of [
      ['update_crew_v1', { p_name: 'Neu' }], ['invite_crew_member_v1', { p_nickname: nickname }],
      ['change_crew_role_v1', { p_nickname: nickname, p_role: 'ADMIN' }], ['remove_crew_member_v1', { p_nickname: nickname }],
      ['transfer_crew_ownership_v1', { p_nickname: nickname }],
    ]) await c.refuse(a.session, rpc, { p_group_id: group, ...params }, 'CREW_ARCHIVED')
    await c.refuse(a.session, 'revoke_crew_invite_v1', { p_invite_id: invite }, 'CREW_ARCHIVED')
    await c.refuse(x.session, 'respond_crew_invite_v1', { p_invite_id: invite, p_accept: true, p_game_account_ids: x.players }, 'CREW_ARCHIVED')
    await h.fails(a.session, 'get_crew_v1', { ...v1, p_group_id: group }, 'CREW_ARCHIVED')
    await h.fails(a.session, 'get_crew_blueprint_view_v1', h.view(group, a.players[0]), 'CREW_ACCESS_DENIED')
    await h.fails(a.session, 'set_player_crew_membership_v1', await h.membership(a.session, group, a.players[0], 'JOIN'), 'NOT_A_CREW_MEMBER')
    assert.deepEqual([(await c.overview(a.session)).crews, (await c.overview(x.session)).invitations], [[], []])
    assert.equal((await c.call(x.session, 'respond_crew_invite_v1', { p_invite_id: invite, p_accept: false })).result, 'DECLINED')
  },

  async 'a member leaves an archived crew; the last owner, other crews and holdings stay'(d, h, c) {
    const a = await h.account('A-One')
    const b = await h.account('B-One', 'B-Two')
    const [b1, b2] = b.players
    const old = await c.create(a.session, 'Alt')
    await h.join(a.session, old, a.players[0])
    await c.join(a, old, b, b1, b2)
    const second = await c.create(b.session, 'Zweite')
    await h.join(b.session, second, b1)
    await h.commit(b.desktop, b1)
    const archived = async session => (await h.ok(session, 'get_my_archived_crews_v1', v1)).crews
    const active = async () => (await d.sql('SELECT active_group_id AS id FROM public.user_settings WHERE user_id = $1', [b.user.id]))[0].id
    assert.deepEqual(await archived(b.session), [])
    await c.archive(old)
    const [{ players: handles, ...shown }, ...more] = await archived(b.session)
    assert.deepEqual([shown, more], [{ group_id: old, name: 'Alt', role: 'MEMBER', last_owner: false }, []])
    assert.deepEqual([...handles].sort(), ['B-One', 'B-Two'], 'this answer has names only, in no promised order')
    assert.deepEqual((await archived(a.session)).map(x => [x.role, x.last_owner]), [['OWNER', true]])
    assert.deepEqual(await c.stored(old, b), { role: 'MEMBER', players: 2, invites: 'ACCEPTED' }, 'nobody leaves by archiving')

    await c.refuse(a.session, 'leave_crew_v1', { p_group_id: old }, 'LAST_OWNER_PROTECTED')
    const outsider = await h.account('X-One')
    await c.refuse(outsider.session, 'leave_crew_v1', { p_group_id: old }, 'NOT_A_CREW_MEMBER')
    assert.equal(await active(), second)
    const before = await h.state(b.session)
    const request = { ...v1, p_operation_id: uuid7(), p_group_id: old }
    const left = await h.ok(b.session, 'leave_crew_v1', request)
    assert.equal(left.result, 'LEFT')
    assert.deepEqual(await h.ok(b.session, 'leave_crew_v1', request), left, 'the same request again')
    for (const session of [b.session, await d.login(b.user)]) {
      assert.deepEqual(await archived(session), [])
      await c.refuse(session, 'leave_crew_v1', { p_group_id: old }, 'NOT_A_CREW_MEMBER')
      await h.fails(session, 'get_crew_v1', { ...v1, p_group_id: old }, 'NOT_A_CREW_MEMBER')
      assert.equal((await d.select(session, 'groups')).data.some(g => g.id === old), false)
    }
    assert.deepEqual(await c.stored(old, b), { role: null, players: 0, invites: 'ACCEPTED' })
    assert.deepEqual(await c.stored(second, b), { role: 'OWNER', players: 1, invites: null })
    const after = await h.state(b.session)
    assert.deepEqual([after.entries, after.players, after.account_revision], [before.entries, before.players, before.account_revision + 1])
    assert.equal(await active(), second)
    assert.equal((await c.stored(old, a)).role, 'OWNER')
    assert.equal((await c.audit(old)).at(-1), 'MEMBER_LEFT')
  },

  async 'leaving an archived crew touches only an active crew that is lost'(d, h, c) {
    const a = await h.account('A-One')
    const b = await h.account('B-One')
    const choose = group => d.sql(`INSERT INTO public.user_settings (user_id, active_group_id) VALUES ($1, $2)
      ON CONFLICT (user_id) DO UPDATE SET active_group_id = EXCLUDED.active_group_id`, [b.user.id, group])
    const active = async () => (await d.sql('SELECT active_group_id AS id FROM public.user_settings WHERE user_id = $1', [b.user.id]))[0].id
    const other = await c.create(b.session, 'Andere')
    const crews = []
    for (const name of ['Eins', 'Zwei', 'Drei']) {
      const group = await c.create(a.session, name)
      await c.join(a, group, b, b.players[0])
      await c.archive(group)
      crews.push(group)
    }
    await choose(null)
    await c.call(b.session, 'leave_crew_v1', { p_group_id: crews[0] })
    assert.equal(await active(), null, 'no choice was made for the user')
    await choose(crews[1])
    await c.call(b.session, 'leave_crew_v1', { p_group_id: crews[1] })
    assert.equal(await active(), other, 'the lost one is replaced')
    await c.archive(other)
    await choose(crews[2])
    await c.call(b.session, 'leave_crew_v1', { p_group_id: crews[2] })
    assert.equal(await active(), null, 'or emptied')
  },

  async 'no session, an ended session and malformed requests'(d, h, c) {
    const a = await h.account('A-One')
    const group = await c.create(a.session)
    await h.fails(a.session, 'get_my_crews_v1', { p_contract_version: 2 }, 'CLIENT_UPGRADE_REQUIRED')
    await c.refuse(a.session, 'leave_crew_v1', { p_group_id: 'x' }, 'INVALID_INPUT')
    await h.fails(a.session, 'leave_crew_v1', { ...v1, p_operation_id: uuid7(-25 * 3_600_000), p_group_id: group }, 'OPERATION_ID_STALE')
    await d.logout(a.session)
    for (const [rpc, params] of [['get_my_crews_v1', v1], ['get_crew_v1', { ...v1, p_group_id: group }],
      ['create_crew_v1', { ...v1, p_operation_id: uuid7(), p_name: 'Rot' }]]) await h.fails(a.session, rpc, params, 'AUTH_REQUIRED')
    const { error } = await d.rpc(null, 'get_my_crews_v1', v1)
    assert.ok(error)
  },
}
