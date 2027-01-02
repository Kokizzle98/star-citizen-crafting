import assert from 'node:assert/strict'
import test from 'node:test'
import { loadLibModule, readText } from './fabricator-fixture.mjs'

// One player and one crew for all pages: who is shown, what is remembered,
// what an unsaved entry belongs to. All players and accounts are synthetic.

const view = await loadLibModule('lib/players/player-view')
const { lotDrafts, hasContent } = await loadLibModule('lib/inventory/lot-drafts')
const { playerView, keptFilters, headerChoice } = await loadLibModule('lib/players/player-view-store')
const { ownLine, crewLine, fabricatorOwnership } = await loadLibModule('lib/fabricator/fabricator-ownership')

const A = '00000000-0000-4000-8000-00000000000a'
const B = '00000000-0000-4000-8000-00000000000b'
const C = '00000000-0000-4000-8000-00000000000c'
const players = [{ id: A, handle: 'A-One', verified: false }, { id: B, handle: 'B-Two', verified: true }]

test('one player is shown, several are never guessed, a foreign or removed id counts for nothing', () => {
  assert.equal(view.resolvePlayer([], A), null)
  assert.equal(view.resolvePlayer([players[0]], C, B), A)
  assert.equal(view.resolvePlayer(players), null)
  assert.equal(view.resolvePlayer(players, C, null, undefined), null)
  assert.equal(view.resolvePlayer(players, C, B, A), B, 'the first valid one: address, tab, remembered')
})

test('the remembered player: per account, without the account id, only a valid id', () => {
  const cookie = view.playerCookie('user-1', A, true)
  assert.match(cookie, new RegExp(`^vector_player_[0-9a-z]+=${A}; Path=/; Max-Age=\\d+; SameSite=Lax; Secure$`))
  assert.equal(cookie.includes('user-1'), false)
  assert.notEqual(view.playerCookieName('user-1'), view.playerCookieName('user-2'))
  assert.equal(view.playerCookie('user-1', 'x; Domain=evil', true), null)
})

test('the choice of a tab survives blocked storage', () => {
  const blocked = { getItem() { throw new Error() }, setItem() { throw new Error() } }
  view.writeTabPlayer('u', A, blocked)
  assert.equal(view.readTabPlayer('u', blocked), null)
  assert.equal(view.readTabPlayer('u', null), null)
})

test('another player on the same page: filters in the address stay, marks of one visit go', () => {
  assert.equal(view.playerHref('/vector/inventory', `player=${A}&from=crew&channel=LIVE&fehler=X`, B),
    `/vector/inventory?player=${B}&channel=LIVE`)
  assert.equal(view.isRoundTrip('from=crew'), true)
  assert.equal(view.isRoundTrip(`player=${A}`), false)
})

test('only the newest question gets an answer, also after A, B and A again', () => {
  const latest = view.createLatest()
  const [a1, b, a2] = [latest.start(), latest.start(), latest.start()]
  assert.deepEqual([a1(), b(), a2()], [false, false, true])
  latest.cancel()
  assert.equal(a2(), false)
})

test('access to the crew stock through another own player is explained, otherwise nothing is said', () => {
  const crew = { id: 'x', name: 'X', players: ['A-One'] }
  const joined = view.playersInCrew(players, crew)
  assert.deepEqual(joined.map(p => p.id), [A])
  assert.equal(view.crewAccessText(joined, A), null)
  assert.equal(view.crewAccessText(joined, B), 'Zugriff über A-One')
  assert.equal(view.crewAccessText(players, C), 'Zugriff über eigene Crew-Mitgliedschaft')
  assert.equal(view.crewAccessText(players, B), null)
  assert.equal(view.crewAccessText([], B), null)
  assert.deepEqual(view.playersInCrew(players, null), [])
})

const fields = { material: 'Titanium', amount: '13', unit: 'SCU', quality: '700', locationId: 'l', isPrivate: false }

test('a draft waits with its player, an answer reaches only that player', () => {
  lotDrafts.keepOnly('user-1', [A, B])
  const leave = lotDrafts.show(A)
  lotDrafts.openAdd(A, fields)
  assert.deepEqual(lotDrafts.paused(A).drafts, [], 'not paused while it is shown')
  leave()
  assert.equal(lotDrafts.add(B), null)
  assert.deepEqual(lotDrafts.paused(B).drafts, [{ player: A, text: 'Titanium, 13 SCU', pending: false, failed: false }])

  // Sent for A, answered while B is shown.
  lotDrafts.changeAdd(A, { pending: true })
  lotDrafts.openAdd(B, { ...fields, material: 'Beryl' })
  lotDrafts.savedElsewhere(A)
  assert.equal(lotDrafts.add(A), null)
  assert.equal(lotDrafts.add(B).fields.material, 'Beryl')
  assert.deepEqual(lotDrafts.paused(B).saved, [A])
  lotDrafts.show(A)()
  assert.deepEqual(lotDrafts.paused(B).saved, [])
})

test('sending a draft again after coming back uses the same operation id', () => {
  lotDrafts.keepOnly('user-1', [A, B])
  lotDrafts.openAdd(A, fields)
  const id = lotDrafts.add(A).operations.idFor('same entry')
  lotDrafts.changeAdd(A, { pending: false, result: { ok: false, code: 'INSERT_FAILED' } })
  assert.equal(lotDrafts.add(A).operations.idFor('same entry'), id)
})

test('an empty form is no draft; another account or a removed player leaves nothing behind', () => {
  const empty = { ...fields, material: ' ', amount: '', quality: '' }
  assert.equal(hasContent(empty), false)
  lotDrafts.keepOnly('user-1', [A, B])
  lotDrafts.discard(A)
  const leave = lotDrafts.show(A)
  lotDrafts.openAdd(A, empty)
  leave()
  assert.equal(lotDrafts.add(A), null)

  lotDrafts.openAdd(A, fields)
  lotDrafts.setEdit(B, { kind: 'edit', lotId: '7', material: 'Beryl', revision: '2', values: {}, pending: false, failed: false })
  lotDrafts.keepOnly('user-1', [B])
  assert.equal(lotDrafts.add(A), null)
  assert.equal(lotDrafts.edit(B).lotId, '7')
  lotDrafts.keepOnly('user-2', [B])
  assert.equal(lotDrafts.edit(B), null)
})

test('filters outlive a change of the player and nothing else', () => {
  const base = { userId: 'u', view: A, players: [A, B] }
  playerView.set({ ...base, switching: false })
  keptFilters.save('f', 'Titan')
  assert.equal(keptFilters.take('f', ''), '')
  playerView.set({ ...base, view: B, switching: true })
  assert.equal(keptFilters.take('f', ''), 'Titan')
  playerView.set({ ...base, userId: 'other', switching: true })
  assert.equal(keptFilters.take('f', ''), '')
})

test('buttons on a page use the choice in the header and do nothing without it', () => {
  assert.equal(headerChoice.player(A), false)
  const chosen = []
  const off = headerChoice.registerPlayer((...args) => chosen.push(args))
  assert.equal(headerChoice.player(A, '/vector/inventory'), true)
  off()
  assert.equal(headerChoice.player(B), false)
  assert.deepEqual(chosen, [[A, '/vector/inventory']])
})

test('Fabricator: own entry, help from the crew and unknown are separate statements', () => {
  const rows = [['1', 'T1'], ['2', 'T2'], ['3', 'T3'], ['4', 'D'], ['5', 'D']].map(([blueprint_id, source_tag]) => ({ blueprint_id, source_tag }))
  const own = { status: 'success', revision: 1, players, target: A, unassigned: 0, recordedByPlayer: {}, states: { 1: 'OWNED', 2: 'REMOVED_BY_USER', 4: 'OWNED' } }
  const crew = { status: 'success', crewName: 'X', groupId: 'g', crewOwners: { 1: ['C'], 2: ['C'] }, complete: false }
  const seen = fabricatorOwnership(rows, own, crew)
  assert.deepEqual(['T1', 'T2', 'T3', 'D'].map(tag => [ownLine(seen, tag).kind, crewLine(seen, tag).kind]),
    [['own', 'available'], ['unknown', 'available'], ['unknown', 'unknown'], ['unknown', 'unknown']])
  assert.equal(crewLine(fabricatorOwnership(rows, own, { ...crew, complete: true }), 'T3').text, 'Nicht vorhanden')
  const outside = fabricatorOwnership(rows, { ...own, target: B, states: {} }, { status: 'not_joined', crewName: 'X', groupId: 'g' })
  assert.equal(crewLine(outside, 'T1').text, 'Keine Angabe: B-Two macht in „X“ nicht mit')
  assert.equal(JSON.stringify(outside).includes('"C"'), false)
  assert.equal(ownLine(fabricatorOwnership(rows, { ...own, target: null }, { status: 'no_player' }), 'T1').text, 'Wähle oben deinen Player')
  assert.deepEqual(fabricatorOwnership(rows, { status: 'read_error' }, crew), { status: 'read_error' })
})

test('pages ask for no player of their own; the header has no fallback to the main player', async () => {
  const topbar = await readText('components/layout/VectorTopbar.tsx')
  assert.doesNotMatch(topbar, /is_primary/)
  assert.match(topbar, /<PlayerSelector[\s\S]*<CrewSelector/)
  for (const page of ['app/vector/inventory/page.tsx', 'app/vector/inventory/crew/page.tsx', 'app/vector/blueprints/page.tsx',
    'app/vector/fabricator/page.tsx', 'components/overview/NextStep.tsx']) {
    const source = await readText(page)
    assert.match(source, /<PlayerScope player=/, page)
    assert.doesNotMatch(source, /PlayerChoice|<select/, page)
  }
  const selector = await readText('components/players/PlayerSelector.tsx')
  assert.doesNotMatch(selector, /setActiveCrew|set_active_group|headerChoice\.crew\(/, 'a player never changes the crew')
  assert.equal(selector.match(/document\.cookie = /g).length, 1, 'only a deliberate choice is remembered')
  // Behaviour with late scripts: tests/integration/player-context/browser.mjs.
  assert.match(selector, /useState\(false\)[\s\S]*<select id="active-player"[^>]*\sdisabled=\{!ready\}/, 'locked until the choice works')
  const crew = await readText('components/layout/CrewSelector.tsx')
  assert.match(crew, /useState\(false\)[\s\S]*<select\s+id="active-crew"[^>]*\sdisabled=\{!ready \|\| saving \|\| refreshing \|\| /, 'the crew too')
})

test('the check on return tells nothing about the content and needs a sign-in', async () => {
  const route = await readText('app/vector/context/route.ts')
  assert.match(route, /NextResponse\.json\(\{ stamp \}, \{ status: stamp \? 200 : 401/)
  assert.match(route, /no-store/)
})
