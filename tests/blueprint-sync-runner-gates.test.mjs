import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildPinnedLivePayload, canonicalJson, loadBlueprintSyncModules, postcheckDataset, run, serializeSyncPayload,
} from '../scripts/sync-scmdb-blueprint-catalog.mjs'

// K1 work package WP-C: runner gates of scripts/sync-scmdb-blueprint-catalog.mjs
// (plan tests T-01 to T-04 and T-34). Only local synthetic fixtures and mocks:
// no network, no database, no real RPC.

const VERSION = '4.10.3-live.13220821'
const SECRET = 'synthetic-test-secret-value-not-a-key'
const TARGET = 'DEVELOP - Synthetic Test Target'
const ENV = { NEXT_PUBLIC_SUPABASE_URL: 'https://example.invalid', SUPABASE_SECRET_KEY: SECRET, VECTOR_SUPABASE_TARGET_NAME: TARGET }
const DATASET_ID = '11111111-2222-4333-8444-555555555555'
const { payload: PAYLOAD } = await buildPinnedLivePayload()
const SHA = serializeSyncPayload(PAYLOAD).sha256
const OTHER_SHA = 'a'.repeat(64)
const bind = ({ sha = SHA, target = TARGET, version = VERSION } = {}) =>
  ['--expect-version', version, '--expect-payload-sha256', sha, '--expect-target', target]

const capture = () => {
  const lines = []
  return { write: text => { lines.push(String(text)) }, text: () => lines.join('') }
}

/** Records client creation and RPC calls; rpc() behaves as given. */
function rpcClient(rpc) {
  const created = []
  const calls = []
  const client = {
    rpc: (name, args) => { calls.push({ name, args }); return rpc(name, args) },
    from: table => { throw new Error(`table access during apply: ${table}`) },
  }
  return { created, calls, createClient: async (url, key) => { created.push({ url, key }); return client } }
}

async function exec(argv, { env = ENV, createClient, rpcTimeoutMs } = {}) {
  const stdout = capture()
  const stderr = capture()
  const code = await run({
    argv, env, stdout, stderr, rpcTimeoutMs,
    createClient: createClient ?? (async () => { throw new Error('a Supabase client must not be created') }),
  })
  return { code, out: stdout.text(), err: stderr.text() }
}

// --- T-01: reproducible serialization -----------------------------------------

test('WP-C T-01: the payload built twice from the identical mirror has identical bytes and SHA-256', async () => {
  // Two independent module loads and builds, no shared cache.
  const first = await buildPinnedLivePayload({ modules: await loadBlueprintSyncModules() })
  const second = await buildPinnedLivePayload({ modules: await loadBlueprintSyncModules() })
  const a = serializeSyncPayload(first.payload)
  const b = serializeSyncPayload(second.payload)
  assert.ok(a.bytes.equals(b.bytes))
  assert.equal(a.sha256, b.sha256)
  assert.match(a.sha256, /^[0-9a-f]{64}$/)
  // The dry run reports the same hash in two separate runs.
  const r1 = await exec([])
  const r2 = await exec([])
  assert.equal(r1.code, 0, r1.err)
  assert.match(r1.out, new RegExp(`payload sha256: ${a.sha256}`))
  assert.equal(r1.out, r2.out)
})

test('WP-C T-01: canonical JSON ignores key order and fails closed on non-JSON values', () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: null, c: 'x' }] }), '{"a":[2,{"c":"x","d":null}],"b":1}')
  assert.equal(canonicalJson({ a: [2, { c: 'x', d: null }], b: 1 }), canonicalJson({ b: 1, a: [2, { d: null, c: 'x' }] }))
  assert.equal(canonicalJson({ s: 'ä"\n', n: 0.25, t: true }), '{"n":0.25,"s":"ä\\"\\n","t":true}')
  assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]))
  for (const bad of [{ a: undefined }, [NaN], { a: Infinity }, { a: () => 1 }, new Date(0), { a: new Map() }, 1n]) {
    assert.throws(() => canonicalJson(bad), /SCMDB_BLUEPRINT_PAYLOAD_NOT_SERIALIZABLE/)
  }
  // A changed value changes the hash.
  const changed = { ...PAYLOAD, p_reward_total: PAYLOAD.p_reward_total + 1 }
  assert.notEqual(serializeSyncPayload(changed).sha256, SHA)
})

// --- T-02: payload hash binding ------------------------------------------------

test('WP-C T-02: a wrong, empty or missing --expect-payload-sha256 stops before any client exists', async () => {
  for (const argv of [
    ['--apply', '--expect-version', VERSION, '--expect-target', TARGET],
    ['--apply', ...bind({ sha: OTHER_SHA })],
    ['--apply', ...bind({ sha: '' })],
    ['--apply', '--expect-version', VERSION, '--expect-target', TARGET, '--expect-payload-sha256='],
    ['--apply', ...bind({ sha: SHA.toUpperCase() })],
    ['--apply', ...bind({ sha: ` ${SHA}` })],
    ['--apply', '--expect-version', VERSION, '--expect-target', TARGET, '--expect-payload-sha256'],
  ]) {
    const client = rpcClient(async () => ({ data: DATASET_ID, error: null }))
    const r = await exec(argv, { createClient: client.createClient })
    assert.equal(r.code, 2, `${argv.join(' ')}\n${r.err}`)
    assert.equal(client.created.length, 0)
    assert.equal(client.calls.length, 0)
    assert.ok(!(r.out + r.err).includes(SECRET))
  }
  const r = await exec(['--apply', ...bind({ sha: OTHER_SHA })])
  assert.match(r.err, new RegExp(`SCMDB_BLUEPRINT_SYNC_PAYLOAD_SHA256_MISMATCH: bound ${OTHER_SHA}, built ${SHA}; nothing was called`))
  // The dry run can check a bound hash without any secret.
  assert.equal((await exec(['--expect-payload-sha256', SHA], { env: {} })).code, 0)
  assert.equal((await exec(['--expect-payload-sha256', OTHER_SHA], { env: {} })).code, 2)
})

// --- T-03: target identity -----------------------------------------------------

test('WP-C T-03: a target display name that does not match stops before any client exists', async () => {
  for (const [target, envName] of [
    ['PRODUCTION - Star Citizen Group Crafting', TARGET],
    [TARGET, 'PRODUCTION - Star Citizen Group Crafting'],
    [TARGET.toLowerCase(), TARGET],
    [`${TARGET} `, TARGET],
    [TARGET.slice(0, 7), TARGET],
  ]) {
    for (const mode of ['--apply', '--postcheck']) {
      const client = rpcClient(async () => ({ data: DATASET_ID, error: null }))
      const r = await exec([mode, ...bind({ target })], { env: { ...ENV, VECTOR_SUPABASE_TARGET_NAME: envName }, createClient: client.createClient })
      assert.equal(r.code, 2, `${mode} ${target} / ${envName}`)
      assert.match(r.err, /SCMDB_BLUEPRINT_SYNC_TARGET_MISMATCH: .*nothing was called/)
      assert.equal(client.created.length, 0)
    }
  }
  // Without --expect-target or without the declared name nothing runs either.
  for (const [argv, env] of [
    [['--apply', '--expect-version', VERSION, '--expect-payload-sha256', SHA], ENV],
    [['--apply', ...bind()], { ...ENV, VECTOR_SUPABASE_TARGET_NAME: undefined }],
  ]) {
    const client = rpcClient(async () => ({ data: DATASET_ID, error: null }))
    assert.equal((await exec(argv, { env, createClient: client.createClient })).code, 2)
    assert.equal(client.created.length, 0)
  }
})

test('WP-C T-03: with a matching target the confirmation is shown before the single call', async () => {
  const client = rpcClient(async () => ({ data: DATASET_ID, error: null }))
  const r = await exec(['--apply', ...bind()], { createClient: client.createClient })
  assert.equal(r.code, 0, r.err)
  assert.match(r.out, /^target: DEVELOP - Synthetic Test Target \(matches --expect-target\)\n/)
  assert.equal(client.calls.length, 1)
  assert.equal(serializeSyncPayload(client.calls[0].args).sha256, SHA)
})

// --- T-04: unclear RPC result --------------------------------------------------

test('WP-C T-04: error, invalid, thrown or lost answers give UNKNOWN, no retry, read-only check demanded', async () => {
  const cases = [
    ['error', async () => ({ data: null, error: { code: '57014', message: 'canceling statement' } }), /RPC answered with an error: 57014/],
    ['invalid', async () => ({ data: { id: DATASET_ID }, error: null }), /without a valid dataset id/],
    ['empty', async () => undefined, /without a valid dataset id/],
    ['thrown', async () => { throw new TypeError('fetch failed') }, /no usable answer \(fetch failed\)/],
    ['lost', () => new Promise(() => {}), /no usable answer \(no answer within 50 ms\)/],
  ]
  for (const [name, rpc, reason] of cases) {
    const client = rpcClient(rpc)
    const r = await exec(['--apply', ...bind()], { createClient: client.createClient, rpcTimeoutMs: 50 })
    assert.equal(r.code, 3, `${name}: ${r.err}`)
    assert.match(r.err, /SCMDB_BLUEPRINT_SYNC_STATUS_UNKNOWN: /)
    assert.match(r.err, reason)
    assert.match(r.err, /Operation status: UNKNOWN\. Do not run --apply again \(organizational retry block, not enforced by this runner across runs\)/)
    assert.match(r.err, /server may still commit after this point/)
    assert.match(r.err, /not a commit proof, not a snapshot/)
    assert.match(r.err, new RegExp(`--postcheck --expect-version ${VERSION} --expect-payload-sha256 ${SHA} --expect-target "${TARGET}"`))
    assert.doesNotMatch(r.out, /dataset id|COMMITTED/)
    assert.equal(client.calls.length, 1, `${name}: exactly one call, no retry`)
  }
})

test('WP-C T-04: the lost-answer path aborts the request through its abort signal', async () => {
  let signal = null
  const created = []
  const client = {
    rpc: () => ({
      abortSignal(s) { signal = s; return new Promise(() => {}) },
    }),
  }
  const r = await exec(['--apply', ...bind()], { createClient: async () => { created.push(1); return client }, rpcTimeoutMs: 20 })
  assert.equal(r.code, 3)
  assert.ok(signal?.aborted)
  assert.equal(created.length, 1)
})

test('WP-C T-04: a delayed completion after the time limit stays UNKNOWN and changes nothing', async () => {
  let complete
  const late = new Promise(resolve => { complete = resolve })
  const client = rpcClient(() => late)
  const stdout = capture()
  const stderr = capture()
  const code = await run({
    argv: ['--apply', ...bind()], env: ENV, stdout, stderr, rpcTimeoutMs: 20, createClient: client.createClient,
  })
  assert.equal(code, 3)
  const before = { out: stdout.text(), err: stderr.text() }
  // The server finishes later and answers with a dataset id: the runner has
  // already reported UNKNOWN, prints nothing more and makes no further call.
  complete({ data: DATASET_ID, error: null })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.deepEqual({ out: stdout.text(), err: stderr.text() }, before)
  assert.match(before.err, /Operation status: UNKNOWN/)
  assert.doesNotMatch(before.out + before.err, /dataset id|COMMITTED/)
  assert.equal(client.calls.length, 1)
})

// --- T-34: shortened or foreign binding ----------------------------------------

test('WP-C T-34: a shortened (8 character) hash or the hash of another payload is a STOP', async () => {
  for (const sha of [SHA.slice(0, 8), SHA.slice(0, 63), `${SHA}0`, serializeSyncPayload({ ...PAYLOAD, p_version: 'x' }).sha256]) {
    for (const mode of ['--apply', '--postcheck']) {
      const client = rpcClient(async () => ({ data: DATASET_ID, error: null }))
      const r = await exec([mode, ...bind({ sha })], { createClient: client.createClient })
      assert.equal(r.code, 2, `${mode} ${sha}`)
      assert.match(r.err, /SCMDB_BLUEPRINT_SYNC_PAYLOAD_SHA256_(INVALID|MISMATCH)/)
      assert.equal(client.created.length, 0)
      assert.equal(client.calls.length, 0)
    }
  }
})

// --- Read-only postcheck -------------------------------------------------------

/** A synthetic read-only table fixture: only from().select().eq() exists. */
function tableClient(tables, { failOn = null } = {}) {
  const reads = []
  const client = new Proxy({}, {
    get(_, prop) {
      if (prop === 'then') return undefined
      if (prop !== 'from') throw new Error(`forbidden client access: ${String(prop)}`)
      return table => new Proxy({}, {
        get(__, method) {
          if (method !== 'select') throw new Error(`forbidden table method: ${String(method)}`)
          return (columns, opts = {}) => {
            const filters = {}
            const query = {
              eq(column, value) { filters[column] = value; return query },
              then(resolve) {
                reads.push({ table, columns, filters: { ...filters }, head: Boolean(opts.head) })
                if (failOn === table) return resolve({ data: null, error: { code: 'PGRST301', message: 'read failed' } })
                const rows = (tables[table] ?? []).filter(row => Object.entries(filters).every(([k, v]) => row[k] === v))
                return resolve(opts.head ? { data: null, count: rows.length, error: null } : { data: rows, error: null })
              },
            }
            return query
          }
        },
      })
    },
  })
  return { client, reads }
}

function syntheticTables(overrides = {}) {
  const dataset = {
    id: DATASET_ID, source: 'SCMDB', channel: 'LIVE', version: VERSION, status: 'ACTIVE',
    catalog_source_file: PAYLOAD.p_catalog_source_file, reward_source_file: PAYLOAD.p_reward_source_file,
    blueprint_total: PAYLOAD.p_blueprint_total, blueprint_valid: PAYLOAD.p_blueprint_valid,
    blueprint_review_required: PAYLOAD.p_blueprint_review_required, reward_total: PAYLOAD.p_reward_total,
    duplicate_source_rows: PAYLOAD.p_duplicate_source_rows, ...overrides,
  }
  return {
    scmdb_blueprint_datasets: [dataset,
      { id: '22222222-2222-4333-8444-555555555555', source: 'SCMDB', channel: 'LIVE', version: '4.10.2-live.12913470', status: 'SUPERSEDED' }],
    scmdb_blueprint_catalog: Array.from({ length: PAYLOAD.p_blueprint_total }, () => ({ dataset_id: DATASET_ID })),
    scmdb_blueprint_reward_sources: Array.from({ length: PAYLOAD.p_reward_total }, () => ({ dataset_id: DATASET_ID })),
  }
}

test('WP-C postcheck: PASS on the synthetic expected state, reads only, writes nothing', async () => {
  const { client, reads } = tableClient(syntheticTables())
  const r = await exec(['--postcheck', ...bind(), '--dataset-id', DATASET_ID], { createClient: async () => client })
  assert.equal(r.code, 0, r.out + r.err)
  assert.match(r.out, /state comparison \(limited\): MATCH\n/)
  assert.match(r.out, /limits: .*row contents and payload hash are not compared.*no consistent snapshot.*does not confirm that any call committed.*UNKNOWN operation stays UNKNOWN\n$/)
  assert.doesNotMatch(r.out, /MISMATCH|PASS|COMMITTED|confirmed/)
  assert.deepEqual([...new Set(reads.map(x => x.table))].sort(),
    ['scmdb_blueprint_catalog', 'scmdb_blueprint_datasets', 'scmdb_blueprint_reward_sources'])
})

test('WP-C postcheck: deviations FAIL, read errors are UNKNOWN', async () => {
  for (const overrides of [{ status: 'STAGING' }, { reward_total: 1 }, { catalog_source_file: 'other.json' }]) {
    const { client } = tableClient(syntheticTables(overrides))
    const r = await exec(['--postcheck', ...bind()], { createClient: async () => client })
    assert.equal(r.code, 1, JSON.stringify(overrides))
    assert.match(r.out, /state comparison \(limited\): MISMATCH/)
    assert.match(r.out, /an UNKNOWN operation stays UNKNOWN/)
  }
  let { client } = tableClient(syntheticTables())
  let r = await exec(['--postcheck', ...bind(), '--dataset-id', '99999999-2222-4333-8444-555555555555'], { createClient: async () => client })
  assert.equal(r.code, 1)
  assert.match(r.out, /MISMATCH dataset id/)

  const tables = syntheticTables()
  tables.scmdb_blueprint_catalog.pop()
  ;({ client } = tableClient(tables))
  r = await exec(['--postcheck', ...bind()], { createClient: async () => client })
  assert.equal(r.code, 1)
  assert.match(r.out, /MISMATCH stored catalog rows/)

  ;({ client } = tableClient({ ...syntheticTables(), scmdb_blueprint_datasets: [] }))
  const checks = await postcheckDataset(client, PAYLOAD)
  assert.deepEqual(checks.map(c => c.pass), [false])

  ;({ client } = tableClient(syntheticTables(), { failOn: 'scmdb_blueprint_reward_sources' }))
  r = await exec(['--postcheck', ...bind()], { createClient: async () => client })
  assert.equal(r.code, 3)
  assert.match(r.out, /state comparison \(limited\): NOT AVAILABLE/)
})

test('WP-C postcheck limits: different contents with identical figures, or an earlier state, still only MATCH (no proof)', async () => {
  // Synthetic negative fixtures: the comparison cannot tell these apart from
  // the bound payload, so the output must not claim a payload or commit proof.
  const differentContents = syntheticTables()
  differentContents.scmdb_blueprint_catalog = differentContents.scmdb_blueprint_catalog
    .map((row, i) => ({ ...row, product_name: `synthetic other content ${i}` }))
  const earlierState = syntheticTables({ created_at: '2026-11-11T00:00:00Z', updated_at: '2026-11-11T00:00:00Z' })
  for (const tables of [differentContents, earlierState]) {
    const { client } = tableClient(tables)
    const r = await exec(['--postcheck', ...bind(), '--dataset-id', DATASET_ID], { createClient: async () => client })
    assert.equal(r.code, 0)
    assert.match(r.out, /state comparison \(limited\): MATCH/)
    assert.match(r.out, /row contents and payload hash are not compared/)
    assert.match(r.out, /does not confirm that any call committed or did not commit/)
    assert.doesNotMatch(r.out, /PASS|COMMITTED|confirmed|payload: valid/)
  }
})

test('WP-C: mode and argument combinations are rejected before any client exists', async () => {
  for (const argv of [
    ['--apply', '--postcheck', ...bind()],
    ['--dataset-id', DATASET_ID],
    ['--apply', ...bind(), '--dataset-id', DATASET_ID],
    ['--postcheck', ...bind(), '--dataset-id', 'not-a-uuid'],
    ['--expect-target', TARGET],
    ['--postcheck=yes', ...bind()],
  ]) {
    const client = rpcClient(async () => ({ data: DATASET_ID, error: null }))
    const r = await exec(argv, { createClient: client.createClient })
    assert.equal(r.code, 2, argv.join(' '))
    assert.equal(client.created.length, 0)
  }
})
