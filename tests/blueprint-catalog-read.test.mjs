import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

// Blueprint PR 4: result validation, status derivation and the server read
// boundary of /vector/blueprints (active LIVE catalog, state of one player,
// optional crew view). Supabase is replaced by a recording fake; no database access.

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8')
const [resultSource, playerSource, readSource] = await Promise.all([
  read('lib/blueprints/blueprint-catalog-result.ts'),
  read('lib/players/player-state.ts'),
  read('lib/blueprints/blueprint-catalog-read.ts'),
])
const code = source => source.replace(/\/\/.*$/gm, '')
const stripImports = source => source.replace(/^import\s[\s\S]*?['"][^'"\n]+['"];?[ \t]*$/gm, '')
const transpile = source => ts.transpileModule(stripImports(source), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
const load = source => import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)

const result = await load(transpile(resultSource))

const id = n => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const DATASET = { id: id(999999), source: 'SCMDB', channel: 'LIVE', version: '4.10.2-live.12913470', status: 'ACTIVE', blueprint_total: 1618 }
const catalogRow = (n, extra = {}) => ({
  blueprint_id: id(n), source_tag: `BP_CRAFT_${n}`, product_name: `Item ${n}`, gear: 'fpsgear',
  type: 'armour', subtype: 'combat', manufacturer: 'Behring', review_state: 'VALID', issues: [],
  scmdb_suggested_name: null, ...extra,
})

const [ALPHA, BETA, GROUP] = [id(0xa1), id(0xb1), id(0xc1)]
const player = (gameAccountId, handle, linkStatus = 'ACTIVE') => ({
  game_account_id: gameAccountId, handle, verification_status: 'UNVERIFIED', link_status: linkStatus })
const entry = (n, gameAccountId, entryState = 'OWNED') => ({
  blueprint_id: id(n), game_account_id: gameAccountId, state: entryState })
const holder = (handle, nickname = null, confirmed = false) => ({ handle, nickname, confirmed })

let state
const calls = []
function respond(call) {
  if (state.throwOn === call.table || state.throwOn === call.name) throw new Error('boom')
  const slice = rows => ({ data: rows.slice(call.range[0], call.range[1] + 1), error: null })
  if (call.table === 'scmdb_blueprint_datasets') return state.datasets
  if (call.table === 'scmdb_blueprint_catalog') return slice(state.catalog)
  if (call.name === 'get_blueprint_state_v1') return state.ownError ? { data: null, error: state.ownError } : { data: state.own, error: null }
  if (call.table === 'user_settings') return { data: { active_group_id: state.group && GROUP }, error: null }
  if (call.table === 'groups') return { data: state.group, error: null }
  if (call.name === 'get_crew_blueprint_view_v1') return state.crewError ? { data: null, error: state.crewError } : { data: state.crew, error: null }
  throw new Error(`unexpected call ${JSON.stringify(call)}`)
}
function builder(call) {
  const b = {
    select(value) { call.select = value; return b },
    eq(key, value) { call.eq.push([key, value]); return b },
    is(key, value) { call.eq.push([key, value]); return b },
    maybeSingle() { return b },
    order(key, options) { call.order = [key, options]; return b },
    range(from, to) { call.range = [from, to]; return b },
    then(resolve, reject) { return Promise.resolve().then(() => respond(call)).then(resolve, reject) },
  }
  return b
}
globalThis.__blueprintReadTest = {
  createSupabaseServerClient: () => ({
    from: table => { const call = { table, eq: [] }; calls.push(call); return builder(call) },
    rpc: (name, args) => { const call = { name, args, eq: [] }; calls.push(call); return builder(call) },
  }),
}
const boundary = await load(`
  const { createSupabaseServerClient } = globalThis.__blueprintReadTest;
  ${transpile(resultSource + '\n' + playerSource + '\n' + readSource)}
`)
function reset() {
  calls.length = 0
  state = {
    datasets: { data: [DATASET], error: null },
    catalog: Array.from({ length: 1618 }, (_, i) => catalogRow(i + 1)),
    own: {
      contract_version: 1, account_revision: 7, sync_areas: { BLUEPRINTS: true }, players: [player(ALPHA, 'Synth-Alpha')],
      entries: [entry(1, ALPHA), entry(2, ALPHA, 'REMOVED_BY_USER'), entry(9, null)],
    },
    group: { name: 'Synthetic Crew' },
    crew: {
      contract_version: 1, complete: true, catalog: { dataset: DATASET.version },
      blueprints: [
        { blueprint_id: id(1), holders: [] },
        { blueprint_id: id(3), holders: [holder('Synth-Adam'), holder('Synth-Bob', 'Bob', true)] },
      ],
    },
    ownError: null,
    crewError: null,
    throwOn: null,
  }
}

test('reads only the active LIVE SCMDB dataset and pages the catalog without the recipe', async () => {
  reset()
  const data = await boundary.getBlueprintPageData()
  assert.equal(data.catalog.status, 'success')
  assert.equal(data.catalog.rows.length, 1618)
  assert.deepEqual(data.catalog.dataset, { id: DATASET.id, version: DATASET.version, blueprintTotal: 1618 })
  const datasetCall = calls.find(call => call.table === 'scmdb_blueprint_datasets')
  assert.deepEqual(datasetCall.eq, [['source', 'SCMDB'], ['channel', 'LIVE'], ['status', 'ACTIVE']])
  const catalogCalls = calls.filter(call => call.table === 'scmdb_blueprint_catalog')
  assert.deepEqual(catalogCalls.map(call => call.range), [[0, 999], [1000, 1999]])
  for (const call of catalogCalls) {
    assert.deepEqual(call.eq, [['dataset_id', DATASET.id]])
    assert.deepEqual(call.order, ['blueprint_id', { ascending: true }])
    assert.doesNotMatch(call.select, /recipe|scmdb_is_default|cig_data_error/)
  }
  assert.equal(calls.filter(call => call.table === 'scmdb_blueprint_reward_sources').length, 0)
})

test('an incomplete or malformed catalog fails closed', async () => {
  for (const mutate of [
    s => { s.catalog.pop() },
    s => { s.catalog.push(catalogRow(5000)) },
    s => { s.catalog[10] = catalogRow(10) },
    s => { s.catalog[3] = catalogRow(4, { review_state: 'VALID', issues: ['CIG_DATA_ERROR'] }) },
    s => { s.catalog[3] = catalogRow(4, { review_state: 'REVIEW_REQUIRED', issues: [] }) },
    s => { s.catalog[3] = catalogRow(4, { review_state: 'REVIEW_REQUIRED', issues: ['INVENTED'] }) },
    s => { s.catalog[3] = catalogRow(4, { blueprint_id: 'not-a-uuid' }) },
    s => { s.catalog[3] = catalogRow(4, { product_name: '  ' }) },
  ]) {
    reset(); mutate(state)
    assert.deepEqual((await boundary.getBlueprintPageData()).catalog, { status: 'read_error' })
  }
})

test('missing, duplicate or foreign-channel active datasets stop before further reads', async () => {
  reset(); state.datasets = { data: [], error: null }
  let data = await boundary.getBlueprintPageData()
  assert.deepEqual(data.catalog, { status: 'no_active_dataset' })
  assert.equal(calls.length, 1)
  for (const datasets of [
    { data: [DATASET, { ...DATASET, id: id(2) }], error: null },
    { data: [{ ...DATASET, channel: 'PTU' }], error: null },
    { data: [{ ...DATASET, status: 'STAGING' }], error: null },
    { data: null, error: { message: 'private details' } },
  ]) {
    reset(); state.datasets = datasets
    data = await boundary.getBlueprintPageData()
    assert.deepEqual(data, { catalog: { status: 'read_error' }, own: { status: 'read_error' }, crew: { status: 'read_error' } })
    assert.equal(calls.length, 1)
  }
})

test('the own state belongs to one player and its failure never pretends "not known"', async () => {
  reset()
  let data = await boundary.getBlueprintPageData()
  assert.deepEqual(data.own, {
    status: 'success', revision: 7, players: [{ id: ALPHA, handle: 'Synth-Alpha', verified: false }], target: ALPHA,
    unassigned: 1, recordedByPlayer: {},
    states: { [id(1)]: 'OWNED', [id(2)]: 'REMOVED_BY_USER' },
  }, 'an entry without a player is counted, not mixed in')
  assert.deepEqual(calls.find(call => call.name === 'get_blueprint_state_v1').args, { p_contract_version: 1 }, 'no user id is sent')

  for (const mutate of [
    s => { s.ownError = { message: 'boom' } },
    s => { s.own.contract_version = 2 },
    s => { s.own.entries[0].state = 'INVENTED' },
    s => { s.own.players[0].link_status = 'INVENTED' },
    s => { delete s.own.entries },
  ]) {
    reset(); mutate(state)
    data = await boundary.getBlueprintPageData()
    assert.equal(data.catalog.status, 'success')
    assert.deepEqual(data.own, { status: 'read_error' })
    assert.deepEqual(data.crew, { status: 'read_error' })
  }
})

test('several players are never guessed; a foreign or removed choice selects nobody', async () => {
  reset()
  state.own.players = [player(ALPHA, 'Synth-Alpha'), player(BETA, 'Synth-Beta'), player(id(0xd1), 'Synth-Old', 'REVOKED')]
  state.own.entries.push(entry(5, BETA))
  for (const requested of [undefined, '', id(0xe1), id(0xd1), [BETA]]) {
    const data = await boundary.getBlueprintPageData(requested)
    assert.equal(data.own.target, null)
    assert.deepEqual(data.own.states, {})
    assert.deepEqual(data.crew, { status: 'no_player' })
  }
  const data = await boundary.getBlueprintPageData(BETA)
  assert.deepEqual(data.own.states, { [id(5)]: 'OWNED' })
  assert.deepEqual(data.own.players.map(p => p.handle), ['Synth-Alpha', 'Synth-Beta'])
  // Without any player the entries stay personal.
  reset(); state.own.players = []
  const personal = await boundary.getBlueprintPageData()
  assert.deepEqual(personal.own.states, { [id(9)]: 'OWNED' })
  assert.deepEqual(personal.crew, { status: 'no_player' })
})

test('entries without a player stay a choice next to one or several players, only while there are any', async () => {
  for (const players of [[player(ALPHA, 'Synth-Alpha')], [player(ALPHA, 'Synth-Alpha'), player(BETA, 'Synth-Beta')]]) {
    reset(); state.own.players = players
    let { own, crew } = await boundary.getBlueprintPageData('UNASSIGNED')
    assert.equal(own.target, 'UNASSIGNED')
    assert.equal(own.unassigned, 1)
    assert.deepEqual(own.states, { [id(9)]: 'OWNED' })
    // A removed entry of the player counts too: an assignment must not undo it.
    assert.deepEqual(own.recordedByPlayer[ALPHA], [id(1), id(2)])
    assert.deepEqual(crew, { status: 'no_player' })
    for (const rest of [[], [entry(9, null, 'REMOVED_BY_USER')]]) {
      reset(); state.own.players = players
      state.own.entries = [entry(1, ALPHA), ...rest]
      own = (await boundary.getBlueprintPageData('UNASSIGNED')).own
      assert.equal(own.unassigned, 0)
      assert.equal(own.target, players.length === 1 ? ALPHA : null)
    }
  }
})

test('known owners always count; only the server can call the crew view complete, for the same catalog', async () => {
  reset()
  let data = await boundary.getBlueprintPageData()
  assert.deepEqual(data.crew, { status: 'success', crewName: 'Synthetic Crew', groupId: GROUP,
    crewOwners: { [id(3)]: ['Synth-Adam, unbestätigt', 'Bob (Synth-Bob, bestätigt)'] }, complete: true })
  const known = data.crew
  assert.deepEqual(calls.find(call => call.name === 'get_crew_blueprint_view_v1').args,
    { p_contract_version: 1, p_group_id: GROUP, p_game_account_id: ALPHA })
  for (const [mutate, expected] of [
    [s => { s.group = null }, { status: 'no_active_crew' }],
    [s => { s.crewError = { message: 'CREW_ACCESS_DENIED' } }, { status: 'not_joined', crewName: 'Synthetic Crew', groupId: GROUP }],
    [s => { s.crewError = { message: 'private details' } }, { status: 'read_error' }],
    [s => { s.crew.complete = false }, { ...known, complete: false }],
    [s => { s.crew.catalog.dataset = 'other' }, { ...known, complete: false }],
    [s => { s.crew.catalog = null }, { ...known, complete: false }],
    [s => { s.crew = { ...s.crew, complete: false, blueprints: [] } }, { ...known, crewOwners: {}, complete: false }],
    [s => { delete s.crew.complete }, { status: 'read_error' }],
    [s => { delete s.crew.blueprints[1].holders[0].confirmed }, { status: 'read_error' }],
    [s => { s.crew.blueprints[0].holders = null }, { status: 'read_error' }],
  ]) {
    reset(); mutate(state)
    data = await boundary.getBlueprintPageData()
    assert.deepEqual(data.crew, expected)
    assert.equal(data.catalog.status, 'success')
    assert.equal(data.own.status, 'success')
  }
})

test('an unexpected exception makes every part unavailable', async () => {
  reset(); state.throwOn = 'scmdb_blueprint_catalog'
  assert.deepEqual(await boundary.getBlueprintPageData(),
    { catalog: { status: 'read_error' }, own: { status: 'read_error' }, crew: { status: 'read_error' } })
})

test('SELF > CREW > UNKNOWN; a missing row is "not known", never "not owned"', () => {
  assert.equal(result.deriveBlueprintStatus(true, ['Bob']), 'SELF')
  assert.equal(result.deriveBlueprintStatus(true, undefined), 'SELF')
  assert.equal(result.deriveBlueprintStatus(false, ['Bob']), 'CREW')
  assert.equal(result.deriveBlueprintStatus(false, []), 'UNKNOWN')
  assert.equal(result.deriveBlueprintStatus(false, undefined), 'UNKNOWN')
})

test('blueprint ids are canonical UUIDs only', () => {
  assert.equal(result.canonicalizeBlueprintId(` ${id(7).toUpperCase()} `), id(7))
  for (const value of ['', '7', 'abc', `${id(7)}x`, null, undefined, 7]) {
    assert.equal(result.canonicalizeBlueprintId(value), null)
  }
})

test('range paging stops on a short page and fails closed on errors or too many pages', async () => {
  const pages = []
  const fetchFrom = rows => async (from, to) => { pages.push([from, to]); return { data: rows.slice(from, to + 1), error: null } }
  let r = await result.readAllPages(fetchFrom(Array.from({ length: 4 }, (_, i) => i)), 2, 5)
  assert.deepEqual(r, { ok: true, rows: [0, 1, 2, 3] })
  assert.deepEqual(pages, [[0, 1], [2, 3], [4, 5]])
  r = await result.readAllPages(fetchFrom(Array.from({ length: 10 }, (_, i) => i)), 2, 3)
  assert.deepEqual(r, { ok: false, error: null })
  r = await result.readAllPages(async () => ({ data: null, error: { message: 'x' } }), 2, 3)
  assert.deepEqual(r, { ok: false, error: { message: 'x' } })
  r = await result.readAllPages(async () => ({ data: [1, 2, 3], error: null }), 2, 3)
  assert.deepEqual(r, { ok: false, error: null })
})

test('the read boundary uses the user session only', () => {
  assert.match(readSource, /^import 'server-only'/)
  assert.match(readSource, /createSupabaseServerClient\(\)/)
  assert.doesNotMatch(code(readSource), /supabase\/admin|service_role|SECRET/i)
  assert.doesNotMatch(code(readSource), /\.(insert|update|upsert|delete)\(/)
  assert.doesNotMatch(code(readSource), /PTU/)
})
