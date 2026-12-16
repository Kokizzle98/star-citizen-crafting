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
// PROPOSED, NOT DECIDED: the manifest schema below (field names, hash objects, package_kind, objects,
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
// Usage (all modes print PASS or STOP lines; exit 0 = PASS, 2 = STOP, 1 = usage):
//   node scripts/k1-manifest-check.mjs --manifest <file> --package-kind first|later [--go-line "<line>"]
//       [--repo <dir>] [--develop-ref <remote>/<branch>] [--sql <stepId>=<file>]... [--verify-payload]
//       [--pre-merge <stepId> --develop-ref <r/b> --main-ref <r/b> --merge-method merge|squash|rebase]
//       [--post-merge <stepId> --main-ref <r/b>]
//   --package-kind is mandatory and must equal the manifest's package_kind (fail closed).
//   Revisions are read from the repository and must be remote-tracking refs (<remote>/<branch>);
//   each is verified against the live remote head (git ls-remote, no ref update) or the check is STOP.
//   There is no way to pass a tree, head or "proven" flag as an argument.
//   GO line: GO package=<id> workpackage=<id> target="<display name>" manifest-sha256=<64 hex>

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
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
export function checkManifestStructure(manifest, { successorInForce = false, packageKind } = {}) {
  const findings = []
  const need = (cond, code, message) => { if (!cond) findings.push(stop(code, message)) }
  // Fail closed: the kind must be stated by the caller and agree with the manifest.
  if (packageKind !== 'first' && packageKind !== 'later') {
    findings.push(stop('PACKAGE_KIND_MISSING', 'package kind (first or later) must be stated explicitly; a missing value is never read as "not the first package"'))
  } else if (manifest.package_kind !== packageKind) {
    findings.push(stop('PACKAGE_KIND_MISMATCH', `manifest package_kind ${JSON.stringify(manifest.package_kind)} differs from the stated kind ${packageKind}`))
  }
  const firstPackage = packageKind !== 'later'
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
      if (step.type === 'SQL') need(Array.isArray(step.objects) && step.objects.length > 0 && step.objects.every(isString), 'STEP_BINDING', `${p}.objects (database objects the SQL touches) missing`)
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
    }
    if (step.type === 'OWNER_MERGE') {
      need(firstPackage === false, 'OWNER_MERGE_FIRST_PACKAGE', `${p}: the first K1 package excludes OWNER_MERGE (WP-I)`)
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
    ...(options.packageKind === 'later' ? [] : checkNoLocation(manifest)),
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

/**
 * T-33 on the bytes actually bound: SQL that is not valid UTF-8, or that mentions location
 * (sync, tables, functions; comments included, deliberately conservative), is STOP.
 * Unclassifiable bytes are STOP, not PASS.
 */
export function classifySqlBytes(step, bytes) {
  let text
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch {
    return [stop('SQL_UNCLASSIFIABLE', `step ${step.id}: SQL bytes are not valid UTF-8; cannot be classified, STOP`)]
  }
  return /locat/i.test(text) ? [stop('LOCATION_IN_PACKAGE', `step ${step.id}: bound SQL mentions location; location sync or location objects are excluded from the first K1 package`)] : []
}

/** Every SQL step needs its bytes: hash match first, then classification. Missing bytes = STOP. */
export function checkSqlArtifacts(manifest, files, { first = true } = {}) {
  const findings = []
  for (const step of manifest.steps.filter(s => s.type === 'SQL')) {
    const bytes = files[step.id]
    if (!bytes) { findings.push(stop('SQL_BYTES_MISSING', `step ${step.id}: SQL bytes not supplied (--sql ${step.id}=<file>); cannot check or classify, STOP`)); continue }
    const bound = checkBoundBytes(step, bytes)
    findings.push(...bound)
    if (first && bound.length === 0) findings.push(...classifySqlBytes(step, bytes))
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

export async function checkPayloadAgainstManifest(step, { root } = {}) {
  const runner = await import('./sync-scmdb-blueprint-catalog.mjs')
  const built = await runner.buildPinnedLivePayload(root ? { root } : {})
  const sha = runner.serializeSyncPayload(built.payload).sha256
  const findings = []
  const locationKey = [...payloadKeyNames(built.payload)].find(k => /locat/i.test(k))
  if (locationKey || /locat/i.test(step.rpc ?? '')) findings.push(stop('LOCATION_IN_PACKAGE', `payload or RPC carries a location field (${locationKey ?? step.rpc}); excluded from the first K1 package`))
  if (sha !== step.payload_sha256?.value) findings.push(stop('PAYLOAD_MISMATCH', `payload rebuilt from the mirror (${sha}) differs from the bound SHA256`))
  if (step.expect_version !== built.pin?.version) findings.push(stop('VERSION_MISMATCH', `pinned version ${built.pin?.version} differs from the bound expect_version`))
  return findings
}

// --- CLI -----------------------------------------------------------------------------

function parseCli(argv) {
  const o = { sql: [], verifyPayload: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const val = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i] }
    switch (a) {
      case '--manifest': o.manifest = val(); break
      case '--package-kind': o.packageKind = val(); break
      case '--go-line': o.goLine = val(); break
      case '--repo': o.repo = val(); break
      case '--develop-ref': o.developRef = val(); break
      case '--main-ref': o.mainRef = val(); break
      case '--merge-method': o.mergeMethod = val(); break
      case '--verify-payload': o.verifyPayload = true; break
      case '--sql': o.sql.push(val()); break
      case '--pre-merge': o.preMerge = val(); break
      case '--post-merge': o.postMerge = val(); break
      default: throw new Error(`unknown argument ${a}`)
    }
  }
  if (!o.manifest) throw new Error('--manifest <file> is required')
  if (o.packageKind !== 'first' && o.packageKind !== 'later') throw new Error('--package-kind first|later is required')
  if (o.preMerge && (!o.developRef || !o.mainRef || !['merge', 'squash', 'rebase'].includes(o.mergeMethod))) throw new Error('--pre-merge needs --develop-ref, --main-ref and --merge-method merge|squash|rebase')
  if (o.postMerge && !o.mainRef) throw new Error('--post-merge needs --main-ref')
  return o
}

export async function main(argv, { out = s => process.stdout.write(s), err = s => process.stderr.write(s) } = {}) {
  let o
  try { o = parseCli(argv) } catch (e) { err(`USAGE: ${e.message}\n`); return 1 }
  const bytes = readFileSync(o.manifest)
  const checked = checkManifest(bytes, { packageKind: o.packageKind })
  const findings = [...checked.findings]
  out(`manifest sha256 (external value for the GO line): ${checked.sha256}\n`)
  if (checked.manifest) {
    const m = checked.manifest
    if (o.goLine) findings.push(...checkGoLine(o.goLine, bytes, m))
    const git = (o.developRef || o.preMerge || o.postMerge) ? gitReader(o.repo ?? '.') : null
    try {
      if (o.developRef && !o.preMerge) findings.push(...checkDevelopBinding(m, git, o.developRef))
      if (o.sql.length || m.steps?.some(s => s.type === 'SQL')) {
        const files = {}
        for (const spec of o.sql) { const k = spec.indexOf('='); files[spec.slice(0, k)] = readFileSync(spec.slice(k + 1)) }
        findings.push(...checkSqlArtifacts(m, files, { first: o.packageKind === 'first' }))
      }
      if (o.verifyPayload) for (const step of m.steps.filter(s => s.type === 'OWNER_RPC')) findings.push(...await checkPayloadAgainstManifest(step))
      if (o.preMerge) {
        const step = m.steps.find(s => s.id === o.preMerge && s.type === 'OWNER_MERGE')
        if (!step) findings.push(stop('STEP_UNKNOWN', `${o.preMerge} is not an OWNER_MERGE step of the manifest`))
        else findings.push(...runPreMerge(step, git, o))
      }
      if (o.postMerge) {
        const step = m.steps.find(s => s.id === o.postMerge && s.type === 'OWNER_MERGE')
        if (!step) findings.push(stop('STEP_UNKNOWN', `${o.postMerge} is not an OWNER_MERGE step of the manifest`))
        else {
          const r = runPostMerge(step, git, o)
          findings.push(...r.findings)
          if (r.commit) out(`main ${r.commit} tree ${r.tree} (read from the repository)${r.note ? `: ${r.note}` : ''}\n`)
        }
      }
    } catch (e) {
      findings.push(stop('CHECK_FAILED', `a read-only check failed and is treated as STOP: ${String(e.message).split('\n')[0]}`))
    }
  }
  for (const f of findings) out(`STOP ${f.code}: ${f.message}\n`)
  if (findings.length === 0) out('PASS: evidence only, this is no GO and no merge or production release\n')
  return findings.length === 0 ? 0 : 2
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await main(process.argv.slice(2))
}
