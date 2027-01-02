import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

// Blueprint PR 4: personal manual ownership write boundary and server action.
// Supabase is replaced by a recording fake; no RPC reaches a database.

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8')
const [resultSource, writeSource, actionSource] = await Promise.all([
  read('lib/blueprints/blueprint-catalog-result.ts'),
  read('lib/blueprints/blueprint-ownership-write.ts'),
  read('app/vector/blueprints/actions.ts'),
])
const code = source => source.replace(/\/\/.*$/gm, '')
const stripImports = source => source.replace(/^import\s[\s\S]*?['"][^'"\n]+['"];?[ \t]*$/gm, '')
const transpile = source => ts.transpileModule(stripImports(source), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
const load = source => import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)

const PLAYER = '0f1e2d3c-4b5a-4968-8778-0000000000a1'
const OPERATION = 'synthetic-operation'
const BP = '0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e'
let state
const calls = []
globalThis.__blueprintWriteTest = {
  createSupabaseServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: state.user }, error: state.authError }) },
    rpc: async (name, args) => {
      calls.push({ name, args })
      if (state.throws) throw new Error('network details')
      return state.rpcError ? { data: null, error: state.rpcError } : { data: state.data, error: null }
    },
    from: () => { throw new Error('direct table access is not allowed') },
  }),
  uuid7: () => OPERATION,
  setBlueprintOwnership: async (...args) => { calls.push({ action: args }); return state.actionResult },
}
const { setBlueprintOwnership } = await load(`
  const { createSupabaseServerClient, uuid7 } = globalThis.__blueprintWriteTest;
  ${transpile(resultSource + '\n' + writeSource)}
`)
const { submitBlueprintOwnership } = await load(`
  const { setBlueprintOwnership } = globalThis.__blueprintWriteTest;
  ${transpile(actionSource)}
`)
function reset() {
  calls.length = 0
  state = { user: { id: 'user-1' }, authError: null, rpcError: null, throws: false,
    data: { new_revision: 8, results: [{ result: 'ACCEPTED' }] }, actionResult: { ok: false, code: 'OWNERSHIP_UPDATE_FAILED' } }
}
const write = (intent, blueprint = BP) => setBlueprintOwnership(blueprint, intent, PLAYER, 7)
const failure = code => ({ ok: false, code })

test('invalid ids and missing sessions stop before any RPC', async () => {
  for (const value of ['', 'abc', '123', `${BP}0`]) {
    reset()
    assert.deepEqual(await write('MARK', value), failure('BLUEPRINT_ID_INVALID'))
    assert.equal(calls.length, 0)
  }
  reset(); state.user = null
  assert.deepEqual(await write('MARK'), failure('AUTH_REQUIRED'))
  reset(); state.authError = { message: 'expired' }
  assert.deepEqual(await write('UNMARK'), failure('AUTH_REQUIRED'))
  assert.equal(calls.length, 0)
})

test('every change names the player, the known revision and an operation, and no user id', async () => {
  reset()
  const marked = await write('MARK', ` ${BP.toUpperCase()} `)
  assert.equal(typeof marked.confirmedAt, 'number')
  assert.deepEqual({ ...marked, confirmedAt: 0 },
    { ok: true, code: 'OWNERSHIP_MARKED', blueprintId: BP, revision: 8, confirmedAt: 0 })
  assert.equal((await write('UNMARK')).code, 'OWNERSHIP_UNMARKED')
  assert.equal((await write('READD')).code, 'OWNERSHIP_MARKED')
  const args = (state, readd) => ({ name: 'set_blueprint_state_v1', args: {
    p_contract_version: 1, p_operation_id: OPERATION, p_expected_revision: 7,
    p_target_game_account_id: PLAYER, p_blueprint_id: BP, p_state: state, p_readd: readd } })
  assert.deepEqual(calls, [args('OWNED', false), args('REMOVED_BY_USER', false), args('OWNED', true)])
})

test('repeating an action gives the same confirmed result', async () => {
  reset()
  const first = await write('MARK')
  state.data = { new_revision: 8, results: [{ result: 'NO_CHANGE' }] }
  const second = await write('MARK')
  assert.deepEqual([first.ok, first.code], [second.ok, second.code])
  const third = await write('UNMARK')
  const fourth = await write('UNMARK')
  assert.deepEqual([third.ok, third.code], [fourth.ok, fourth.code])
})

test('maps RPC errors without leaking database details', async () => {
  for (const [error, code] of [
    [{ message: 'AUTH_REQUIRED', code: '42501' }, 'AUTH_REQUIRED'],
    [{ message: 'LINK_REVOKED' }, 'PLAYER_NOT_AVAILABLE'],
    [{ message: 'LINK_NOT_ALLOWED' }, 'PLAYER_NOT_AVAILABLE'],
    [{ message: 'REVISION_CONFLICT' }, 'STATE_CHANGED'],
    [{ message: 'permission denied for function x', details: 'secret' }, 'OWNERSHIP_UPDATE_FAILED'],
    [{}, 'OWNERSHIP_UPDATE_FAILED'],
  ]) {
    reset(); state.rpcError = error
    assert.deepEqual(await write('MARK'), failure(code))
  }
  for (const [data, code] of [
    [{ new_revision: 8, results: [{ result: 'REJECTED', reason: 'UNKNOWN_BLUEPRINT' }] }, 'BLUEPRINT_NOT_FOUND'],
    [{ new_revision: 8, results: [{ result: 'REJECTED', reason: 'READD_CONFIRMATION_REQUIRED' }] }, 'STATE_CHANGED'],
    [{ new_revision: 8, results: [] }, 'OWNERSHIP_UPDATE_FAILED'],
    [{ results: [{ result: 'ACCEPTED' }] }, 'OWNERSHIP_UPDATE_FAILED'],
    [null, 'OWNERSHIP_UPDATE_FAILED'],
  ]) {
    reset(); state.data = data
    assert.deepEqual(await write('MARK'), failure(code))
  }
  reset(); state.throws = true
  assert.deepEqual(await write('MARK'), failure('OWNERSHIP_UPDATE_FAILED'))
})

test('the action forwards only the named fields and does not reload the catalog', async () => {
  reset()
  const data = new FormData()
  data.set('blueprintId', BP)
  data.set('intent', 'MARK')
  data.set('target', PLAYER)
  data.set('revision', '7')
  data.set('user_id', 'someone-else')
  state.actionResult = { ok: true, code: 'OWNERSHIP_MARKED', blueprintId: BP, revision: 8, confirmedAt: 1 }
  assert.deepEqual(await submitBlueprintOwnership(data), state.actionResult)
  assert.deepEqual(calls, [{ action: [BP, 'MARK', PLAYER, 7] }])
  // A missing revision is never read as revision 0.
  data.set('revision', '')
  await submitBlueprintOwnership(data)
  assert.deepEqual(calls[1], { action: [BP, 'MARK', PLAYER, NaN] })
  for (const intent of ['', 'DELETE', 'mark']) {
    reset(); data.set('intent', intent)
    assert.deepEqual(await submitBlueprintOwnership(data), failure('OWNERSHIP_ACTION_INVALID'))
    assert.equal(calls.length, 0)
  }
  assert.match(actionSource, /^'use server'/)
  const toggle = code(actionSource).match(/function submitBlueprintOwnership[\s\S]*?\n\}/)[0]
  assert.doesNotMatch(toggle, /revalidatePath/)
  assert.doesNotMatch(code(actionSource), /user_id|userId/)
})

test('the write boundary uses the user session and one contract RPC only', () => {
  assert.match(writeSource, /^import 'server-only'/)
  assert.match(writeSource, /createSupabaseServerClient\(\)/)
  assert.doesNotMatch(code(writeSource), /supabase\/admin|service_role|SECRET/i)
  assert.doesNotMatch(code(writeSource), /\.from\(|user_id|provenance/)
  assert.deepEqual([...code(writeSource).matchAll(/\.rpc\('(\w+)'/g)].map(m => m[1]), ['set_blueprint_state_v1'])
})
