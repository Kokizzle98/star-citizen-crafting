import assert from 'node:assert/strict'
import test from 'node:test'
import { loadLibModule, readText } from './fabricator-fixture.mjs'

// The one recommendation of the overview: order, reasons, targets. Synthetic players.

const { nextStep } = await loadLibModule('lib/overview/next-step')
const { newBookings, settledFinds, settleFinds, NEWS_MS } = await loadLibModule('lib/overview/finds')
const { placeOfBlueprint } = await loadLibModule('lib/fabricator/fabricator-link')

const A = '00000000-0000-4000-8000-00000000000a'
const B = '00000000-0000-4000-8000-00000000000b'
const MONDE = 'f43c9684-1a3a-4783-9469-4a61fe0ccc98'
const players = [{ id: A, handle: 'A-One', verified: false }, { id: B, handle: 'B-Two', verified: true }]
const quiet = { players, view: A, drafts: [], game: null, finds: [], invitations: 0, crew: { name: 'Orbit', joined: true } }
const draft = player => ({ player, text: 'Titanium, 13 SCU', pending: false, failed: false })
const monde = { key: 'k1', guid: MONDE, name: 'Monde Legs Delta Camo', recipe: true }

test('the order: entry, block, other player, find, task, normal way in', () => {
  const all = { ...quiet, drafts: [draft(A)], game: B, finds: [monde], invitations: 1 }
  const kinds = [all, { ...all, drafts: [] }, { ...all, drafts: [], game: null }, { ...all, drafts: [], game: null, finds: [] }, quiet]
    .map(facts => nextStep(facts).kind)
  assert.deepEqual(kinds, ['draft', 'game', 'find', 'task', 'start'])
  assert.equal(nextStep({ ...all, view: null }).kind, 'draft')
  assert.equal(nextStep({ ...all, view: null, drafts: [] }).key, 'blocked:choice')
  assert.equal(nextStep({ ...all, players: [], view: null }).key, 'blocked:none')
  assert.equal(nextStep({ ...all, players: null, view: null }).key, 'blocked:read')
})

test('a draft names its own player and goes back to that one on purpose', () => {
  const step = nextStep({ ...quiet, view: B, drafts: [draft(A)] })
  assert.equal(step.title, 'Entwurf für A-One pausiert')
  assert.match(step.body, /Titanium, 13 SCU.*Beim Speichern prüft VECTOR die Rechte erneut/)
  assert.deepEqual(step.action, { label: 'Entwurf ansehen', player: A, path: '/vector/inventory' })
  assert.equal(nextStep({ ...quiet, drafts: [draft(B), draft(A)] }).draftOf, A, 'the shown player first')
  assert.equal(nextStep({ ...quiet, drafts: [draft('gone')] }).kind, 'start', 'nothing of a removed player')
  assert.equal(nextStep({ ...quiet, drafts: [{ ...draft(A), pending: true }] }).kind, 'start', 'on its way: nothing to do')
})

test('a find leads to exactly its recipe; several share one way in; no amounts are claimed', () => {
  const one = nextStep({ ...quiet, finds: [monde] })
  assert.equal(one.action.href, `/vector/fabricator?player=${A}&blueprint=${MONDE}`)
  assert.doesNotMatch(one.body + one.title, /gerade|SCU|\d/)
  assert.match(nextStep({ ...quiet, finds: [{ ...monde, recipe: false }] }).action.href, /^\/vector\/blueprints\?/)
  const many = nextStep({ ...quiet, finds: [monde, { ...monde, key: 'k2' }] })
  assert.equal(many.title, '2 neue Blueprints')
  assert.match(many.action.href, /^\/vector\/blueprints\?/)
  assert.notEqual(one.key, many.key)
  assert.equal(nextStep({ ...quiet, crew: null, finds: [monde] }).kind, 'find', 'also without a crew')
})

test('without anything special: the crew only for a player in it, otherwise the own inventory', () => {
  assert.match(nextStep(quiet).action.href, /^\/vector\/blueprints/)
  assert.equal(nextStep({ ...quiet, view: B, crew: { name: 'Orbit', joined: false } }).action.label, 'Inventar von B-Two öffnen')
  assert.equal(nextStep({ ...quiet, crew: null, invitations: null }).key, 'start:inventory')
  assert.equal(nextStep({ ...quiet, game: 'unknown' }).kind, 'start', 'a player that is no own one is no game')
  assert.equal(nextStep({ ...quiet, game: A }).kind, 'start')
})

test('only automatic bookings of this player within a day are news; owning is not', () => {
  const now = Date.parse('2026-12-28T12:00:00.000Z')
  const entry = change => ({ blueprint_id: 'b', source_guid: MONDE, game_account_id: A, state: 'OWNED',
    recording_provenance: 'WATCHER', state_changed_at: '2026-12-28T11:00:00.000Z', ...change })
  const read = (...entries) => newBookings({ contract_version: 1, server_time: new Date(now).toISOString(), entries }, A)
  assert.equal(read(entry()).length, 1)
  for (const change of [{ recording_provenance: 'MANUAL' }, { state: 'REMOVED_BY_USER' }, { game_account_id: B }, { game_account_id: null },
    { state_changed_at: new Date(now - NEWS_MS).toISOString() }, { state_changed_at: 'x' }, { state_changed_at: '2026-12-28T13:00:00Z' }]) {
    assert.deepEqual(read(entry(change)), [], JSON.stringify(change))
  }
  assert.deepEqual(newBookings(null, A), [])
  assert.deepEqual(read(entry({ source_guid: 'old', state_changed_at: '2026-12-28T10:00:00Z' }), entry()).map(b => b.guid), [MONDE, 'old'])
})

test('a settled find stays settled per account and player, also with blocked or damaged storage', () => {
  const kept = new Map()
  const storage = { getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) }
  settleFinds('user-1', A, ['k1'], storage)
  settleFinds('user-1', A, ['k2', 'k1'], storage)
  assert.deepEqual(settledFinds('user-1', A, storage), ['k2', 'k1'])
  assert.deepEqual([settledFinds('user-1', B, storage), settledFinds('user-2', A, storage)], [[], []])
  assert.equal([...kept.keys()].join().includes('user-1'), false)
  for (const key of kept.keys()) kept.set(key, '{')
  assert.deepEqual(settledFinds('user-1', A, storage), [])
  assert.doesNotThrow(() => settleFinds('u', A, ['k'], null))
})

test('the link finds the one place of a blueprint, never another by name', () => {
  const component = (slot, ...blueprints) => ({ slot, blueprints })
  const catalog = { families: [
    { key: 'f1', variants: [{ variantKey: 'v1', components: [component(null, 0)] }] },
    { key: 'f2', variants: [{ variantKey: 'v1', components: [component('HELMET', 1)] }, { variantKey: 'v2', components: [component('LEGS', 2, 3)] }] },
  ] }
  assert.deepEqual(placeOfBlueprint(catalog, 3), { familyKey: 'f2', variantKey: 'v2', slot: 'LEGS', blueprint: 3 })
  assert.equal(placeOfBlueprint(catalog, 9), null)
})

test('the step only names a way: no write, no change of crew, no page change by itself', async () => {
  const [card, server, read] = await Promise.all(['components/overview/NextStepCard.tsx', 'components/overview/NextStep.tsx', 'lib/overview/finds-read.ts'].map(readText))
  assert.doesNotMatch(card, /router\.(push|replace)|headerChoice\.(crew|follow)/)
  assert.doesNotMatch(server + read, /\.(insert|update|delete|upsert)\(|set_active|supabase\/admin/)
})
