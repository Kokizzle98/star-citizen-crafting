import assert from 'node:assert/strict'
import test from 'node:test'
import { loadLibModule, readText } from './fabricator-fixture.mjs'

const logic = await loadLibModule('lib/help/tour-logic')
const { buildTour } = await loadLibModule('lib/help/tour-steps')
const { FEATURES } = await loadLibModule('lib/help/feature-state')
const content = await loadLibModule('lib/help/help-content')

const ALL_ON = {
  crewEntryHref: '/vector/crews', playerBlueprints: true, rsiVerification: true,
  rsiHelpHref: '/hilfe/rsi-verifizierung', privateLots: true,
}
const CREW_STATES = ['active', 'unselected', 'none', 'error']
const HOUR = 60 * 60 * 1000

function storage(initial = {}) {
  const data = new Map(Object.entries(initial))
  return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value) } }
}
const blocked = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } }

test('offer: first visit yes, after skip or finish never again', () => {
  const local = storage()
  assert.equal(logic.shouldOffer('u-first', 0, local, storage()), true)
  logic.rememberDecision('u-first', 'closed', 0, local, storage())
  assert.equal(logic.shouldOffer('u-first', 1000 * HOUR, local, storage()), false)
  // A fresh page load has no in-memory decision; the stored one must be enough.
  const stored = storage({ [logic.tourStorageKey('u-reload')]: 'closed' })
  assert.equal(logic.shouldOffer('u-reload', 1000 * HOUR, stored, storage()), false)
})

test('offer: "Später" waits for another session and at least half a day', () => {
  const key = logic.tourStorageKey('u-later')
  const local = storage({ [key]: 'later:0' })
  assert.equal(logic.shouldOffer('u-later', 13 * HOUR, local, storage({ [key]: 'later' })), false, 'same session')
  assert.equal(logic.shouldOffer('u-later', 1 * HOUR, local, storage()), false, 'a new tab right away')
  assert.equal(logic.shouldOffer('u-later', 13 * HOUR, local, storage()), true)
})

test('offer: decisions are separate per user and leave no account id in the browser', () => {
  const local = storage()
  const session = storage()
  const id = '00000000-0000-4000-8000-000000000001'
  logic.rememberDecision(id, 'closed', 0, local, session)
  assert.equal(logic.shouldOffer(id, 0, local, session), false)
  assert.equal(logic.shouldOffer('00000000-0000-4000-8000-000000000002', 0, local, session), true)
  assert.doesNotMatch(JSON.stringify([...local.data, ...session.data]), new RegExp(id))
})

test('offer: blocked or missing storage never throws and the decision holds until reload', () => {
  for (const [user, store] of [['u-blocked', blocked], ['u-null', null]]) {
    assert.equal(logic.shouldOffer(user, 0, store, store), true)
    logic.rememberDecision(user, 'later', 0, store, store)
    assert.equal(logic.shouldOffer(user, 100 * HOUR, store, store), false)
  }
})

test('unsaved input: open forms, search and filters count, defaults do not', () => {
  const field = { tagName: 'INPUT', type: 'search', value: '', inForm: false }
  assert.equal(logic.isTouched(field), false)
  assert.equal(logic.isTouched({ ...field, value: 'Agricium' }), true)
  assert.equal(logic.isTouched({ ...field, type: 'range', value: '500' }), false)
  assert.equal(logic.isTouched({ tagName: 'SELECT', type: 'select-one', value: '', selectedIndex: 0, inForm: false }), false)
  assert.equal(logic.isTouched({ tagName: 'SELECT', type: 'select-one', value: 'SELF', selectedIndex: 1, inForm: false }), true)
  assert.equal(logic.isTouched({ ...field, type: 'text', inForm: true }), true)
})

test('card: beside the target, below on narrow screens, always inside the window', () => {
  const card = { width: 350, height: 220 }
  const wide = { width: 1440, height: 900 }
  assert.equal(logic.placeCard({ top: 100, left: 0, width: 200, height: 400 }, card, wide).left, 214)
  assert.ok(logic.placeCard({ top: 100, left: 1200, width: 200, height: 60 }, card, wide).left < 850)
  assert.equal(logic.placeCard({ top: 100, left: 0, width: 300, height: 80 }, card, { width: 375, height: 812 }).top, 194)
  for (const view of [wide, { width: 375, height: 812 }, { width: 320, height: 480 }]) {
    for (const box of [null, { top: -300, left: 0, width: 300, height: 5000 }, { top: 700, left: 200, width: 400, height: 90 }]) {
      const small = { width: Math.min(card.width, view.width - 28), height: card.height }
      const at = logic.placeCard(box, small, view)
      assert.ok(at.left >= 0 && at.top >= 0 && at.left + small.width <= view.width && at.top + small.height <= view.height,
        JSON.stringify({ view, box, at }))
    }
  }
})

test('highlight: one box around all visible targets', () => {
  assert.equal(logic.unionBox([{ top: 5, left: 5, width: 0, height: 0 }]), null)
  assert.deepEqual(logic.unionBox([
    { top: 10, left: 20, width: 100, height: 40 }, { top: 5, left: 200, width: 50, height: 20 }, { top: 0, left: 0, width: 0, height: 0 },
  ]), { top: 5, left: 20, width: 230, height: 45 })
})

test('tour: the ordered stations in order, for every crew state and every feature state', () => {
  for (const features of [FEATURES, ALL_ON]) for (const crew of CREW_STATES) {
    const steps = buildTour(crew, features)
    assert.deepEqual(steps.map(step => step.id),
      ['overview', 'player-crew', 'blueprints', 'inventory', 'fabricator', 'fabricator-materials', 'account-help'])
    assert.ok(steps.every(step => step.text.length <= 330 && step.targets.length > 0))
  }
})

test('tour: every highlighted element exists in the source', async () => {
  const sources = (await Promise.all([
    'components/layout/VectorSidebar.tsx', 'components/layout/VectorTopbar.tsx', 'components/players/PlayerSelector.tsx', 'components/layout/CrewSelector.tsx',
    'components/blueprints/BlueprintCatalogView.tsx', 'components/inventory/InventorySwitch.tsx',
    'components/inventory/AddInventoryLotForm.tsx', 'components/fabricator/FabricatorWorkspace.tsx',
    'components/help/HelpCenter.tsx', 'components/account/AccountDrawer.tsx', 'components/crews/CrewEntry.tsx',
  ].map(readText))).join('\n')
  for (const selector of buildTour('active', FEATURES).flatMap(step => step.targets)) {
    assert.ok(sources.includes(selector.replace(/^[.#[]|]$/g, '')), selector)
  }
})

test('texts promise nothing this build does not have, and use the new names once a function is on', () => {
  const all = features => JSON.stringify([
    ...CREW_STATES.flatMap(crew => [buildTour(crew, features), content.crewStatusText(crew, features)]),
    content.helpTerms(features), content.guides(features),
    ...['/vector', '/vector/inventory', '/vector/inventory/crew', '/vector/blueprints', '/vector/fabricator', '/vector/crews', '/account/security']
      .map(path => content.pageHelp(path, features)),
  ])
  const now = all(FEATURES)
  for (const name of ['„Meine Crews“', '„Nicht vorhanden“', '„Eigene“', 'VECTOR-Spitzname']) assert.ok(now.includes(name), name)
  assert.doesNotMatch(now, /Dort bestätigst du auch|Betreiber/)
  assert.match(now, /noch nicht/)
  assert.match(content.crewStatusText('none', FEATURES).text, /„Meine Crews“/)
  const merged = all(ALL_ON)
  assert.match(merged, /„Meine Crews“/)
  assert.doesNotMatch(merged, /in dieser Version noch nicht|Lots lassen sich noch nicht|noch nicht freigeschaltet|Private Lots gibt es noch nicht/)
  assert.match(merged, /„Nicht vorhanden“ zeigt VECTOR erst, wenn der Bestand nachweislich vollständig ist/)
  assert.doesNotMatch(now, /Niemand in der aktiven Crew besitzt/, 'unknown is never sold as missing')
  // The full state: removal, switch with release, sign-out ways, archived crews, unassigned entries, LIVE only.
  for (const text of ['wie viele Lots', 'nicht freigegeben ist', 'beendet nur diesen Browser', 'Archivierte Crews', '„Nicht zugeordnet“', 'nur LIVE']) {
    assert.ok(now.includes(text), text)
  }
})

test('page help: the most specific page wins; unknown pages have none', () => {
  assert.equal(content.pageHelp('/vector/inventory/crew', FEATURES).title, 'Crew-Inventar')
  assert.equal(content.pageHelp('/vector/inventory', FEATURES).title, 'Mein Inventar')
  assert.equal(content.pageHelp('/vector', FEATURES).title, 'Übersicht')
  assert.equal(content.pageHelp('/vector/unknown', FEATURES), null)
  assert.equal(content.pageHelp('/admin', FEATURES), null)
})

test('the tour never acts for the person: no server action, request, click or form submit', async () => {
  for (const file of ['components/help/GuidedTour.tsx', 'components/help/HelpCenter.tsx', 'components/help/TermHelp.tsx',
    'lib/help/tour-logic.ts', 'lib/help/tour-steps.ts']) {
    const source = await readText(file)
    assert.doesNotMatch(source, /actions'|set-active-crew|supabase|fetch\(|\.click\(\)|requestSubmit|\.submit\(|\.value =/, file)
  }
})

test('crew context: a read failure is not "no crew", an unstored crew is not "active"', async () => {
  const source = await readText('lib/groups/crew-context.ts')
  assert.match(source, /if \(settingsError \|\| membershipsError\) \{\s*return failedCrewContext/)
  assert.match(source, /if \(groupsError\) \{\s*return failedCrewContext/)
  assert.match(source, /status: storedGroup \? 'active' : 'unselected'/)
  assert.match(await readText('components/layout/VectorTopbar.tsx'), /<HelpCenter key=\{user\.id\}/)
})
