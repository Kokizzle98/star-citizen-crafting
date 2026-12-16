// K1 work package WP-D: package manifest check script.
//
// Checks a K1 package manifest against the PROPOSED draft DB_ENVIRONMENT_GOVERNANCE_V1_4
// (docs/proposed/, sections 3, 4.2, 4.3 and 5) and the plan tests T-05 to T-08 and
// T-33 to T-38. It only reads: the manifest bytes, Git objects of a local repository
// and optionally the local mirror (payload rebuild through the WP-C runner).
// It never writes, never talks to a database or the network, never reads secrets,
// never merges and never decides anything: a PASS is evidence for the owner,
// not a GO. Every uncertainty is a STOP.
//
// PROPOSED, NOT DECIDED: the manifest schema below (field names, hash objects, objects, runner and migration paths,
// expected_deploy_trigger, UTF-8/LF rules) is this script's own proposal. The K1 plan does not fix a
// format. It is no binding package contract and no GO basis until the owner decides a versioned schema.
//
// Manifest file: UTF-8 JSON, LF line ends, no BOM, no field with its own hash
// (the manifest SHA-256 stands only outside, in the GO line).
//
// Hash statements: { "type": "SHA256", "value": "<64 lowercase hex>" } or
// { "type": "GITOID", "algorithm": "sha1", "value": "<40 lowercase hex>" }.
// A field named *_sha256 must hold SHA256, a field named *_gitoid must hold GITOID.
//
// Modes (each mode states the checks it ran; a PASS covers exactly those and nothing else).
// Missing mandatory inputs are STOP, never a smaller PASS. Exit 0 = PASS, 2 = STOP, 1 = usage.
//   --mode bind --manifest <f> --go-line "<line>" --repo <dir> --develop-ref <remote>/<branch>
//        --sql <stepId>=<file> (one per SQL step)
//        Runs: bytes+structure+hashes+self reference+location (manifest), GO line, develop head/tree,
//        bound SQL bytes + analysable-subset classification + object list, and for every OWNER_RPC step
//        the runner file and migration artifacts (Git blobs) and the payload rebuilt through the WP-C runner.
//   --mode continue --manifest <f> --step <id> --state <file>     (T-36, section 5.4; checks the consistency of a
//        caller-supplied state file, not its origin or truth)
//   The runner is executed only from --repo, only at the fixed path scripts/sync-scmdb-blueprint-catalog.mjs, only when its
//   commit is the head of or an ancestor of the live-verified --develop-ref, only when ALL other checks passed (no STOP anywhere).
//   --mode pre-merge  --rehearsal ... --step <id> --develop-ref <r/b> --main-ref <r/b> --merge-method <m>
//   --mode post-merge --rehearsal ... --step <id> --main-ref <r/b>
//   There is no package kind argument: OWNER_MERGE and location are excluded for every package here, and a
//   manifest with OWNER_MERGE is STOP unless --rehearsal is given (WP-I safeguard is not proven, so no
//   package with OWNER_MERGE is executable; rehearsal output says so).
//   Revisions are read from the repository and must be remote-tracking refs (<remote>/<branch>);
//   each is verified against the live remote head (git ls-remote, no ref update) or the check is STOP.
//   There is no way to pass a tree, head, hash of the state or a "proven" flag as an argument.
//   GO line: GO package=<id> workpackage=<id> target="<display name>" manifest-sha256=<64 hex>

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, posix, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const STEP_TYPES = ['SQL', 'OWNER_RPC', 'OWNER_MERGE', 'AUTO_DEPLOY']
export const SEQUENCES = ['DB_FIRST', 'MERGE_FIRST']
export const STEP_STATUSES = ['NOT_STARTED', 'STARTED', 'COMMITTED', 'FAILED', 'UNKNOWN', 'ROLLED_BACK']
const GITOID_LENGTH = { sha1: 40, sha256: 64 }
const HEX_LOWER = /^[0-9a-f]+$/
// Free-text keys are not scanned for location terms (they may state exclusions).
const FREE_TEXT_KEYS = new Set(['note', 'notes', 'description', 'comment', 'reference'])

export const sha256Hex = bytes => createHash('sha256').update(bytes).digest('hex')

const stop = (code, message) => ({ ok: false, code, message })
const result = findings => ({ ok: findings.length === 0, findings })

// --- Hash statements ---------------------------------------------------------------

/** Returns an error message or null. Strict: type, length, lowercase, no shortening. */
export function checkHashStatement(statement, expectedType, where) {
  if (statement === null || typeof statement !== 'object' || Array.isArray(statement)) {
    return `${where}: hash statement must be an object with type and value (bare or shortened strings are never accepted)`
  }
  const { type, value, algorithm } = statement
  if (type !== 'SHA256' && type !== 'GITOID') return `${where}: unknown hash type ${JSON.stringify(type)}`
  if (expectedType && type !== expectedType) return `${where}: hash type ${type} where ${expectedType} is required (types are never mixed)`
  if (typeof value !== 'string') return `${where}: hash value missing`
  if (value !== value.toLowerCase()) return `${where}: hash value must be lowercase`
  if (!HEX_LOWER.test(value)) return `${where}: hash value is not hexadecimal`
  if (type === 'SHA256') {
    if (algorithm !== undefined) return `${where}: SHA256 takes no algorithm field`
    if (value.length !== 64) return `${where}: SHA256 needs 64 hex characters, got ${value.length}`
  } else {
    if (!(algorithm in GITOID_LENGTH)) return `${where}: GITOID must name its algorithm (sha1 or sha256)`
    if (value.length !== GITOID_LENGTH[algorithm]) return `${where}: GITOID (${algorithm}) needs ${GITOID_LENGTH[algorithm]} hex characters, got ${value.length}`
  }
  return null
}

const isStatement = v => v !== null && typeof v === 'object' && !Array.isArray(v) && ('type' in v) && (v.type === 'SHA256' || v.type === 'GITOID' || 'value' in v)

/**
 * Walks the whole manifest. Every hash statement and every *_sha256 / *_gitoid field
 * is checked strictly; hex-looking bare strings are untyped hashes and rejected.
 */
export function checkAllHashes(manifest) {
  const findings = []
  const walk = (node, path) => {
    if (Array.isArray(node)) return node.forEach((v, i) => walk(v, `${path}[${i}]`))
    if (node === null || typeof node !== 'object') {
      if (typeof node === 'string' && /^[0-9a-fA-F]{8,}$/.test(node)) {
        findings.push(stop('HASH_UNTYPED', `${path}: bare hex string looks like a hash without type; use a typed hash statement`))
      }
      return
    }
    if (isStatement(node) && ('value' in node)) {
      const err = checkHashStatement(node, null, path)
      if (err) findings.push(stop('HASH_INVALID', err))
      return
    }
    for (const [key, value] of Object.entries(node)) {
      const here = `${path}.${key}`
      const m = /(?:^|_)(sha256|gitoid)$/.exec(key)
      if (m) {
        const err = checkHashStatement(value, m[1] === 'sha256' ? 'SHA256' : 'GITOID', here)
        if (err) findings.push(stop('HASH_INVALID', err))
        continue
      }
      walk(value, here)
    }
  }
  walk(manifest, '$')
  return findings
}

/** T-38: no field with the manifest's own hash (by name, or by the external hash appearing in the bytes). */
export function checkSelfReference(manifest, bytes) {
  const findings = []
  const walk = (node, path) => {
    if (Array.isArray(node)) return node.forEach((v, i) => walk(v, `${path}[${i}]`))
    if (node === null || typeof node !== 'object') return
    for (const [key, value] of Object.entries(node)) {
      if (/manifest.*(hash|sha|digest|checksum)|(hash|sha|digest|checksum).*manifest/i.test(key)) {
        findings.push(stop('MANIFEST_SELF_REFERENCE', `${path}.${key}: the manifest holds no hash of itself; its SHA-256 stands only outside`))
      }
      walk(value, `${path}.${key}`)
    }
  }
  walk(manifest, '$')
  const own = sha256Hex(bytes)
  if (bytes.toString('utf8').toLowerCase().includes(own)) {
    findings.push(stop('MANIFEST_SELF_REFERENCE', 'the manifest contains its own SHA-256 value'))
  }
  return findings
}

// --- Manifest bytes and structure --------------------------------------------------

export function parseManifestBytes(bytes) {
  if (!Buffer.isBuffer(bytes)) return { error: stop('MANIFEST_BYTES', 'manifest must be given as bytes') }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { error: stop('MANIFEST_BYTES', 'manifest has a BOM') }
  }
  if (bytes.includes(0x0d)) return { error: stop('MANIFEST_BYTES', 'manifest has CR bytes; LF line ends only') }
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return { error: stop('MANIFEST_BYTES', 'manifest is not valid UTF-8') }
  }
  try {
    const manifest = JSON.parse(text)
    if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
      return { error: stop('MANIFEST_STRUCTURE', 'manifest must be a JSON object') }
    }
    return { manifest }
  } catch (e) {
    return { error: stop('MANIFEST_BYTES', `manifest is not valid JSON: ${e.message}`) }
  }
}

const isString = v => typeof v === 'string' && v.trim() !== ''

/** T-33: the first package excludes location sync and location database objects. */
export function checkNoLocation(manifest) {
  const findings = []
  const walk = (node, path) => {
    if (Array.isArray(node)) return node.forEach((v, i) => walk(v, `${path}[${i}]`))
    if (node !== null && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        if (FREE_TEXT_KEYS.has(key)) continue
        if (/locat/i.test(key)) findings.push(stop('LOCATION_IN_PACKAGE', `${path}.${key}: location sync or location objects are excluded from the first K1 package`))
        walk(value, `${path}.${key}`)
      }
    } else if (typeof node === 'string' && /locat/i.test(node)) {
      findings.push(stop('LOCATION_IN_PACKAGE', `${path}: mentions location; location sync or location objects are excluded from the first K1 package`))
    }
  }
  walk(manifest, '$')
  return findings
}

/** Structure, sequence rule, step lines and DEVELOP evidence (sections 3.1, 3.2, 4.2.2). */
export function checkManifestStructure(manifest, { successorInForce = false, rehearsal = false } = {}) {
  const findings = []
  const need = (cond, code, message) => { if (!cond) findings.push(stop(code, message)) }
  for (const key of ['package_id', 'workpackage_id', 'target_display_name']) {
    need(isString(manifest[key]), 'MANIFEST_STRUCTURE', `${key} missing`)
  }
  for (const [key, type] of [['develop_head_gitoid', 'GITOID'], ['develop_tree_gitoid', 'GITOID'], ['base_main_gitoid', 'GITOID']]) {
    const err = checkHashStatement(manifest[key], type, `$.${key}`)
    if (err) findings.push(stop('HASH_INVALID', err))
  }
  // 4.2.2: only the two named sequences; MERGE_FIRST blocked until the successor is in force.
  if (!SEQUENCES.includes(manifest.sequence)) {
    findings.push(stop('SEQUENCE_INVALID', `sequence must be exactly one of ${SEQUENCES.join(', ')}; no other values, mixed forms or exceptions`))
  } else {
    need(Array.isArray(manifest.sequence_basis) && manifest.sequence_basis.length > 0, 'SEQUENCE_BASIS_MISSING', 'sequence_basis (compatibility evidence references) missing')
    if (manifest.sequence === 'MERGE_FIRST' && !successorInForce) {
      findings.push(stop('SEQUENCE_BLOCKED', 'MERGE_FIRST is blocked: the successor to DB-ENV-12 §12.4 is not in force (design/DEVELOP rehearsal only)'))
    }
  }
  // Section 7: a lock window over 60 minutes needs an explicit owner decision bound in the manifest.
  const minutes = manifest.lock_window_minutes
  if (!Number.isFinite(minutes) || minutes < 0) {
    findings.push(stop('LOCK_WINDOW_MISSING', 'lock_window_minutes (estimate) missing or invalid'))
  } else if (minutes > 60) {
    const d = manifest.lock_window_owner_decision
    if (!d || !isString(d.reason) || !isString(d.fallback_path) || !Number.isFinite(d.upper_limit_minutes) || d.upper_limit_minutes < minutes) {
      findings.push(stop('LOCK_WINDOW_OVER_60', 'lock window over 60 minutes without an explicit owner decision (reason, fallback path, upper limit) bound in the manifest'))
    }
  }
  const steps = manifest.steps
  if (!Array.isArray(steps) || steps.length === 0) {
    findings.push(stop('MANIFEST_STRUCTURE', 'steps must be a non-empty ordered list'))
    return findings
  }
  const ids = new Set()
  steps.forEach((step, i) => {
    const p = `$.steps[${i}]`
    if (step === null || typeof step !== 'object') { findings.push(stop('MANIFEST_STRUCTURE', `${p}: step must be an object`)); return }
    need(isString(step.id), 'MANIFEST_STRUCTURE', `${p}.id missing`)
    need(!ids.has(step.id), 'MANIFEST_STRUCTURE', `${p}.id ${step.id} is duplicated`)
    ids.add(step.id)
    need(step.order === i + 1, 'STEP_ORDER', `${p}.order must be ${i + 1} (ordered list, no gaps)`)
    need(STEP_TYPES.includes(step.type), 'STEP_TYPE', `${p}.type must be one of ${STEP_TYPES.join(', ')}`)
    for (const key of ['actor', 'target']) need(isString(step[key]), 'STEP_BINDING', `${p}.${key} missing (partial binding)`)
    need(Array.isArray(step.depends_on), 'STEP_BINDING', `${p}.depends_on missing (dependency statement)`)
    need(typeof step.resumable_after_stop === 'boolean', 'STEP_BINDING', `${p}.resumable_after_stop must be true or false`)
    need(isString(step.expected_state) && isString(step.postcheck), 'STEP_BINDING', `${p}.expected_state and postcheck missing`)
    need(Array.isArray(step.preconditions), 'STEP_BINDING', `${p}.preconditions missing`)
    if (step.resumable_after_stop === true) {
      need(step.independent_of_failed_steps === true, 'STEP_BINDING', `${p}: resumable step must state independence from failed/unknown steps (independent_of_failed_steps: true)`)
    }
    if (step.type === 'SQL' || step.type === 'OWNER_RPC') {
      const key = step.type === 'SQL' ? 'sql_sha256' : 'payload_sha256'
      if (step.type === 'SQL') {
        need(Array.isArray(step.objects) && step.objects.length > 0 && step.objects.every(isString), 'STEP_BINDING', `${p}.objects (database objects the SQL touches) missing`)
        // Effects of referenced objects (functions, views, triggers, rules, policies) cannot be seen from the SQL text.
        // Without a separate, named dependency review covering exactly the objects: STOP. The review is an attestation
        // recorded in the manifest, not something this script verifies.
        const r = step.dependency_review
        const same = r && Array.isArray(r.objects) && Array.isArray(step.objects) && JSON.stringify([...r.objects].map(x => String(x).toLowerCase()).sort()) === JSON.stringify([...step.objects].map(x => String(x).toLowerCase()).sort())
        if (!r || r.result !== 'PASS' || !/^\d{4}-\d{2}-\d{2}$/.test(r.date ?? '') || !isString(r.scope) || !same) {
          findings.push(stop('SQL_EFFECTS_UNVERIFIED', `${p}.dependency_review needs result PASS, date, scope and exactly the step's objects: indirect effects (functions, views, triggers) are not visible from SQL text, so no exclusion is claimed without it`))
        }
      }
      const err = checkHashStatement(step[key], 'SHA256', `${p}.${key}`)
      if (err) findings.push(stop('HASH_INVALID', err))
      const ev = step.develop_evidence
      if (!ev || ev.result !== 'PASS' || !/^\d{4}-\d{2}-\d{2}$/.test(ev.date ?? '') || checkHashStatement(ev.sha256, 'SHA256', `${p}.develop_evidence.sha256`) !== null) {
        findings.push(stop('DEVELOP_EVIDENCE_MISSING', `${p}.develop_evidence needs result PASS, a date and the SHA256 of the same block`))
      } else if (step[key]?.value !== ev.sha256.value) {
        findings.push(stop('DEVELOP_EVIDENCE_MISMATCH', `${p}: DEVELOP evidence covers other bytes than the bound step (not the same hash)`))
      }
    }
    if (step.type === 'OWNER_RPC') {
      for (const key of ['runner_commit_gitoid', 'runner_file_gitoid', 'runner_file_sha256', 'migration_sha256', 'payload_sha256']) {
        const err = checkHashStatement(step[key], key.endsWith('sha256') ? 'SHA256' : 'GITOID', `${p}.${key}`)
        if (err) findings.push(stop('HASH_INVALID', err))
      }
      need(isString(step.rpc) && step.rpc.startsWith('public.'), 'STEP_BINDING', `${p}.rpc must be schema-qualified`)
      need(isString(step.expect_version), 'STEP_BINDING', `${p}.expect_version missing`)
      need(isString(step.runner_file_path) && isString(step.migration_file_path) && isString(step.mirror_manifest_path), 'STEP_BINDING', `${p}.runner_file_path, migration_file_path and mirror_manifest_path missing`)
      if (!Array.isArray(step.payload_inputs) || step.payload_inputs.length === 0) {
        findings.push(stop('STEP_BINDING', `${p}.payload_inputs missing: every file the payload rebuild reads (runner, TypeScript modules, mirror data, lock file) must be bound`))
      } else {
        step.payload_inputs.forEach((x, k) => {
          need(isString(x?.path), 'STEP_BINDING', `${p}.payload_inputs[${k}].path missing`)
          const err = checkHashStatement(x?.sha256, 'SHA256', `${p}.payload_inputs[${k}].sha256`)
          if (err) findings.push(stop('HASH_INVALID', err))
        })
      }
    }
    if (step.type === 'OWNER_MERGE') {
      need(rehearsal === true, 'OWNER_MERGE_NOT_EXECUTABLE', `${p}: OWNER_MERGE is not executable (WP-I safeguard unproven; the first K1 package excludes it); allowed only as an explicit rehearsal`)
      need(Number.isInteger(step.pr_number), 'STEP_BINDING', `${p}.pr_number missing`)
      need(isString(step.expected_deploy_trigger), 'STEP_BINDING', `${p}.expected_deploy_trigger missing (an unknown deploy trigger blocks the merge)`)
      need(['merge', 'squash', 'rebase'].includes(step.merge_method), 'STEP_BINDING', `${p}.merge_method must be merge, squash or rebase`)
      for (const key of ['develop_head_gitoid', 'develop_tree_gitoid', 'base_main_gitoid', 'expected_merge_tree_gitoid']) {
        const err = checkHashStatement(step[key], 'GITOID', `${p}.${key}`)
        if (err) findings.push(stop('HASH_INVALID', err))
      }
    }
  })
  steps.forEach((step, i) => {
    for (const dep of step?.depends_on ?? []) {
      need(ids.has(dep) && dep !== step.id, 'STEP_BINDING', `$.steps[${i}].depends_on references unknown step ${JSON.stringify(dep)}`)
    }
  })
  return findings
}

/** Full static check of the manifest bytes: bytes, structure, hashes, self reference, location. */
export function checkManifest(bytes, options = {}) {
  const parsed = parseManifestBytes(bytes)
  if (parsed.error) return { ok: false, findings: [parsed.error], manifest: null, sha256: sha256Hex(bytes) }
  const { manifest } = parsed
  const findings = [
    ...checkManifestStructure(manifest, options),
    ...checkAllHashes(manifest),
    ...checkSelfReference(manifest, bytes),
    ...checkNoLocation(manifest),
  ]
  // Report each message once.
  const seen = new Set()
  const unique = findings.filter(f => !seen.has(f.message) && seen.add(f.message))
  return { ok: unique.length === 0, findings: unique, manifest, sha256: sha256Hex(bytes) }
}

// --- GO line (T-05, T-34) ----------------------------------------------------------

/** The GO line binds package, workpackage, target and the full external manifest SHA-256. */
export function checkGoLine(goLine, manifestBytes, manifest) {
  const findings = []
  const m = /^GO package=(\S+) workpackage=(\S+) target="([^"]+)" manifest-sha256=(\S+)$/.exec(String(goLine))
  if (!m) return [stop('GO_LINE_FORMAT', 'GO line does not match: GO package=<id> workpackage=<id> target="<name>" manifest-sha256=<64 hex>')]
  const [, pkg, wp, target, hash] = m
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    findings.push(stop('GO_HASH_NOT_FULL', 'GO line carries a shortened, uppercase or malformed manifest hash; a prefix binds nothing'))
  } else if (hash !== sha256Hex(manifestBytes)) {
    findings.push(stop('GO_HASH_MISMATCH', 'manifest bytes differ from the manifest bound in the GO line; package invalid, new GO needed'))
  }
  if (manifest) {
    if (pkg !== manifest.package_id) findings.push(stop('GO_PACKAGE_MISMATCH', 'package ID in the GO line differs from the manifest'))
    if (wp !== manifest.workpackage_id) findings.push(stop('GO_WORKPACKAGE_MISMATCH', 'workpackage ID in the GO line differs from the manifest'))
    if (target !== manifest.target_display_name) findings.push(stop('GO_TARGET_MISMATCH', 'target display name in the GO line differs from the manifest'))
  }
  return findings
}

// --- Bound bytes (T-06) ------------------------------------------------------------

/** Bytes about to be executed must match the bound SHA256 exactly. */
export function checkBoundBytes(step, bytes) {
  const key = step.type === 'SQL' ? 'sql_sha256' : step.type === 'OWNER_RPC' ? 'payload_sha256' : null
  if (!key) return [stop('BOUND_BYTES_TYPE', `step ${step.id} (${step.type}) binds no executable bytes`)]
  const actual = sha256Hex(bytes)
  return actual === step[key]?.value ? [] : [stop('BOUND_BYTES_MISMATCH', `step ${step.id}: executed bytes (${actual}) differ from the bound ${key}; abort, nothing runs`)]
}

// --- Git (read-only; blobs through the object database, never the working copy) ------

export function gitReader(repo = '.') {
  const run = (args, input) => execFileSync('git', ['-C', repo, ...args], { encoding: 'buffer', input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
  const text = args => run(args).toString('utf8').trim()
  return {
    revParse: rev => text(['rev-parse', '--verify', '--end-of-options', rev]),
    objectFormat: () => text(['rev-parse', '--show-object-format']),
    treeOf: commit => text(['rev-parse', '--verify', '--end-of-options', `${commit}^{tree}`]),
    blobOid: (commit, path) => text(['rev-parse', '--verify', '--end-of-options', `${commit}:${path}`]),
    blobBytes: oid => run(['cat-file', 'blob', oid]),
    // Merge result of two commits, computed locally without publication or ref update.
    mergeTree: (a, b) => text(['merge-tree', '--write-tree', a, b]).split('\n')[0],
    lsRemote: (remote, branch) => text(['ls-remote', '--exit-code', remote, `refs/heads/${branch}`]).split(/\s+/)[0],
    remoteTrackingExists: (remote, branch) => { try { run(['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${branch}^{commit}`]); return true } catch { return false } },
    isAncestor: (a, b) => { try { run(['merge-base', '--is-ancestor', a, b]); return true } catch (e) { if (e.status === 1) return false; throw e } },
    commitsBetween: (from, to) => text(['rev-list', `${from}..${to}`]).split('\n').filter(Boolean),
  }
}

/**
 * Origin and freshness of a revision (T-35): `ref` must be a remote-tracking ref `<remote>/<branch>`
 * and equal the live remote head (git ls-remote; no ref is updated). Anything else, including a
 * failing remote call, is STOP: a stale or unverifiable local ref is never a basis.
 * Returns { findings, commit }.
 */
export function resolveFreshRef(git, ref) {
  const m = /^([^/\s]+)\/(\S+)$/.exec(String(ref))
  if (!m || ref.startsWith('refs/')) return { findings: [stop('REF_NOT_REMOTE_TRACKING', `${ref}: use a remote-tracking ref <remote>/<branch>; local branches carry no proof of currency`)], commit: null }
  const [, remote, branch] = m
  if (!git.remoteTrackingExists(remote, branch)) return { findings: [stop('REF_NOT_REMOTE_TRACKING', `${ref} is not a remote-tracking ref of this repository`)], commit: null }
  const local = git.revParse(`refs/remotes/${remote}/${branch}`)
  let live
  try { live = git.lsRemote(remote, branch) } catch (e) {
    return { findings: [stop('REF_FRESHNESS_UNKNOWN', `${ref}: live remote head could not be read (${String(e.message).split('\n')[0]}); currency not proven`)], commit: null }
  }
  if (live !== local) return { findings: [stop('REF_STALE', `${ref} is ${local} locally but ${live} on the remote; fetch and repeat the check`)], commit: null }
  return { findings: [], commit: local }
}

/** T-07: the develop head (and tree) must still be the bound ones; otherwise the package is invalid. */
export function checkDevelopBinding(manifest, git, developRef) {
  const findings = []
  const fresh = resolveFreshRef(git, developRef)
  if (fresh.findings.length) return fresh.findings
  const head = fresh.commit
  if (head !== manifest.develop_head_gitoid?.value) {
    findings.push(stop('DEVELOP_HEAD_CHANGED', `develop head is ${head}, bound ${manifest.develop_head_gitoid?.value}; package invalid, a new DEVELOP run is required`))
  }
  const tree = git.treeOf(head)
  if (tree !== manifest.develop_tree_gitoid?.value) {
    findings.push(stop('DEVELOP_TREE_CHANGED', `develop tree is ${tree}, bound ${manifest.develop_tree_gitoid?.value}; package invalid`))
  }
  const algorithm = git.objectFormat()
  for (const key of ['develop_head_gitoid', 'develop_tree_gitoid', 'base_main_gitoid']) {
    if (manifest[key]?.algorithm !== algorithm) findings.push(stop('GITOID_ALGORITHM', `${key} states ${manifest[key]?.algorithm}, repository uses ${algorithm}`))
  }
  return findings
}

/** Runner (or migration) file bound as GITOID and SHA256, read from the commit's Git blob. */
export function checkGitArtifact(git, commit, path, { gitoid, sha256 }, label) {
  const findings = []
  const oid = git.blobOid(commit, path)
  if (gitoid && oid !== gitoid.value) findings.push(stop('ARTIFACT_GITOID_MISMATCH', `${label}: blob ${oid} differs from the bound GITOID`))
  if (sha256 && sha256Hex(git.blobBytes(oid)) !== sha256.value) findings.push(stop('ARTIFACT_SHA256_MISMATCH', `${label}: blob bytes differ from the bound SHA256`))
  return findings
}

// --- OWNER_MERGE gates (T-08, T-35); only checks, never a merge ----------------------

/**
 * Before the merge. `observed` holds the read-only facts immediately before the merge:
 * { developHead, developTree, mainHead, expectedMergeTree, mergeMethod,
 *   extraCommitsOnDevelop, extraCommitsOnMain, deployTriggerKnown }
 * `safeguard` must prove the chosen WP-I safeguard; without it OWNER_MERGE is not executable.
 */
export function checkPreMerge(step, observed, { safeguardProven = false } = {}) {
  const findings = []
  const bad = (code, message) => findings.push(stop(code, message))
  if (!safeguardProven) bad('MERGE_SAFEGUARD_UNPROVEN', 'OWNER_MERGE is not executable until WP-I has proven the chosen safeguard (binding, deploy hold, lock window)')
  if (observed.developHead !== step.develop_head_gitoid?.value) bad('MERGE_DEVELOP_HEAD', 'develop head differs from the bound head: no merge, package invalid')
  if (observed.developTree !== step.develop_tree_gitoid?.value) bad('MERGE_DEVELOP_TREE', 'develop tree differs from the bound tree: no merge, package invalid')
  if (observed.mainHead !== step.base_main_gitoid?.value) bad('MERGE_BASE', 'main head differs from the bound base: no merge, package invalid')
  if (observed.expectedMergeTree !== step.expected_merge_tree_gitoid?.value) bad('MERGE_TREE', 'expected merge tree (main + develop, computed locally) differs from the bound tree: no merge')
  if (observed.mergeMethod !== step.merge_method) bad('MERGE_METHOD', 'merge method of the owner differs from the manifest: no merge')
  if ((observed.extraCommitsOnDevelop ?? 1) !== 0 || (observed.extraCommitsOnMain ?? 1) !== 0) bad('MERGE_EXTRA_COMMITS', 'further commits on develop or main since the check (or not determinable): no merge')
  if (observed.deployTriggerKnown !== true) bad('MERGE_DEPLOY_TRIGGER_UNKNOWN', 'the expected deploy trigger is not known: no merge; the owner decides before the GO')
  return findings
}

/** Collects the read-only facts for checkPreMerge from the local repository (merge computed without publication). */
export function observeForMerge(git, { developRef, mainRef, checkedDevelop, checkedMain, mergeMethod, deployTriggerKnown }) {
  const developHead = git.revParse(developRef)
  const mainHead = git.revParse(mainRef)
  return {
    developHead,
    developTree: git.treeOf(developHead),
    mainHead,
    expectedMergeTree: git.mergeTree(mainHead, developHead),
    mergeMethod,
    extraCommitsOnDevelop: git.commitsBetween(checkedDevelop, developHead).length,
    extraCommitsOnMain: git.commitsBetween(checkedMain, mainHead).length,
    deployTriggerKnown,
  }
}

/**
 * After the merge: evidence only, not a preventive lock. A deploy that already runs is not
 * prevented by this check. Deviation is STOP for every step still to follow.
 */
export function checkPostMergeTree(step, mainTree) {
  if (mainTree === step.expected_merge_tree_gitoid?.value) {
    return { ok: true, findings: [], note: 'tree on main equals the bound tree (evidence after the merge, not a preventive safeguard)' }
  }
  return {
    ok: false,
    findings: [stop('POST_MERGE_TREE_MISMATCH', `tree on main (${mainTree}) differs from the bound tree; STOP for all following steps, report to the owner. This check is evidence after the merge and did not prevent anything`)],
  }
}

/**
 * Read-only pre-merge check (T-35) from the repository. Revisions come from fresh remote-tracking
 * refs, the merge tree is computed locally without publication, "further commits" are counted
 * against the bound head and base. The WP-I safeguard is not delivered, so the result is
 * always STOP (MERGE_SAFEGUARD_UNPROVEN) even when everything else matches. No merge action exists here.
 */
export function runPreMerge(step, git, { developRef, mainRef, mergeMethod }) {
  const dev = resolveFreshRef(git, developRef)
  const main = resolveFreshRef(git, mainRef)
  const findings = [...dev.findings, ...main.findings]
  if (findings.length) return findings
  let observed
  try {
    observed = observeForMerge(git, {
      developRef: dev.commit, mainRef: main.commit,
      checkedDevelop: step.develop_head_gitoid.value, checkedMain: step.base_main_gitoid.value,
      mergeMethod, deployTriggerKnown: isString(step.expected_deploy_trigger),
    })
  } catch (e) {
    return [stop('MERGE_OBSERVATION_FAILED', `could not read the merge facts from the repository: ${String(e.message).split('\n')[0]}`)]
  }
  return checkPreMerge(step, observed, { safeguardProven: false })
}

/** Post-merge evidence: the tree of the fresh main ref is read from the repository, never passed in. */
export function runPostMerge(step, git, { mainRef }) {
  const fresh = resolveFreshRef(git, mainRef)
  if (fresh.findings.length) return { ok: false, findings: fresh.findings }
  const tree = git.treeOf(fresh.commit)
  const r = checkPostMergeTree(step, tree)
  return { ...r, commit: fresh.commit, tree }
}

// --- STOP and continuation (section 5.4, T-36) -------------------------------------

/**
 * May `stepId` start (or continue) now? `state`:
 * { stopped, sessionId, goSessionId, manifestSha256, boundManifestSha256, windowReopenedByOwner,
 *   preconditionsPass: {stepId: bool}, statuses: {stepId: {status, readOnlyEvidence}} }
 * The GO is consumed per step: FAILED/UNKNOWN/STARTED/COMMITTED are never started again.
 */
export function mayStart(manifest, stepId, state) {
  const findings = []
  const bad = (code, message) => findings.push(stop(code, message))
  const step = manifest.steps.find(s => s.id === stepId)
  if (!step) return [stop('STEP_UNKNOWN', `step ${stepId} is not in the manifest`)]
  // Identities and hashes must be present and valid: two missing values are never "equal".
  const idOk = v => typeof v === 'string' && v.trim() !== ''
  const hashOk = v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
  if (!idOk(state.sessionId) || !idOk(state.goSessionId)) bad('SESSION_MISSING', 'session identity of the GO or of this run is missing or empty')
  if (!hashOk(state.manifestSha256) || !hashOk(state.boundManifestSha256)) bad('MANIFEST_HASH_MISSING', 'manifest hash or bound manifest hash is missing or not a full SHA-256')
  if (typeof state.stopped !== 'boolean') bad('STATE_INCOMPLETE', 'state.stopped must be true or false')
  const effective = id => {
    const s = state.statuses?.[id]
    if (!s || !STEP_STATUSES.includes(s.status)) return 'UNKNOWN'
    // NOT_STARTED holds only with read-only evidence; otherwise UNKNOWN.
    if (s.status === 'NOT_STARTED' && s.readOnlyEvidence !== true) return 'UNKNOWN'
    return s.status
  }
  if (state.manifestSha256 !== state.boundManifestSha256) bad('MANIFEST_CHANGED', 'manifest differs from the bound manifest: GO invalid')
  if (state.sessionId !== state.goSessionId) bad('SESSION_DIFFERS', 'not the session of the GO (end of session ends the GO)')
  if (effective(stepId) !== 'NOT_STARTED') bad('STEP_NOT_STARTABLE', `step ${stepId} is ${effective(stepId)}; a started or unclear step is consumed and never repeated`)
  const dependsOnBroken = new Set()
  const collect = id => {
    for (const dep of manifest.steps.find(s => s.id === id)?.depends_on ?? []) {
      if (dependsOnBroken.has(dep)) continue
      dependsOnBroken.add(dep)
      collect(dep)
    }
  }
  collect(stepId)
  for (const dep of dependsOnBroken) {
    const status = effective(dep)
    if (status !== 'COMMITTED') bad('DEPENDENCY_NOT_COMMITTED', `step ${stepId} depends on ${dep} which is ${status}`)
  }
  if (state.stopped) {
    if (step.resumable_after_stop !== true) bad('NOT_RESUMABLE', `step ${stepId} is not bound as resumable after STOP`)
    if (step.independent_of_failed_steps !== true) bad('NOT_INDEPENDENT', `step ${stepId} lacks the bound independence statement`)
    for (const other of manifest.steps) {
      const status = effective(other.id)
      if ((status === 'FAILED' || status === 'UNKNOWN') && other.id !== stepId && dependsOnBroken.has(other.id)) {
        bad('DEPENDS_ON_FAILED', `step ${stepId} depends on ${other.id} (${status})`)
      }
    }
    if (state.windowReopenedByOwner !== true) bad('WINDOW_NOT_REOPENED', 'the owner has not reopened the write window as a technical act')
    if (state.preconditionsPass?.[stepId] !== true) bad('PRECONDITIONS_NOT_PASS', 'preconditions (target, fingerprint, precheck, snapshot, review, quiet window) are not all PASS again')
  }
  return findings
}

// Unqualified names that may precede "(" in the analysable SQL subset (keywords, types, plain aggregates).
const PAREN_WORDS = new Set(['values', 'in', 'on', 'using', 'check', 'primary', 'key', 'unique', 'references', 'default', 'as', 'select', 'exists', 'any', 'all', 'and', 'or', 'not', 'when', 'then', 'else', 'where', 'set', 'returning', 'from', 'join', 'conflict', 'count', 'coalesce', 'nullif', 'now', 'max', 'min', 'sum', 'distinct', 'over', 'by', 'varchar', 'char', 'numeric', 'decimal', 'int', 'integer', 'bigint', 'smallint', 'text', 'boolean', 'timestamptz', 'timestamp', 'uuid', 'jsonb', 'json', 'table', 'index', 'unique', 'foreign', 'constraint', 'to', 'for', 'with', 'if', 'is', 'null', 'true', 'false', 'between', 'like', 'ilike'])
const STATEMENT_START = new Set(['create', 'alter', 'drop', 'insert', 'update', 'delete', 'select', 'grant', 'revoke', 'comment', 'begin', 'commit', 'with'])

/**
 * Strict analysable SQL subset (T-33). The bound SQL is accepted for classification only if it is
 * plain, statically readable SQL: no dollar quoting, no DO/EXECUTE/CALL/PERFORM, no string
 * building (|| operator, adjacent literals, E'', U&'', B'', X'', N'' prefixes, quoted identifiers,
 * any unqualified function call outside a small keyword/type list). Everything else is STOP
 * (SQL_NOT_ANALYZABLE); "I cannot analyse it" is never a PASS. For analysable SQL the set of
 * referenced objects is extracted and returned; it must equal the manifest's `objects`.
 * Any appearance of "locat" (comments and literals included) is STOP.
 */
export function analyzeSql(bytes) {
  let text
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return { error: stop('SQL_NOT_ANALYZABLE', 'SQL bytes are not valid UTF-8') } }
  if (/locat/i.test(text)) return { error: stop('LOCATION_IN_PACKAGE', 'bound SQL mentions location; location sync or location objects are excluded') }
  const no = reason => ({ error: stop('SQL_NOT_ANALYZABLE', `${reason}; not provably free of location objects, STOP`) })
  if (text.includes('$')) return no('dollar quoting or parameters ($)')
  if (text.includes('"')) return no('quoted identifiers (")')
  if (/\\/.test(text)) return no('backslash')
  // Remove comments and literals; adjacent literals (implicit concatenation) are refused.
  let code = ''
  let i = 0
  let lastWasLiteralAt = -1
  while (i < text.length) {
    const two = text.slice(i, i + 2)
    if (two === '--') { const e = text.indexOf('\n', i); i = e === -1 ? text.length : e; continue }
    if (two === '/*') { const e = text.indexOf('*/', i + 2); if (e === -1) return no('unterminated comment'); i = e + 2; continue }
    if (text[i] === "'") {
      if (/(^|[^a-z0-9_])(e|u&|b|x|n)$/i.test(text.slice(Math.max(0, i - 3), i))) return no('prefixed string literal (E, U&, B, X, N)')
      let j = i + 1
      for (;;) {
        const q = text.indexOf("'", j)
        if (q === -1) return no('unterminated string literal')
        if (text[q + 1] === "'") { j = q + 2; continue }
        j = q + 1; break
      }
      if (lastWasLiteralAt !== -1 && /^\s*$/.test(text.slice(lastWasLiteralAt, i))) return no('adjacent string literals (implicit concatenation)')
      code += " '' "
      lastWasLiteralAt = j
      i = j
      continue
    }
    if (!/\s/.test(text[i])) lastWasLiteralAt = -1
    code += text[i]
    i += 1
  }
  if (code.includes('||')) return no('string concatenation operator')
  if (/\b(do|execute|call|perform|language|plpgsql)\b/i.test(code)) return no('procedural or dynamic SQL (DO, EXECUTE, CALL, PERFORM, LANGUAGE)')
  const statements = code.split(';').map(x => x.trim()).filter(Boolean)
  if (statements.length === 0) return no('no statement')
  for (const st of statements) {
    if (!STATEMENT_START.has(st.split(/\s+/)[0].toLowerCase())) return no(`statement starts with ${JSON.stringify(st.split(/\s+/)[0])}`)
  }
  for (const m of code.matchAll(/(^|[^.\w])([a-z_][a-z0-9_]*)\s*\(/gi)) {
    if (!PAREN_WORDS.has(m[2].toLowerCase())) return no(`unqualified call or construct ${m[2]}(`)
  }
  const objects = new Set()
  for (const m of code.matchAll(/\b([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\b/gi)) objects.add(`${m[1]}.${m[2]}`.toLowerCase())
  // Objects introduced by object keywords must be schema-qualified (statement by statement).
  const SKIP = new Set(['if', 'set', 'only', 'exists', 'cascade', 'restrict', 'no', 'not', 'select', 'values'])
  for (const st of statements) {
    const first = st.split(/\s+/)[0].toLowerCase()
    const onTarget = /^(grant|revoke|comment)$/.test(first) || /^create\s+(unique\s+)?(index|policy|trigger)\b/i.test(st)
    const re = onTarget ? /\b(from|join|into|update|table|view|function|trigger|type|sequence|schema|policy|references|on)\s+([a-z_][a-z0-9_]*)(\.)?/gi
      : /\b(from|join|into|update|table|view|function|trigger|type|sequence|schema|policy|references)\s+([a-z_][a-z0-9_]*)(\.)?/gi
    for (const m of st.matchAll(re)) {
      if (m[3] === '.' || SKIP.has(m[2].toLowerCase())) continue
      return no(`unqualified object after ${m[1].toUpperCase()} (${m[2]})`)
    }
  }
  return { objects: [...objects].sort() }
}

/** T-33 on the bytes actually bound: classification plus the manifest's object list must equal the SQL's real objects. */
export function classifySqlBytes(step, bytes) {
  const r = analyzeSql(bytes)
  if (r.error) return [{ ...r.error, message: `step ${step.id}: ${r.error.message}` }]
  const declared = [...(step.objects ?? [])].map(x => String(x).toLowerCase()).sort()
  if (JSON.stringify(declared) !== JSON.stringify(r.objects)) {
    return [stop('SQL_OBJECTS_MISMATCH', `step ${step.id}: manifest objects ${JSON.stringify(declared)} differ from the objects the SQL references ${JSON.stringify(r.objects)}`)]
  }
  return []
}

/** Every SQL step needs its bytes: hash match first, then classification. Missing bytes = STOP. */
export function checkSqlArtifacts(manifest, files) {
  const findings = []
  for (const step of manifest.steps.filter(s => s.type === 'SQL')) {
    const bytes = files[step.id]
    if (!bytes) { findings.push(stop('SQL_BYTES_MISSING', `step ${step.id}: SQL bytes not supplied (--sql ${step.id}=<file>); cannot check or classify, STOP`)); continue }
    const bound = checkBoundBytes(step, bytes)
    findings.push(...bound)
    if (bound.length === 0) findings.push(...classifySqlBytes(step, bytes))
  }
  for (const id of Object.keys(files)) {
    if (!manifest.steps.some(s => s.id === id && s.type === 'SQL')) findings.push(stop('SQL_STEP_UNKNOWN', `--sql ${id}: not an SQL step of the manifest`))
  }
  return findings
}

/** Key names (not values) of a payload, recursively: reward or blueprint data may legitimately mention places. */
export function payloadKeyNames(value, into = new Set()) {
  if (Array.isArray(value)) value.forEach(v => payloadKeyNames(v, into))
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { into.add(k); payloadKeyNames(v, into) }
  return into
}

// --- Payload rebuild (reuses the WP-C runner; no duplicate of its gates) -------------

const TS_ENTRY_MODULES = ['lib/blueprints/blueprint-dataset.ts', 'lib/blueprints/blueprint-reward-extractor.ts', 'lib/blueprints/blueprint-sync-payload.ts']
const FIXED_INPUTS = ['package-lock.json']

/**
 * Every file the WP-C runner reads for the payload rebuild, derived from the Git blobs at the bound
 * commit (never from the working copy): the runner, the TypeScript module closure (same relative-import
 * rule as the runner), the mirror files of the LIVE channel, the lock file (it pins the TypeScript
 * version the runner transpiles with; node_modules is not tracked in Git, see checkTypescriptPin). Returns sorted repository paths.
 */
export function payloadInputPaths(git, commit, runnerPath, mirrorManifestPath) {
  const text = path => git.blobBytes(git.blobOid(commit, path)).toString('utf8')
  const paths = new Set([runnerPath, ...FIXED_INPUTS])
  const seen = new Set()
  const visit = file => {
    if (seen.has(file)) return
    seen.add(file); paths.add(file)
    const out = text(file)
    for (const m of out.matchAll(/from\s+(['"])(\.{1,2}\/[^'"]+)\1/g)) {
      visit(posix.join(posix.dirname(file), `${m[2]}.ts`))
    }
  }
  TS_ENTRY_MODULES.forEach(visit)
  // The mirror directory comes from the manifest, but only if the bound runner source really reads
  // its channel files from that directory and its manifest as latest.json.
  const mirrorDir = posix.dirname(String(mirrorManifestPath))
  if (posix.basename(String(mirrorManifestPath)) !== 'latest.json' || !text(runnerPath).includes(`${mirrorDir}/\${file}`)) {
    throw new Error('the bound runner does not read the declared mirror manifest path')
  }
  const latest = JSON.parse(text(mirrorManifestPath))
  const files = latest?.channels?.live?.files
  if (!files?.crafting_blueprints || !files?.merged) throw new Error('mirror manifest has no LIVE channel files')
  paths.add(mirrorManifestPath); paths.add(`${mirrorDir}/${files.crafting_blueprints}`); paths.add(`${mirrorDir}/${files.merged}`)
  return [...paths].sort()
}

/** Working-copy bytes of each bound input must equal the Git blob at the commit and the bound SHA256. */
export function verifyBoundInputs(git, root, commit, inputs) {
  const findings = []
  for (const input of inputs) {
    let blobSha
    try { blobSha = sha256Hex(git.blobBytes(git.blobOid(commit, input.path))) } catch { findings.push(stop('INPUT_BLOB_MISSING', `${input.path}: not in the bound commit`)); continue }
    let disk
    try { disk = sha256Hex(readFileSync(join(root, input.path))) } catch { findings.push(stop('INPUT_DISK_MISSING', `${input.path}: not readable in the runner root`)); continue }
    if (blobSha !== input.sha256?.value) findings.push(stop('INPUT_BLOB_MISMATCH', `${input.path}: Git blob at the bound commit differs from the bound SHA256`))
    if (disk !== blobSha) findings.push(stop('INPUT_DISK_MISMATCH', `${input.path}: the file that would be executed or read differs from the Git blob at the bound commit`))
  }
  return findings
}

// The only runner path this checker will ever execute; it is fixed here, not chosen by the manifest.
export const TRUSTED_RUNNER_PATH = 'scripts/sync-scmdb-blueprint-catalog.mjs'
// Static imports the runner may have. Anything else (extra modules, dynamic loading, process or code evaluation) is STOP.
const RUNNER_IMPORT_ALLOWLIST = new Set(['node:crypto', 'node:fs/promises', 'node:path', 'node:url', 'typescript'])
// The only dynamic imports the runner may contain: the transpiled repository modules, and the database client that
// only run() creates (the payload rebuild never calls it).
const RUNNER_DYNAMIC_IMPORTS = ['import(await loadTsModule(root, file, cache))', "import('@supabase/supabase-js')"]

/**
 * The runner source must stay inside a narrow, readable shape: only allow-listed static imports, exactly one
 * dynamic import of the transpiled repository modules, no require/eval/Function/child_process/worker use.
 * The same applies to the bound TypeScript closure: relative imports only.
 */
export function checkRunnerSource(runnerText, tsTexts = {}) {
  const findings = []
  const specs = [...runnerText.matchAll(/(?:^|\n)\s*import\s+(?:[^'"\n]*?\s+from\s+)?(['"])([^'"]+)\1/g)].map(m => m[2])
  for (const spec of specs) if (!RUNNER_IMPORT_ALLOWLIST.has(spec)) findings.push(stop('RUNNER_IMPORT_NOT_ALLOWED', `runner imports ${JSON.stringify(spec)}, which is not on the allow list`))
  const dynamic = runnerText.match(/\bimport\s*\(/g) ?? []
  let rest = runnerText
  for (const known of RUNNER_DYNAMIC_IMPORTS) rest = rest.replace(known, '')
  if (!runnerText.includes(RUNNER_DYNAMIC_IMPORTS[0]) || (rest.match(/\bimport\s*\(/g) ?? []).length !== 0 || dynamic.length > RUNNER_DYNAMIC_IMPORTS.length) {
    findings.push(stop('RUNNER_IMPORT_NOT_ALLOWED', 'runner uses a dynamic import other than the two known ones (transpiled repository modules, database client)'))
  }
  for (const word of ['require(', 'createRequire', 'eval(', 'new Function', 'child_process', 'worker_threads', 'node:vm', 'process.binding', 'import.meta.resolve']) {
    if (runnerText.includes(word)) findings.push(stop('RUNNER_IMPORT_NOT_ALLOWED', `runner source contains ${word}`))
  }
  for (const [file, raw] of Object.entries(tsTexts)) {
    const text = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    for (const m of text.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"\n;]*?\bfrom\s+(['"])([^'"]+)\1/g)) {
      if (!/^\.{1,2}\//.test(m[2]) && !/^\s*(?:import|export)\s+type\b/.test(m[0])) findings.push(stop('RUNNER_IMPORT_NOT_ALLOWED', `${file} imports ${JSON.stringify(m[2])}; only relative imports are bound`))
    }
    if (/\bimport\s*\(|\brequire\s*\(/.test(text)) findings.push(stop('RUNNER_IMPORT_NOT_ALLOWED', `${file} loads modules dynamically`))
  }
  return findings
}

/**
 * Which TypeScript Node would load for the runner: the first node_modules/typescript found walking up from the
 * runner's directory (not only the runner root). It must be the one at the runner root and have the version
 * pinned by the bound lock file; a nearer or different installation is STOP. Bytes are not hashed (open limit).
 */
export function checkTypescriptPin(git, root, commit, runnerPath) {
  try {
    const lock = JSON.parse(git.blobBytes(git.blobOid(commit, 'package-lock.json')).toString('utf8'))
    const pinned = lock?.packages?.['node_modules/typescript']?.version
    const top = resolve(root)
    let dir = resolve(top, dirname(runnerPath))
    let found = null
    for (;;) {
      if (existsSync(join(dir, 'node_modules', 'typescript', 'package.json'))) { found = dir; break }
      if (dir === top || dirname(dir) === dir) break
      dir = dirname(dir)
    }
    if (found !== top) return [stop('TYPESCRIPT_SHADOWED', `the runner would resolve typescript from ${found ? `${found}/node_modules` : 'outside the runner root'}, not from the runner root's node_modules; STOP`)]
    const installed = JSON.parse(readFileSync(join(top, 'node_modules/typescript/package.json'), 'utf8')).version
    if (!pinned || pinned !== installed) return [stop('TYPESCRIPT_MISMATCH', `typescript that would be loaded is ${installed}, the bound lock file pins ${pinned}; run npm ci first`)]
    return []
  } catch (e) {
    return [stop('TYPESCRIPT_UNKNOWN', `typescript pin could not be verified (${String(e.message).split('\n')[0]}); STOP`)]
  }
}

/**
 * Everything that must hold BEFORE the runner may be imported. Pure checks, nothing is executed:
 * the runner path is the fixed trusted path; the runner commit is the head of, or an ancestor of, the
 * live-verified develop ref (the reviewed and merged line; the manifest alone cannot nominate code);
 * payload_inputs equal the derived file set; every input is byte-identical to the bound blob and the
 * file on disk; the runner source stays inside the import allow list; typescript resolves to the pinned one.
 */
export function prepareRunner(step, { git, root, developRef }) {
  const commit = step.runner_commit_gitoid.value
  const bad = []
  if (step.runner_file_path !== TRUSTED_RUNNER_PATH) bad.push(stop('RUNNER_PATH_NOT_TRUSTED', `step ${step.id}: runner path ${JSON.stringify(step.runner_file_path)} is not the fixed trusted path ${TRUSTED_RUNNER_PATH}`))
  const fresh = resolveFreshRef(git, developRef)
  if (fresh.findings.length) bad.push(...fresh.findings)
  else {
    let ok = false
    try { ok = git.isAncestor(commit, fresh.commit) } catch { ok = false }
    if (!ok) bad.push(stop('RUNNER_COMMIT_NOT_TRUSTED', `step ${step.id}: runner commit ${commit} is not the head or an ancestor of ${developRef}; code from an unreviewed line is never executed`))
  }
  if (bad.length) return bad
  let derived
  try { derived = payloadInputPaths(git, commit, step.runner_file_path, step.mirror_manifest_path) } catch (e) {
    return [stop('PAYLOAD_INPUTS_UNKNOWN', `step ${step.id}: payload inputs cannot be derived from the bound commit (${String(e.message).split('\n')[0]}); STOP`)]
  }
  const bound = (step.payload_inputs ?? []).map(x => x.path).sort()
  if (JSON.stringify(bound) !== JSON.stringify(derived)) {
    return [stop('PAYLOAD_INPUTS_MISMATCH', `step ${step.id}: bound payload_inputs differ from the files the rebuild reads (missing ${JSON.stringify(derived.filter(x => !bound.includes(x)))}, extra ${JSON.stringify(bound.filter(x => !derived.includes(x)))})`)]
  }
  const findings = [...verifyBoundInputs(git, root, commit, step.payload_inputs), ...checkTypescriptPin(git, root, commit, step.runner_file_path)]
  if (!step.payload_inputs.some(x => x.path === step.runner_file_path && x.sha256.value === step.runner_file_sha256?.value)) {
    findings.push(stop('RUNNER_INPUT_MISMATCH', `step ${step.id}: the bound runner file hash is not the one listed in payload_inputs`))
  }
  const text = path => git.blobBytes(git.blobOid(commit, path)).toString('utf8')
  const tsTexts = Object.fromEntries(derived.filter(x => x.endsWith('.ts')).map(x => [x, text(x)]))
  findings.push(...checkRunnerSource(text(step.runner_file_path), tsTexts))
  return findings
}

/**
 * Rebuilds the payload with exactly the bound runner. Callers must have run prepareRunner for every step and
 * must call this only when NO finding exists anywhere; the function re-runs prepareRunner itself and returns
 * before any import if it finds anything, and re-hashes all inputs right before the import and after the rebuild.
 */
export async function rebuildPayload(step, { git, root, developRef }) {
  const pre = prepareRunner(step, { git, root, developRef })
  if (pre.length) return pre
  const runner = await import(pathToFileURL(join(root, step.runner_file_path)).href)
  const built = await runner.buildPinnedLivePayload({ root: pathToFileURL(`${resolve(root)}/`) })
  const sha = runner.serializeSyncPayload(built.payload).sha256
  const findings = []
  const locationKey = [...payloadKeyNames(built.payload)].find(k => /locat/i.test(k))
  if (locationKey || /locat/i.test(step.rpc ?? '')) findings.push(stop('LOCATION_IN_PACKAGE', `payload or RPC carries a location field (${locationKey ?? step.rpc}); excluded`))
  if (sha !== step.payload_sha256?.value) findings.push(stop('PAYLOAD_MISMATCH', `payload rebuilt with the bound runner (${sha}) differs from the bound SHA256`))
  if (step.expect_version !== built.pin?.version) findings.push(stop('VERSION_MISMATCH', `pinned version ${built.pin?.version} differs from the bound expect_version`))
  findings.push(...verifyBoundInputs(git, root, step.runner_commit_gitoid.value, step.payload_inputs).map(f => ({ ...f, message: `changed during the rebuild: ${f.message}` })))
  return findings
}

// --- CLI -----------------------------------------------------------------------------

const MODES = ['bind', 'continue', 'pre-merge', 'post-merge']

function parseCli(argv) {
  const o = { sql: [], rehearsal: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const val = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i] }
    switch (a) {
      case '--mode': o.mode = val(); break
      case '--manifest': o.manifest = val(); break
      case '--go-line': o.goLine = val(); break
      case '--repo': o.repo = val(); break
      case '--develop-ref': o.developRef = val(); break
      case '--main-ref': o.mainRef = val(); break
      case '--merge-method': o.mergeMethod = val(); break
      case '--sql': o.sql.push(val()); break
      case '--step': o.step = val(); break
      case '--state': o.state = val(); break
      case '--rehearsal': o.rehearsal = true; break
      default: throw new Error(`unknown argument ${a}`)
    }
  }
  if (!MODES.includes(o.mode)) throw new Error(`--mode ${MODES.join('|')} is required`)
  if (!o.manifest) throw new Error('--manifest <file> is required')
  const need = names => { for (const n of names) if (!o[n] || (Array.isArray(o[n]) && !o[n].length)) throw new Error(`--mode ${o.mode} needs --${n.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`) }
  if (o.mode === 'bind') need(['goLine', 'repo', 'developRef'])
  if (o.mode === 'continue') need(['step', 'state'])
  if (o.mode === 'pre-merge') { need(['step', 'repo', 'developRef', 'mainRef', 'mergeMethod']); if (!['merge', 'squash', 'rebase'].includes(o.mergeMethod)) throw new Error('--merge-method merge|squash|rebase') }
  if (o.mode === 'post-merge') need(['step', 'repo', 'mainRef'])
  if ((o.mode === 'pre-merge' || o.mode === 'post-merge') && !o.rehearsal) {
    throw new Error(`--mode ${o.mode} needs --rehearsal: no package with OWNER_MERGE is executable until WP-I has proven a safeguard`)
  }
  return o
}

export async function main(argv, { out = s => process.stdout.write(s), err = s => process.stderr.write(s) } = {}) {
  let o
  try { o = parseCli(argv) } catch (e) { err(`USAGE: ${e.message}\n`); return 1 }
  const bytes = readFileSync(o.manifest)
  const checked = checkManifest(bytes, { rehearsal: o.rehearsal })
  const findings = [...checked.findings]
  const ran = ['manifest bytes, structure, hashes, self reference, location']
  out(`manifest sha256 (external value for the GO line): ${checked.sha256}\n`)
  if (checked.manifest && checked.ok) {
    const m = checked.manifest
    const stepOf = type => m.steps.find(x => x.id === o.step && (!type || x.type === type))
    try {
      if (o.mode === 'bind') {
        const git = gitReader(o.repo)
        findings.push(...checkGoLine(o.goLine, bytes, m)); ran.push('GO line binding')
        findings.push(...checkDevelopBinding(m, git, o.developRef)); ran.push('develop head/tree/algorithm against the live remote')
        const files = {}
        for (const spec of o.sql) { const k = spec.indexOf('='); files[spec.slice(0, k)] = readFileSync(spec.slice(k + 1)) }
        findings.push(...checkSqlArtifacts(m, files)); ran.push('SQL bytes, analysable-subset classification, object list, attested dependency review present')
        const rpcSteps = m.steps.filter(x => x.type === 'OWNER_RPC')
        for (const step of rpcSteps) {
          findings.push(...checkGitArtifact(git, step.runner_commit_gitoid.value, step.runner_file_path, { gitoid: step.runner_file_gitoid, sha256: step.runner_file_sha256 }, `step ${step.id} runner`))
          findings.push(...checkGitArtifact(git, m.develop_head_gitoid.value, step.migration_file_path, { sha256: step.migration_sha256 }, `step ${step.id} migration`))
          findings.push(...prepareRunner(step, { git, root: o.repo, developRef: o.developRef }))
          ran.push(`step ${step.id}: runner trust (fixed path, ancestor of develop), Git blobs, all payload inputs byte-identical, import allow list, typescript resolution`)
        }
        // Nothing is imported or executed while any STOP exists anywhere above.
        if (findings.length === 0) {
          for (const step of rpcSteps) findings.push(...await rebuildPayload(step, { git, root: o.repo, developRef: o.developRef }))
          if (rpcSteps.length) ran.push('payload rebuilt with exactly the verified runner')
        }
      } else if (o.mode === 'continue') {
        const state = JSON.parse(readFileSync(o.state, 'utf8'))
        // The manifest hash is computed here from the bytes; it is never taken from the state file.
        findings.push(...mayStart(m, o.step, { ...state, manifestSha256: checked.sha256 })); ran.push(`continuation of step ${o.step} (section 5.4)`)
      } else {
        const step = stepOf('OWNER_MERGE')
        const git = gitReader(o.repo)
        if (!step) findings.push(stop('STEP_UNKNOWN', `${o.step} is not an OWNER_MERGE step of the manifest`))
        else if (o.mode === 'pre-merge') { findings.push(...runPreMerge(step, git, o)); ran.push('REHEARSAL pre-merge gates (fresh refs, head, tree, base, merge tree, method, extra commits, deploy trigger, WP-I safeguard)') }
        else {
          const r = runPostMerge(step, git, o)
          findings.push(...r.findings); ran.push('REHEARSAL post-merge tree evidence')
          if (r.commit) out(`main ${r.commit} tree ${r.tree} (read from the repository)${r.note ? `: ${r.note}` : ''}\n`)
        }
      }
    } catch (e) {
      findings.push(stop('CHECK_FAILED', `a read-only check failed and is treated as STOP: ${String(e.message).split('\n')[0]}`))
    }
  }
  for (const f of findings) out(`STOP ${f.code}: ${f.message}\n`)
  const limits = {
    bind: ' Limits: location exclusion is a textual and declared-object check plus an ATTESTED dependency review; effects of referenced database objects (functions, views, triggers) are not verified by this script. The installed TypeScript is checked by version against the lock file, not by bytes. Revisions are a point-in-time observation, not an atomic safeguard.',
    continue: ' Limits: this checks the consistency of the supplied state file only; the origin and actual validity of status, session and preconditions are NOT verified, so this PASS is no confirmed status and no release.',
  }[o.mode] ?? ''
  if (findings.length === 0) out(`PASS (mode ${o.mode}${o.rehearsal ? ', rehearsal only, nothing is executable' : ''}): ${ran.join('; ')}. Evidence for exactly these checks, no other claim, no GO, no merge or production release.${limits}\n`)
  return findings.length === 0 ? 0 : 2
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await main(process.argv.slice(2))
}
