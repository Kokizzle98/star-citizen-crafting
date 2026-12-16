#!/usr/bin/env node
// Owner-side runner for the LIVE SCMDB blueprint catalog sync (Blueprint
// Ownership / Tracking PR 3, runner gates of K1 work package WP-C).
//
//   Dry run (default, no network, no database, no secret needed):
//     node scripts/sync-scmdb-blueprint-catalog.mjs
//   It prints the SHA-256 of the reproducibly serialized payload, which the
//   owner binds for the write.
//
//   Apply (a database mutation: on Production it needs its own explicit
//   owner GO, DB-ENV-04):
//     node --env-file=.env.local scripts/sync-scmdb-blueprint-catalog.mjs \
//       --apply --expect-version 4.10.3-live.13220821 \
//       --expect-payload-sha256 <64 hex> --expect-target "<target display name>"
//
//   Read-only, limited state comparison (same bindings, no write):
//     node --env-file=.env.local scripts/sync-scmdb-blueprint-catalog.mjs \
//       --postcheck --expect-version ... --expect-payload-sha256 ... --expect-target "..."
//
// The runner reads only the repository-pinned LIVE mirror in data/scmdb/,
// builds the payload with lib/blueprints/blueprint-sync-payload.ts and, with
// --apply, makes exactly one call: the RPC sync_scmdb_blueprint_catalog().
// It never writes a table directly and never retries. Every gate (version,
// payload hash, target display name) is checked before a client exists; the
// payload hash is checked again immediately before the call. Any error,
// invalid or missing answer of the RPC is reported as status UNKNOWN and
// an organizational retry block applies: --apply must not be run again until
// the owner decides. The runner does not enforce this across runs (no
// persistent lock); it only never retries within a run. The server may still
// commit after a lost answer.
// --postcheck is only a limited read-only comparison (dataset row, ACTIVE
// state, row counts; separate reads, no consistent snapshot). It confirms
// neither the stored row contents nor the outcome of a call, so it never
// turns UNKNOWN into a decided status.
// The service_role secret (SUPABASE_SECRET_KEY) is read only on the apply and
// postcheck paths, is never printed and stays on the owner's machine. This
// file must never be imported by app/**, components/** or any other bundled
// code.

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const DEFAULT_ROOT = new URL('../', import.meta.url)
const SYNC_RPC = 'sync_scmdb_blueprint_catalog'

const DATASETS_TABLE = 'scmdb_blueprint_datasets'
const CATALOG_TABLE = 'scmdb_blueprint_catalog'
const REWARDS_TABLE = 'scmdb_blueprint_reward_sources'
const TARGET_NAME_ENV = 'VECTOR_SUPABASE_TARGET_NAME'
const RPC_TIMEOUT_MS = 300_000

// 0: success / comparison MATCH. 1: definite failure / comparison MISMATCH.
// 2: usage error or gate refusal, always before any client exists.
// 3: UNKNOWN, the database state is not known and must be checked read-only.
const EXIT_OK = 0
const EXIT_FAILED = 1
const EXIT_USAGE = 2
const EXIT_UNKNOWN = 3

const SHA256_HEX = /^[0-9a-f]{64}$/

const COMPARISON_LIMITS = 'limits: dataset row, ACTIVE state and row counts only; row contents and payload hash are not ' +
  'compared; separate reads, no consistent snapshot; this does not confirm that any call committed or did not commit, ' +
  'and an UNKNOWN operation stays UNKNOWN'

// --- TypeScript module loading (no build step, no runtime dependency) -------

/**
 * Loads a repository TypeScript module by transpiling it and its relative
 * imports. Type-only imports disappear during transpilation; value imports
 * are rewritten to the transpiled dependency.
 */
async function loadTsModule(root, relativePath, cache = new Map()) {
  if (cache.has(relativePath)) return cache.get(relativePath)
  const source = await readFile(new URL(relativePath, root), 'utf8')
  let output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const specifiers = new Set([...output.matchAll(/from\s+(['"])(\.{1,2}\/[^'"]+)\1/g)].map(m => m[2]))
  for (const specifier of specifiers) {
    const dependency = path.posix.join(path.posix.dirname(relativePath), `${specifier}.ts`)
    const url = await loadTsModule(root, dependency, cache)
    output = output.replaceAll(`'${specifier}'`, JSON.stringify(url)).replaceAll(`"${specifier}"`, JSON.stringify(url))
  }
  const url = `data:text/javascript;base64,${Buffer.from(output).toString('base64')}`
  cache.set(relativePath, url)
  return url
}

export async function loadBlueprintSyncModules(root = DEFAULT_ROOT) {
  const cache = new Map()
  const load = async file => import(await loadTsModule(root, file, cache))
  const [dataset, rewards, payload] = await Promise.all([
    load('lib/blueprints/blueprint-dataset.ts'),
    load('lib/blueprints/blueprint-reward-extractor.ts'),
    load('lib/blueprints/blueprint-sync-payload.ts'),
  ])
  return {
    prepareScmdbBlueprintDataset: dataset.prepareScmdbBlueprintDataset,
    extractScmdbBlueprintRewards: rewards.extractScmdbBlueprintRewards,
    unresolvedRewardBlueprints: rewards.unresolvedRewardBlueprints,
    buildScmdbBlueprintSyncPayload: payload.buildScmdbBlueprintSyncPayload,
    // Policy-free field mapping, exposed for database contract tests only;
    // run() never calls it.
    mapScmdbBlueprintSyncRows: payload.mapScmdbBlueprintSyncRows,
    SCMDB_BLUEPRINT_LIVE_SYNC_PIN: payload.SCMDB_BLUEPRINT_LIVE_SYNC_PIN,
  }
}

/** Reads one channel of the mirrored SCMDB data through the PR 1 readers. */
export async function readScmdbBlueprintChannel(channel, { root = DEFAULT_ROOT, modules } = {}) {
  const m = modules ?? await loadBlueprintSyncModules(root)
  const readJson = async file => JSON.parse(await readFile(new URL(`data/scmdb/${file}`, root), 'utf8'))
  const manifest = await readJson('latest.json')
  const files = manifest?.channels?.[String(channel).toLowerCase()]?.files
  if (!files) throw new Error('SCMDB_BLUEPRINT_SYNC_MANIFEST_CHANNEL_MISSING')
  const catalog = m.prepareScmdbBlueprintDataset(manifest, await readJson(files.crafting_blueprints), channel)
  const rewards = m.extractScmdbBlueprintRewards(manifest, await readJson(files.merged), channel)
  return { catalog, rewards }
}

/** Builds the payload of the repository-pinned LIVE dataset; fails closed. */
export async function buildPinnedLivePayload({ root = DEFAULT_ROOT, modules } = {}) {
  const m = modules ?? await loadBlueprintSyncModules(root)
  const { catalog, rewards } = await readScmdbBlueprintChannel('LIVE', { root, modules: m })
  return { payload: m.buildScmdbBlueprintSyncPayload(catalog, rewards), pin: m.SCMDB_BLUEPRINT_LIVE_SYNC_PIN }
}

// --- Reproducible payload serialization --------------------------------------

/**
 * Serializes a value to canonical JSON: object keys sorted by UTF-16 code
 * unit order, array order kept, no whitespace, standard JSON string and
 * number formatting. The same payload always gives the same bytes, whatever
 * the key insertion order. Fails closed on anything JSON cannot represent
 * exactly (undefined, functions, non-finite numbers, non-plain objects).
 */
export function canonicalJson(value) {
  if (value === null) return 'null'
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false'
    case 'string':
      return JSON.stringify(value)
    case 'number':
      if (!Number.isFinite(value)) throw new Error('SCMDB_BLUEPRINT_PAYLOAD_NOT_SERIALIZABLE: non-finite number')
      return JSON.stringify(value)
    case 'object': {
      if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
      const proto = Object.getPrototypeOf(value)
      if (proto !== Object.prototype && proto !== null) {
        throw new Error('SCMDB_BLUEPRINT_PAYLOAD_NOT_SERIALIZABLE: non-plain object')
      }
      const keys = Object.keys(value).sort()
      return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
    }
    default:
      throw new Error(`SCMDB_BLUEPRINT_PAYLOAD_NOT_SERIALIZABLE: ${typeof value}`)
  }
}

/** The canonical UTF-8 bytes of a payload and their SHA-256 (64 lowercase hex). */
export function serializeSyncPayload(payload) {
  const bytes = Buffer.from(canonicalJson(payload), 'utf8')
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') }
}

// --- Command line ------------------------------------------------------------

export function parseArgs(argv) {
  const options = {
    apply: false,
    postcheck: false,
    expectVersion: null,
    expectPayloadSha256: null,
    expectTarget: null,
    datasetId: null,
    channel: 'LIVE',
    help: false,
  }
  const args = [...argv]
  const value = (flag, inline) => {
    if (inline !== undefined) return inline
    const next = args.shift()
    if (next === undefined || next.startsWith('--')) throw new Error(`USAGE: ${flag} needs a value`)
    return next
  }
  while (args.length) {
    const arg = args.shift()
    const [flag, inline] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined]
    switch (flag) {
      case '--apply':
      case '--postcheck':
        if (inline !== undefined) throw new Error(`USAGE: ${flag} takes no value`)
        options[flag === '--apply' ? 'apply' : 'postcheck'] = true
        break
      case '--expect-version':
        options.expectVersion = value(flag, inline)
        break
      case '--expect-payload-sha256':
        options.expectPayloadSha256 = value(flag, inline)
        break
      case '--expect-target':
        options.expectTarget = value(flag, inline)
        break
      case '--dataset-id':
        options.datasetId = value(flag, inline)
        break
      case '--channel':
        options.channel = value(flag, inline)
        break
      case '--help':
      case '-h':
        options.help = true
        break
      default:
        throw new Error(`USAGE: unknown argument ${JSON.stringify(arg)}`)
    }
  }
  return options
}

const HELP = `Usage:
  node scripts/sync-scmdb-blueprint-catalog.mjs [--expect-payload-sha256 <64 hex>]
      Dry run: reads the pinned LIVE mirror, builds and validates the payload
      and prints its SHA-256. No network, no database, no secret.

  node --env-file=.env.local scripts/sync-scmdb-blueprint-catalog.mjs --apply \\
      --expect-version <version> --expect-payload-sha256 <64 hex> --expect-target "<display name>"
      Calls only the RPC ${SYNC_RPC}() with the service_role secret, once, without retry.
      A Production write needs a separate explicit owner GO (DB-ENV-04).
      Requires NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY and ${TARGET_NAME_ENV}
      (the display name of the project the URL belongs to, set by the owner).

  node --env-file=.env.local scripts/sync-scmdb-blueprint-catalog.mjs --postcheck \\
      --expect-version <version> --expect-payload-sha256 <64 hex> --expect-target "<display name>" [--dataset-id <uuid>]
      Read-only, limited state comparison: dataset row, ACTIVE state and row counts
      against the bound payload. Not a check of row contents and not a confirmation
      that a call committed; separate reads, no consistent snapshot. Writes nothing.

Exit codes: 0 success / MATCH, 1 failed / MISMATCH, 2 usage or gate refusal (no client created),
3 UNKNOWN (operation status not known: never repeat --apply; a later comparison does not decide it).

LIVE only. PTU is rejected.`

async function defaultCreateClient(url, key) {
  const { createClient } = await import('@supabase/supabase-js')
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const shellQuote = text => `"${String(text).replace(/(["\\$`])/g, '\\$1')}"`

/** The read-only state comparison command line for the same bindings. */
function postcheckCommand(options, datasetId) {
  return ['node --env-file=.env.local scripts/sync-scmdb-blueprint-catalog.mjs --postcheck',
    `--expect-version ${options.expectVersion}`,
    `--expect-payload-sha256 ${options.expectPayloadSha256}`,
    `--expect-target ${shellQuote(options.expectTarget)}`,
    ...(datasetId ? [`--dataset-id ${datasetId}`] : [])].join(' ')
}

/**
 * The only table access of the runner: a read-only select with equality
 * filters, used by the postcheck. There is no write path besides the RPC.
 */
async function selectRows(client, table, columns, filters, { countOnly = false } = {}) {
  let query = countOnly
    ? client.from(table).select(columns, { count: 'exact', head: true })
    : client.from(table).select(columns)
  for (const [column, expected] of Object.entries(filters)) query = query.eq(column, expected)
  const { data, error, count } = await query
  if (error) throw new Error(`SCMDB_BLUEPRINT_POSTCHECK_READ_FAILED: ${[error.code, error.message].filter(Boolean).join(' ')}`)
  if (countOnly) {
    if (!Number.isInteger(count)) throw new Error('SCMDB_BLUEPRINT_POSTCHECK_READ_FAILED: no count')
    return count
  }
  if (!Array.isArray(data)) throw new Error('SCMDB_BLUEPRINT_POSTCHECK_READ_FAILED: no rows')
  return data
}

const DATASET_COLUMNS = 'id,status,catalog_source_file,reward_source_file,blueprint_total,blueprint_valid,' +
  'blueprint_review_required,reward_total,duplicate_source_rows'

/**
 * Limited read-only comparison of the stored dataset with the bound payload:
 * dataset row, ACTIVE state and row counts only. It does not compare row
 * contents or a payload hash, so an earlier or different dataset with the
 * same figures also matches. It is no proof of a commit and no snapshot.
 * Returns the list of checks; each is { name, expected, actual, pass }.
 */
export async function postcheckDataset(client, payload, { datasetId = null } = {}) {
  const checks = []
  const check = (name, expected, actual) => checks.push({ name, expected, actual, pass: expected === actual })
  const identity = { source: payload.p_source, channel: payload.p_channel, version: payload.p_version }
  const rows = await selectRows(client, DATASETS_TABLE, DATASET_COLUMNS, identity)
  check('dataset rows for source/channel/version', 1, rows.length)
  if (rows.length !== 1) return checks
  const [row] = rows
  if (datasetId !== null) check('dataset id', datasetId, row.id)
  check('status', 'ACTIVE', row.status)
  check('catalog_source_file', payload.p_catalog_source_file, row.catalog_source_file)
  check('reward_source_file', payload.p_reward_source_file, row.reward_source_file)
  for (const field of ['blueprint_total', 'blueprint_valid', 'blueprint_review_required', 'reward_total', 'duplicate_source_rows']) {
    check(field, payload[`p_${field}`], row[field])
  }
  const active = await selectRows(client, DATASETS_TABLE, 'id', { source: payload.p_source, channel: payload.p_channel, status: 'ACTIVE' })
  check('ACTIVE datasets in channel', 1, active.length)
  check('ACTIVE dataset is this dataset', row.id, active.length === 1 ? active[0].id : null)
  check('stored catalog rows', payload.p_blueprint_total,
    await selectRows(client, CATALOG_TABLE, 'dataset_id', { dataset_id: row.id }, { countOnly: true }))
  check('stored reward rows', payload.p_reward_total,
    await selectRows(client, REWARDS_TABLE, 'dataset_id', { dataset_id: row.id }, { countOnly: true }))
  return checks
}

/** Calls the RPC once with a time limit; never retries. */
async function callSyncRpcOnce(client, args, timeoutMs) {
  const controller = new AbortController()
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error(`no answer within ${timeoutMs} ms`))
    }, timeoutMs)
  })
  try {
    let request = client.rpc(SYNC_RPC, args)
    if (request && typeof request.abortSignal === 'function') request = request.abortSignal(controller.signal)
    return await Promise.race([Promise.resolve(request), timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Runs the sync command. All side effects are injected so that the contract
 * can be tested without network or database. Returns the process exit code.
 */
export async function run({
  argv = [],
  env = {},
  stdout = process.stdout,
  stderr = process.stderr,
  createClient = defaultCreateClient,
  root = DEFAULT_ROOT,
  rpcTimeoutMs = RPC_TIMEOUT_MS,
} = {}) {
  let secret = ''
  const redact = text => {
    const s = String(text)
    return secret ? s.split(secret).join('[REDACTED]') : s
  }
  const out = text => stdout.write(`${redact(text)}\n`)
  const err = text => stderr.write(`${redact(text)}\n`)

  let options
  try {
    options = parseArgs(argv)
  } catch (error) {
    err(error.message)
    err(HELP)
    return EXIT_USAGE
  }
  if (options.help) {
    out(HELP)
    return EXIT_OK
  }
  if (options.channel !== 'LIVE') {
    err(`SCMDB_BLUEPRINT_SYNC_CHANNEL_UNSUPPORTED: only LIVE is supported (got ${JSON.stringify(options.channel)}); PTU is out of scope`)
    return EXIT_USAGE
  }
  if (options.apply && options.postcheck) {
    err('USAGE: --apply and --postcheck are mutually exclusive')
    return EXIT_USAGE
  }
  const connected = options.apply || options.postcheck
  const mode = options.apply ? '--apply' : '--postcheck'
  if (!connected) {
    if (options.expectVersion !== null || options.expectTarget !== null) {
      err('USAGE: --expect-version and --expect-target are only valid together with --apply or --postcheck')
      return EXIT_USAGE
    }
  }
  if (options.datasetId !== null && !options.postcheck) {
    err('USAGE: --dataset-id is only valid together with --postcheck')
    return EXIT_USAGE
  }
  if (options.datasetId !== null && !UUID.test(options.datasetId)) {
    err('USAGE: --dataset-id needs a UUID')
    return EXIT_USAGE
  }
  if (options.expectPayloadSha256 !== null && !SHA256_HEX.test(options.expectPayloadSha256)) {
    err('SCMDB_BLUEPRINT_SYNC_PAYLOAD_SHA256_INVALID: --expect-payload-sha256 needs the full SHA-256 (64 lowercase hex characters); a shortened or other value is never accepted')
    return EXIT_USAGE
  }

  try {
    const modules = await loadBlueprintSyncModules(root)
    const pin = modules.SCMDB_BLUEPRINT_LIVE_SYNC_PIN

    let url = ''
    let targetName = ''
    if (connected) {
      if (options.expectVersion === null) {
        err(`USAGE: ${mode} requires --expect-version ${pin.version}`)
        return EXIT_USAGE
      }
      if (options.expectVersion !== pin.version) {
        err(`SCMDB_BLUEPRINT_SYNC_VERSION_MISMATCH: expected ${JSON.stringify(options.expectVersion)}, repository pin is ${JSON.stringify(pin.version)}`)
        return EXIT_USAGE
      }
      if (options.expectPayloadSha256 === null) {
        err(`USAGE: ${mode} requires --expect-payload-sha256 <64 hex> (printed by the dry run)`)
        return EXIT_USAGE
      }
      if (options.expectTarget === null || !options.expectTarget.trim()) {
        err(`USAGE: ${mode} requires --expect-target "<target display name>"`)
        return EXIT_USAGE
      }
      url = typeof env.NEXT_PUBLIC_SUPABASE_URL === 'string' ? env.NEXT_PUBLIC_SUPABASE_URL.trim() : ''
      secret = typeof env.SUPABASE_SECRET_KEY === 'string' ? env.SUPABASE_SECRET_KEY.trim() : ''
      targetName = typeof env[TARGET_NAME_ENV] === 'string' ? env[TARGET_NAME_ENV].trim() : ''
      const missing = [!url && 'NEXT_PUBLIC_SUPABASE_URL', !secret && 'SUPABASE_SECRET_KEY', !targetName && TARGET_NAME_ENV].filter(Boolean)
      if (missing.length) {
        err(`SUPABASE_SERVER_ENV_MISSING: ${missing.join(', ')}`)
        return EXIT_USAGE
      }
      // Target identity: the display name declared for this URL must match
      // the bound name exactly (no trimming, case folding or prefix match of
      // the expected value).
      if (targetName !== options.expectTarget) {
        err(`SCMDB_BLUEPRINT_SYNC_TARGET_MISMATCH: expected target ${JSON.stringify(options.expectTarget)}, environment declares ${JSON.stringify(targetName)}; nothing was called`)
        return EXIT_USAGE
      }
    }

    // Build, validate and hash before any client exists; a failure stops here.
    const { payload } = await buildPinnedLivePayload({ root, modules })
    if (payload.p_version !== pin.version) throw new Error('SCMDB_BLUEPRINT_PAYLOAD_PIN_MISMATCH')
    const serialized = serializeSyncPayload(payload)
    if (options.expectPayloadSha256 !== null && serialized.sha256 !== options.expectPayloadSha256) {
      err(`SCMDB_BLUEPRINT_SYNC_PAYLOAD_SHA256_MISMATCH: bound ${options.expectPayloadSha256}, built ${serialized.sha256}; nothing was called`)
      return EXIT_USAGE
    }

    const counts = [
      `blueprints: ${payload.p_blueprint_total} (valid ${payload.p_blueprint_valid}, review required ${payload.p_blueprint_review_required})`,
      `rewards: ${payload.p_reward_total} (duplicate source rows ${payload.p_duplicate_source_rows})`,
    ]

    if (!connected) {
      // Dry run: non-sensitive validation details only.
      out('SCMDB blueprint catalog sync — DRY RUN (no network, no database)')
      out(`channel: ${payload.p_channel}`)
      out(`version: ${payload.p_version}`)
      out(`catalog file: ${payload.p_catalog_source_file}`)
      out(`reward file: ${payload.p_reward_source_file}`)
      counts.forEach(out)
      out(`payload bytes: ${serialized.bytes.length}`)
      out(`payload sha256: ${serialized.sha256}`)
      if (options.expectPayloadSha256 !== null) out('payload sha256: matches the bound value')
      out('payload: valid')
      out(`Writing needs a separate owner GO and: --apply --expect-version ${pin.version} --expect-payload-sha256 ${serialized.sha256} --expect-target "<target display name>"`)
      return EXIT_OK
    }

    out(`target: ${targetName} (matches --expect-target)`)
    out(`payload sha256: ${serialized.sha256} (matches the bound value)`)

    if (options.postcheck) {
      const client = await createClient(url, secret)
      let checks
      try {
        checks = await postcheckDataset(client, payload, { datasetId: options.datasetId })
      } catch (error) {
        err(error instanceof Error ? error.message : 'SCMDB_BLUEPRINT_POSTCHECK_READ_FAILED')
        out('state comparison (limited): NOT AVAILABLE (read failed; nothing was written)')
        out(COMPARISON_LIMITS)
        return EXIT_UNKNOWN
      }
      for (const c of checks) {
        out(`${c.pass ? 'MATCH' : 'MISMATCH'} ${c.name}: expected ${JSON.stringify(c.expected)}, actual ${JSON.stringify(c.actual)}`)
      }
      const match = checks.every(c => c.pass)
      out(`state comparison (limited): ${match ? 'MATCH' : 'MISMATCH'}`)
      out(COMPARISON_LIMITS)
      return match ? EXIT_OK : EXIT_FAILED
    }

    // Apply: exactly the hashed bytes are sent. They are parsed back and
    // hashed again immediately before the call; any difference stops.
    const client = await createClient(url, secret)
    const args = JSON.parse(serialized.bytes.toString('utf8'))
    if (serializeSyncPayload(args).sha256 !== options.expectPayloadSha256) {
      err('SCMDB_BLUEPRINT_SYNC_PAYLOAD_SHA256_MISMATCH: payload changed before the call; nothing was called')
      return EXIT_USAGE
    }

    const unknown = reason => {
      err(`SCMDB_BLUEPRINT_SYNC_STATUS_UNKNOWN: ${reason}`)
      err('The call was made once and may or may not have committed; the server may still commit after this point.')
      err('Operation status: UNKNOWN. Do not run --apply again (organizational retry block, not enforced by this runner across runs) until the owner decides on evidence that the operation ended and on its state.')
      err(`A limited read-only state comparison (not a commit proof, not a snapshot) can be taken with: ${postcheckCommand(options)}`)
      return EXIT_UNKNOWN
    }
    let response
    try {
      response = await callSyncRpcOnce(client, args, rpcTimeoutMs)
    } catch (error) {
      return unknown(`no usable answer (${error instanceof Error ? error.message : 'request failed'})`)
    }
    const { data, error } = response ?? {}
    if (error) {
      return unknown(`RPC answered with an error: ${[error.code, error.message].filter(Boolean).join(' ')}`)
    }
    if (typeof data !== 'string' || !UUID.test(data)) {
      return unknown('RPC answered without a valid dataset id')
    }
    out(`dataset id: ${data}`)
    counts.forEach(out)
    out('status: COMMITTED (per RPC answer); limited read-only state comparison:')
    out(postcheckCommand(options, data))
    return EXIT_OK
  } catch (error) {
    err(error instanceof Error ? error.message : 'SCMDB_BLUEPRINT_SYNC_FAILED')
    return EXIT_FAILED
  }
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  process.exitCode = await run({ argv: process.argv.slice(2), env: process.env })
}
