// Local integration test of the crew management: the scenarios of the database
// contract with real sign-ins over HTTP, plus requests at the same time.
// Start: see README.md.

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { uuid7 } from '../../blueprint-sync-fixture.mjs'
import { helpers } from '../../blueprint-sync-scenarios.mjs'
import { crewHelpers, crewScenarios } from '../../crew-management-scenarios.mjs'
import { httpDriver } from '../blueprint-sync/driver.mjs'
import { startStack } from '../blueprint-sync/stack.mjs'

const v1 = { p_contract_version: 1 }
let stack, d, h, c

before(async () => {
  stack = await startStack()
  ;({ d } = httpDriver(stack))
  h = helpers(d)
  c = crewHelpers(d, h)
})
after(() => stack?.stop())

test('same behaviour as the database contract, with real sign-ins', async t => {
  for (const [name, run] of Object.entries(crewScenarios)) await t.test(name, () => run(d, h, c))
})

test('at the same time', async t => {
  const outcome = results => results.map(r => r.data?.result ?? r.error.code).sort()
  const send = (session, name, params) => d.rpc(session, name, { ...v1, p_operation_id: uuid7(), ...params })

  await t.test('accepting and withdrawing end in exactly one state', async () => {
    const seen = new Set()
    for (let i = 0; i < 12; i++) {
      const a = await h.account('A-One')
      const b = await h.account('B-One')
      const group = await c.create(a.session)
      const invite = await c.invite(a, group, b)
      const accept = () => send(b.session, 'respond_crew_invite_v1',
        { p_invite_id: invite, p_accept: true, p_game_account_ids: b.players })
      const revoke = () => send(a.session, 'revoke_crew_invite_v1', { p_invite_id: invite })
      const results = await Promise.all(i % 2 ? [accept(), revoke()] : [revoke(), accept()])
      const stored = await c.stored(group, b)
      const accepted = results.some(r => r.data?.result === 'ACCEPTED')
      assert.deepEqual(outcome(results), accepted ? ['ACCEPTED', 'INVITE_NOT_PENDING'] : ['INVITE_NOT_PENDING', 'REVOKED'])
      assert.deepEqual(stored, accepted ? { role: 'MEMBER', players: 1, invites: 'ACCEPTED' }
        : { role: null, players: 0, invites: 'REVOKED' })
      seen.add(accepted)
    }
    t.diagnostic(`outcomes seen: ${[...seen].map(x => x ? 'accepted' : 'withdrawn').join(', ')}`)
  })

  await t.test('withdrawal wins while the acceptance waits', async () => {
    const a = await h.account('A-One')
    const b = await h.account('B-One')
    const group = await c.create(a.session)
    const invite = await c.invite(a, group, b)
    const change = await stack.transaction(`SELECT 1 FROM public.groups WHERE id = $1 FOR UPDATE;
      UPDATE public.group_invites SET status = 'REVOKED' WHERE id = $2`, [group, invite])
    const waiting = send(b.session, 'respond_crew_invite_v1', { p_invite_id: invite, p_accept: true, p_game_account_ids: b.players })
    await new Promise(r => setTimeout(r, 300))
    await change.end('COMMIT')
    assert.equal((await waiting).error.code, 'INVITE_NOT_PENDING')
    assert.deepEqual(await c.stored(group, b), { role: null, players: 0, invites: 'REVOKED' })
  })

  await t.test('a double click and a lost answer join once', async () => {
    const a = await h.account('A-One')
    const b = await h.account('B-One')
    const group = await c.create(a.session)
    const request = { ...v1, p_operation_id: uuid7(), p_invite_id: await c.invite(a, group, b), p_accept: true, p_game_account_ids: b.players }
    const revision = await h.revision(b.session)
    stack.control.dropNext = 'respond_crew_invite_v1'
    await assert.rejects(d.rpc(b.session, 'respond_crew_invite_v1', request), 'the client gets no answer')
    const results = await Promise.all(Array.from({ length: 5 }, () => h.ok(b.session, 'respond_crew_invite_v1', request)))
    for (const result of results) assert.equal(result.result, 'ACCEPTED')
    assert.equal(await h.revision(b.session), revision + 1)
    assert.equal((await c.audit(group)).filter(x => x === 'INVITE_ACCEPTED').length, 1)
  })

  await t.test('two invitations for the same account: one stays', async () => {
    const a = await h.account('A-One')
    const b = await h.account('B-One')
    const x = await h.account('X-One')
    const group = await c.create(a.session)
    await c.join(a, group, b, b.players[0])
    await c.role(a, group, b, 'ADMIN')
    const params = { p_group_id: group, p_nickname: await c.nickname(x.session) }
    assert.deepEqual(outcome(await Promise.all([a, b].map(s => send(s.session, 'invite_crew_member_v1', params)))),
      ['INVITED', 'INVITE_ALREADY_PENDING'])
  })

  await t.test('an owner always remains', async () => {
    for (let i = 0; i < 6; i++) {
      const a = await h.account('A-One')
      const b = await h.account('B-One')
      const group = await c.create(a.session)
      await c.join(a, group, b, b.players[0])
      const [nameA, nameB] = [await c.nickname(a.session), await c.nickname(b.session)]
      // Handing over while the new owner leaves, then two owners at once.
      await Promise.all([send(a.session, 'transfer_crew_ownership_v1', { p_group_id: group, p_nickname: nameB }),
        send(b.session, 'leave_crew_v1', { p_group_id: group })])
      const owners = async () => (await d.sql(
        `SELECT count(*)::int AS n FROM public.group_members WHERE group_id = $1 AND role = 'OWNER'`, [group]))[0].n
      assert.equal(await owners(), 1)
      await d.sql(`INSERT INTO public.group_members (group_id, user_id, role) VALUES ($1, $2, 'OWNER'), ($1, $3, 'OWNER')
        ON CONFLICT (group_id, user_id) DO UPDATE SET role = 'OWNER'`, [group, a.user.id, b.user.id])
      const both = i % 2
        ? [send(a.session, 'leave_crew_v1', { p_group_id: group }), send(b.session, 'leave_crew_v1', { p_group_id: group })]
        : [send(a.session, 'change_crew_role_v1', { p_group_id: group, p_nickname: nameB, p_role: 'MEMBER' }),
          send(b.session, 'change_crew_role_v1', { p_group_id: group, p_nickname: nameA, p_role: 'MEMBER' })]
      const results = await Promise.all(both)
      assert.equal(results.filter(r => r.data).length, 1, JSON.stringify(outcome(results)))
      assert.equal(await owners(), 1)
    }
  })

  await t.test('two owners leave an archived crew at the same time: one remains', async () => {
    for (let i = 0; i < 6; i++) {
      const a = await h.account('A-One')
      const b = await h.account('B-One')
      const group = await c.create(a.session)
      await c.join(a, group, b, b.players[0])
      await d.sql(`UPDATE public.group_members SET role = 'OWNER' WHERE group_id = $1`, [group])
      await c.archive(group)
      const results = await Promise.all((i % 2 ? [a, b] : [b, a]).map(x => send(x.session, 'leave_crew_v1', { p_group_id: group })))
      assert.deepEqual(outcome(results), ['LAST_OWNER_PROTECTED', 'LEFT'])
      assert.deepEqual((await d.sql('SELECT role FROM public.group_members WHERE group_id = $1', [group])).map(r => r.role), ['OWNER'])
    }
  })

  await t.test('changes of role, player, name and membership do not block each other', async () => {
    const a = await h.account('A-One')
    const b = await h.account('B-One')
    const group = await c.create(a.session)
    await c.join(a, group, b, b.players[0])
    const name = await c.nickname(b.session)
    for (let i = 0; i < 8; i++) {
      const results = await Promise.all([
        send(a.session, 'change_crew_role_v1', { p_group_id: group, p_nickname: name, p_role: i % 2 ? 'MEMBER' : 'ADMIN' }),
        d.rpc(b.session, 'set_player_crew_membership_v1',
          await h.membership(b.session, group, b.players[0], i % 2 ? 'JOIN' : 'LEAVE')),
        send(b.session, 'update_crew_v1', { p_group_id: group, p_name: `Name ${i}` }),
      ])
      for (const r of results) if (r.error) assert.ok(['ADMIN_REQUIRED'].includes(r.error.code), JSON.stringify(r.error))
    }
    const removal = await Promise.all([send(a.session, 'remove_crew_member_v1', { p_group_id: group, p_nickname: name }),
      send(b.session, 'leave_crew_v1', { p_group_id: group })])
    assert.equal(removal.filter(r => r.data).length, 1)
    assert.equal((await c.stored(group, b)).players, 0)
  })

  await t.test('a player revoked in the meantime does not join, and nothing half remains', async () => {
    const a = await h.account('A-One')
    const b = await h.account('B-One', 'B-Two')
    const group = await c.create(a.session)
    const invite = await c.invite(a, group, b)
    const change = await stack.transaction(
      `UPDATE public.game_accounts SET revoked_at = now(), verification_status = 'REVOKED' WHERE id = $1`, [b.players[1]])
    const waiting = send(b.session, 'respond_crew_invite_v1', { p_invite_id: invite, p_accept: true, p_game_account_ids: b.players })
    await new Promise(r => setTimeout(r, 300))
    await change.end('COMMIT')
    assert.equal((await waiting).error.code, 'LINK_REVOKED')
    assert.deepEqual(await c.stored(group, b), { role: null, players: 0, invites: 'PENDING' })
  })
})
