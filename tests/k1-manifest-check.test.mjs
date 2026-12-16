import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  checkBoundBytes, checkDevelopBinding, checkGitArtifact, checkGoLine, checkHashStatement, checkManifest as rawCheckManifest, checkPayloadAgainstManifest,
  checkPostMergeTree, checkPreMerge, checkSqlArtifacts, classifySqlBytes, gitReader, main, mayStart, observeForMerge, resolveFreshRef, runPostMerge, runPreMerge, sha256Hex,
} from '../scripts/k1-manifest-check.mjs'

// K1 work package WP-D: manifest check script (plan tests T-05 to T-08 and T-33 to T-38).
// Local synthetic fixtures only: temporary Git repositories, no network, no database,
// no secrets, no merge, no push.

// The package kind is mandatory (fail closed); tests use the first package unless they say otherwise.
const checkManifest = (bytes, options = {}) => rawCheckManifest(bytes, { packageKind: 'first', ...options })
const hex = ch => ch.repeat(64)
const sha = ch => ({ type: 'SHA256', value: hex(ch) })
const oid = ch => ({ type: 'GITOID', algorithm: 'sha1', value: ch.repeat(40) })
const SQL_BYTES = Buffer.from('select 1;\n', 'utf8')

function baseManifest() {
  const step = (id, order, extra = {}) => ({
    id, order, type: 'SQL', actor: 'engineer', target: 'DEVELOP - Synthetic Target',
    depends_on: [], resumable_after_stop: false, preconditions: ['precheck PASS'],
    expected_state: 'state after step', postcheck: 'read-only count check',
    objects: ['public.synthetic_table'], sql_sha256: sha('1'), develop_evidence: { result: 'PASS', date: '2026-12-16', sha256: sha('1') },
    ...extra,
  })
  return {
    package_kind: 'first', package_id: 'K1-SYNTH', workpackage_id: 'WP-SYNTH', target_display_name: 'PRODUCTION - Synthetic Target',
    develop_head_gitoid: oid('a'), develop_tree_gitoid: oid('b'), base_main_gitoid: oid('c'),
    sequence: 'DB_FIRST', sequence_basis: ['matrix 4.2.4 cell A'], lock_window_minutes: 20,
    steps: [
      step('A', 1),
      step('B', 2, { depends_on: ['A'] }),
      step('C', 3, { resumable_after_stop: true, independent_of_failed_steps: true, sql_sha256: sha('2'), develop_evidence: { result: 'PASS', date: '2026-12-16', sha256: sha('2') } }),
    ],
  }
}
const bytesOf = m => Buffer.from(`${JSON.stringify(m, null, 2)}\n`, 'utf8')
const codes = r => (r.findings ?? r).map(f => f.code)
const withChange = fn => { const m = baseManifest(); fn(m); return m }

test('a well-formed manifest passes the static check', () => {
  const r = checkManifest(bytesOf(baseManifest()), {})
  assert.deepEqual(r.findings, [])
  assert.equal(r.ok, true)
})

test('T-05: one changed byte changes the manifest hash and invalidates the GO line', () => {
  const m = baseManifest()
  const bytes = bytesOf(m)
  const line = `GO package=${m.package_id} workpackage=${m.workpackage_id} target="${m.target_display_name}" manifest-sha256=${sha256Hex(bytes)}`
  assert.deepEqual(checkGoLine(line, bytes, m), [])
  const changed = Buffer.from(bytes)
  changed[changed.indexOf(Buffer.from('K1-SYNTH'))] ^= 0x01 // one byte
  assert.notEqual(sha256Hex(changed), sha256Hex(bytes))
  assert.ok(codes(checkGoLine(line, changed, m)).includes('GO_HASH_MISMATCH'))
})

test('T-06: bound SQL bytes must match exactly, otherwise abort', () => {
  const m = baseManifest()
  m.steps[0].sql_sha256 = { type: 'SHA256', value: sha256Hex(SQL_BYTES) }
  assert.deepEqual(checkBoundBytes(m.steps[0], SQL_BYTES), [])
  assert.deepEqual(codes(checkBoundBytes(m.steps[0], Buffer.from('select 2;\n'))), ['BOUND_BYTES_MISMATCH'])
  assert.deepEqual(codes(checkBoundBytes(m.steps[0], Buffer.from('select 1;\r\n'))), ['BOUND_BYTES_MISMATCH'])
})

test('DEVELOP evidence must cover the same bytes, PASS and a date', () => {
  assert.ok(codes(checkManifest(bytesOf(withChange(m => { m.steps[0].develop_evidence.sha256 = sha('9') })))).includes('DEVELOP_EVIDENCE_MISMATCH'))
  assert.ok(codes(checkManifest(bytesOf(withChange(m => { m.steps[0].develop_evidence.result = 'FAIL' })))).includes('DEVELOP_EVIDENCE_MISSING'))
  assert.ok(codes(checkManifest(bytesOf(withChange(m => { delete m.steps[0].develop_evidence })))).includes('DEVELOP_EVIDENCE_MISSING'))
})

// --- Git fixtures (T-07, T-08, T-35, T-37) ----------------------------------------------

function fixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'k1-wpd-'))
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }).trim()
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'synthetic@example.invalid')
  git('config', 'user.name', 'Synthetic')
  git('config', 'commit.gpgsign', 'false')
  const commit = (file, content, msg) => { mkdirSync(join(dir, 'scripts'), { recursive: true }); writeFileSync(join(dir, file), content); git('add', file); git('commit', '-q', '-m', msg); return git('rev-parse', 'HEAD') }
  return { dir, git, commit }
}

/** Repo with a bare "origin" remote and remote-tracking refs, for the freshness binding. */
function remoteFixture() {
  const f = fixtureRepo()
  const bare = mkdtempSync(join(tmpdir(), 'k1-wpd-bare-'))
  execFileSync('git', ['init', '-q', '--bare', bare])
  f.git('remote', 'add', 'origin', bare)
  const push = branch => f.git('push', '-q', 'origin', branch)
  return { ...f, bare, push }
}

test('T-07: a changed develop head after the evidence makes the package invalid', () => {
  const { git: g, commit, dir, push } = remoteFixture()
  const head = commit('scripts/runner.mjs', 'one\n', 'c1')
  g('branch', 'develop'); push('develop'); g('fetch', '-q', 'origin')
  const git = gitReader(dir)
  const m = baseManifest()
  m.develop_head_gitoid.value = head
  m.develop_tree_gitoid.value = git.treeOf(head)
  assert.deepEqual(checkDevelopBinding(m, git, 'origin/develop'), [])
  g('checkout', '-q', 'develop')
  commit('scripts/runner.mjs', 'two\n', 'c2'); push('develop'); g('fetch', '-q', 'origin')
  const found = codes(checkDevelopBinding(m, git, 'origin/develop'))
  assert.ok(found.includes('DEVELOP_HEAD_CHANGED'))
  assert.ok(found.includes('DEVELOP_TREE_CHANGED'))
})

test('T-35: stale, local or unreachable refs are STOP, never a silent basis', () => {
  const { git: g, commit, dir, push, bare } = remoteFixture()
  commit('a.txt', 'a\n', 'c1')
  g('branch', 'develop'); push('develop'); g('fetch', '-q', 'origin')
  const git = gitReader(dir)
  assert.deepEqual(resolveFreshRef(git, 'origin/develop').findings, [])
  assert.deepEqual(codes(resolveFreshRef(git, 'develop').findings), ['REF_NOT_REMOTE_TRACKING'])
  assert.deepEqual(codes(resolveFreshRef(git, 'refs/heads/develop').findings), ['REF_NOT_REMOTE_TRACKING'])
  // The remote moves, the local tracking ref is not updated: stale.
  g('checkout', '-q', 'develop'); commit('b.txt', 'b\n', 'c2'); push('develop')
  g('update-ref', 'refs/remotes/origin/develop', g('rev-parse', 'HEAD~1'))
  assert.deepEqual(codes(resolveFreshRef(git, 'origin/develop').findings), ['REF_STALE'])
  // Remote not reachable: currency not proven.
  g('remote', 'set-url', 'origin', join(bare, 'does-not-exist'))
  assert.deepEqual(codes(resolveFreshRef(git, 'origin/develop').findings), ['REF_FRESHNESS_UNKNOWN'])
})

test('T-37: blobs are hashed from the object database, never from the working copy', () => {
  const { dir, commit } = fixtureRepo()
  const head = commit('scripts/runner.mjs', 'line one\nline two\n', 'c1')
  const git = gitReader(dir)
  const blob = git.blobOid(head, 'scripts/runner.mjs')
  const bound = { gitoid: { type: 'GITOID', algorithm: 'sha1', value: blob }, sha256: sha('0') }
  bound.sha256.value = sha256Hex(Buffer.from('line one\nline two\n'))
  assert.deepEqual(checkGitArtifact(git, head, 'scripts/runner.mjs', bound, 'runner'), [])
  // Working copy changes (CRLF): the check still reads the committed blob.
  writeFileSync(join(dir, 'scripts/runner.mjs'), 'line one\r\nline two\r\n')
  assert.deepEqual(checkGitArtifact(git, head, 'scripts/runner.mjs', bound, 'runner'), [])
  // A manifest bound to the hash of the working copy is rejected.
  const wrong = { gitoid: bound.gitoid, sha256: { type: 'SHA256', value: sha256Hex(readFileSync(join(dir, 'scripts/runner.mjs'))) } }
  assert.deepEqual(codes(checkGitArtifact(git, head, 'scripts/runner.mjs', wrong, 'runner')), ['ARTIFACT_SHA256_MISMATCH'])
})

const mergeStep = () => ({
  id: 'M', order: 1, type: 'OWNER_MERGE', actor: 'owner', target: 'main', depends_on: [], resumable_after_stop: false,
  preconditions: ['p'], expected_state: 's', postcheck: 'tree equal', pr_number: 1, merge_method: 'merge',
  develop_head_gitoid: oid('a'), develop_tree_gitoid: oid('b'), base_main_gitoid: oid('c'), expected_merge_tree_gitoid: oid('d'),
})
const goodObserved = () => ({
  developHead: 'a'.repeat(40), developTree: 'b'.repeat(40), mainHead: 'c'.repeat(40), expectedMergeTree: 'd'.repeat(40),
  mergeMethod: 'merge', extraCommitsOnDevelop: 0, extraCommitsOnMain: 0, deployTriggerKnown: true,
})

test('T-35: every pre-merge deviation is a blocking condition', () => {
  const step = mergeStep()
  assert.deepEqual(checkPreMerge(step, goodObserved(), { safeguardProven: true }), [])
  const cases = [
    ['MERGE_DEVELOP_HEAD', { developHead: 'e'.repeat(40) }],
    ['MERGE_DEVELOP_TREE', { developTree: 'e'.repeat(40) }],
    ['MERGE_BASE', { mainHead: 'e'.repeat(40) }],
    ['MERGE_TREE', { expectedMergeTree: 'e'.repeat(40) }],
    ['MERGE_METHOD', { mergeMethod: 'squash' }],
    ['MERGE_EXTRA_COMMITS', { extraCommitsOnDevelop: 1 }],
    ['MERGE_EXTRA_COMMITS', { extraCommitsOnMain: 2 }],
    ['MERGE_EXTRA_COMMITS', { extraCommitsOnMain: undefined }],
    ['MERGE_DEPLOY_TRIGGER_UNKNOWN', { deployTriggerKnown: false }],
  ]
  for (const [code, change] of cases) {
    assert.ok(codes(checkPreMerge(step, { ...goodObserved(), ...change }, { safeguardProven: true })).includes(code), code)
  }
  // Without the WP-I safeguard evidence the merge is not executable even with a perfect state.
  assert.deepEqual(codes(checkPreMerge(step, goodObserved())), ['MERGE_SAFEGUARD_UNPROVEN'])
})

test('T-35: the expected merge tree is computed locally from real commits', () => {
  const { dir, git: g, commit } = fixtureRepo()
  commit('base.txt', 'base\n', 'base')
  g('checkout', '-q', '-b', 'develop')
  const dev = commit('dev.txt', 'dev\n', 'dev')
  g('checkout', '-q', 'main')
  const main = g('rev-parse', 'HEAD')
  const git = gitReader(dir)
  const obs = observeForMerge(git, { developRef: 'develop', mainRef: 'main', checkedDevelop: dev, checkedMain: main, mergeMethod: 'merge', deployTriggerKnown: true })
  assert.equal(obs.extraCommitsOnDevelop, 0)
  assert.equal(obs.extraCommitsOnMain, 0)
  assert.match(obs.expectedMergeTree, /^[0-9a-f]{40}$/)
  // main moves after the check: extra commit is seen.
  commit('other.txt', 'x\n', 'extra on main')
  const later = observeForMerge(git, { developRef: 'develop', mainRef: 'main', checkedDevelop: dev, checkedMain: main, mergeMethod: 'merge', deployTriggerKnown: true })
  assert.equal(later.extraCommitsOnMain, 1)
  assert.notEqual(later.expectedMergeTree, obs.expectedMergeTree)
})

test('T-08: tree equality after the merge is evidence; a deviation is STOP and no preventive claim', () => {
  const step = mergeStep()
  const same = checkPostMergeTree(step, 'd'.repeat(40))
  assert.equal(same.ok, true)
  assert.match(same.note, /not a preventive safeguard/)
  const diff = checkPostMergeTree(step, 'e'.repeat(40))
  assert.equal(diff.ok, false)
  assert.deepEqual(codes(diff), ['POST_MERGE_TREE_MISMATCH'])
  assert.match(diff.findings[0].message, /did not prevent anything/)
  assert.doesNotMatch(diff.findings[0].message, /prevented\b(?! anything)/)
})

// --- T-33, T-34, T-37, T-38 -------------------------------------------------------------

test('T-33: location sync or location objects are rejected in the first package', () => {
  for (const change of [
    m => { m.steps[0].type = 'LOCATION_SYNC' },
    m => { m.steps[0].objects = ['public.location_names'] },
    m => { m.steps[1].target = 'DEVELOP - locations' },
    m => { m.steps[2].location_sync = true },
    m => { m.scope = 'locations' },
  ]) {
    assert.ok(codes(checkManifest(bytesOf(withChange(change)), {})).includes('LOCATION_IN_PACKAGE'))
  }
  // Free text may state the exclusion.
  assert.deepEqual(checkManifest(bytesOf(withChange(m => { m.notes = 'location sync is excluded' }))).findings, [])
})

test('T-34: shortened or foreign hashes in the GO line are STOP', () => {
  const m = baseManifest()
  const bytes = bytesOf(m)
  const full = sha256Hex(bytes)
  const line = h => `GO package=${m.package_id} workpackage=${m.workpackage_id} target="${m.target_display_name}" manifest-sha256=${h}`
  assert.deepEqual(checkGoLine(line(full), bytes, m), [])
  assert.deepEqual(codes(checkGoLine(line(full.slice(0, 8)), bytes, m)), ['GO_HASH_NOT_FULL'])
  assert.deepEqual(codes(checkGoLine(line(full.toUpperCase()), bytes, m)), ['GO_HASH_NOT_FULL'])
  assert.deepEqual(codes(checkGoLine(line(hex('f')), bytes, m)), ['GO_HASH_MISMATCH'])
  const other = bytesOf(withChange(x => { x.package_id = 'K1-OTHER' }))
  assert.deepEqual(codes(checkGoLine(line(sha256Hex(other)), bytes, m)), ['GO_HASH_MISMATCH'])
  assert.ok(codes(checkGoLine(line(full).replace('K1-SYNTH', 'K1-OTHER'), bytes, m)).includes('GO_PACKAGE_MISMATCH'))
  assert.ok(codes(checkGoLine(line(full).replace('WP-SYNTH', 'WP-OTHER'), bytes, m)).includes('GO_WORKPACKAGE_MISMATCH'))
  assert.ok(codes(checkGoLine(line(full).replace('PRODUCTION', 'DEVELOP'), bytes, m)).includes('GO_TARGET_MISMATCH'))
  assert.deepEqual(codes(checkGoLine('go please', bytes, m)), ['GO_LINE_FORMAT'])
})

test('T-37: wrong hash formats and type confusion are rejected', () => {
  assert.equal(checkHashStatement(sha('1'), 'SHA256', 'x'), null)
  assert.equal(checkHashStatement(oid('1'), 'GITOID', 'x'), null)
  const bad = [
    [{ type: 'SHA256', value: 'a'.repeat(8) }, 'SHA256'],
    [{ type: 'SHA256', value: 'A'.repeat(64) }, 'SHA256'],
    [{ type: 'SHA256', value: 'a'.repeat(63) }, 'SHA256'],
    [{ type: 'SHA256', value: 'a'.repeat(40) }, 'SHA256'],
    [{ type: 'SHA256', value: 'g'.repeat(64) }, 'SHA256'],
    [{ type: 'GITOID', algorithm: 'sha1', value: 'a'.repeat(64) }, 'GITOID'],
    [{ type: 'GITOID', algorithm: 'sha1', value: 'a'.repeat(7) }, 'GITOID'],
    [{ type: 'GITOID', value: 'a'.repeat(40) }, 'GITOID'],
    [{ type: 'GITOID', algorithm: 'sha1', value: 'a'.repeat(40) }, 'SHA256'],
    [sha('1'), 'GITOID'],
    ['a'.repeat(64), 'SHA256'],
    [null, 'SHA256'],
  ]
  for (const [statement, type] of bad) assert.notEqual(checkHashStatement(statement, type, 'x'), null, JSON.stringify(statement))
  // In the manifest: every spot is covered, including type confusion by field name and bare hashes.
  for (const change of [
    m => { m.steps[0].sql_sha256 = { type: 'GITOID', algorithm: 'sha1', value: 'a'.repeat(40) } },
    m => { m.develop_head_gitoid = { type: 'SHA256', value: 'a'.repeat(64) } },
    m => { m.develop_tree_gitoid = { type: 'GITOID', algorithm: 'sha1', value: 'abc1234' } },
    m => { m.steps[0].sql_sha256 = 'a'.repeat(64) },
    m => { m.steps[1].extra = 'deadbeefdeadbeef' },
    m => { m.steps[2].develop_evidence.sha256 = { type: 'SHA256', value: 'A'.repeat(64) } },
  ]) {
    assert.equal(checkManifest(bytesOf(withChange(change))).ok, false)
  }
})

test('T-38: a manifest with a field holding its own hash is rejected', () => {
  const m = baseManifest()
  m.manifest_sha256 = sha('4')
  assert.ok(codes(checkManifest(bytesOf(m))).includes('MANIFEST_SELF_REFERENCE'))
  for (const key of ['manifest_hash', 'manifestSha256', 'sha256_of_manifest']) {
    const x = baseManifest(); x[key] = 'ref'
    assert.ok(codes(checkManifest(bytesOf(x))).includes('MANIFEST_SELF_REFERENCE'), key)
  }
})

test('manifest bytes: BOM, CR, invalid JSON and invalid UTF-8 are rejected', () => {
  const good = bytesOf(baseManifest())
  assert.ok(codes(checkManifest(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), good]))).includes('MANIFEST_BYTES'))
  assert.ok(codes(checkManifest(Buffer.from(good.toString('utf8').replaceAll('\n', '\r\n')))).includes('MANIFEST_BYTES'))
  assert.ok(codes(checkManifest(Buffer.from('{ not json'))).includes('MANIFEST_BYTES'))
  assert.ok(codes(checkManifest(Buffer.from([0x7b, 0xff, 0x7d]))).includes('MANIFEST_BYTES'))
})

test('sequence rule: only DB_FIRST and MERGE_FIRST, MERGE_FIRST blocked, lock window over 60 minutes needs a decision', () => {
  assert.ok(codes(checkManifest(bytesOf(withChange(m => { m.sequence = 'BOTH' })))).includes('SEQUENCE_INVALID'))
  assert.ok(codes(checkManifest(bytesOf(withChange(m => { m.sequence = 'MERGE_FIRST' })))).includes('SEQUENCE_BLOCKED'))
  assert.deepEqual(checkManifest(bytesOf(withChange(m => { m.sequence = 'MERGE_FIRST' })), { successorInForce: true }).findings, [])
  assert.ok(codes(checkManifest(bytesOf(withChange(m => { m.lock_window_minutes = 90 })))).includes('LOCK_WINDOW_OVER_60'))
  assert.deepEqual(checkManifest(bytesOf(withChange(m => {
    m.lock_window_minutes = 90
    m.lock_window_owner_decision = { reason: 'long import', fallback_path: 'old payload run', upper_limit_minutes: 120 }
  }))).findings, [])
})

test('the first package rejects OWNER_MERGE steps', () => {
  const m = baseManifest()
  m.steps.push({ ...mergeStep(), order: 4, id: 'M' })
  assert.ok(codes(checkManifest(bytesOf(m), {})).includes('OWNER_MERGE_FIRST_PACKAGE'))
})

// --- T-36 -------------------------------------------------------------------------------

function stopState(over = {}) {
  return {
    stopped: true, sessionId: 's1', goSessionId: 's1', manifestSha256: 'h', boundManifestSha256: 'h', windowReopenedByOwner: true,
    preconditionsPass: { A: true, B: true, C: true },
    statuses: {
      A: { status: 'FAILED' }, B: { status: 'NOT_STARTED', readOnlyEvidence: true }, C: { status: 'NOT_STARTED', readOnlyEvidence: true },
    },
    ...over,
  }
}

test('T-36: the narrow continuation of C after A failed passes only with all five conditions', () => {
  assert.deepEqual(mayStart(baseManifest(), 'C', stopState()), [])
})

test('T-36: each negative variant is refused on its own', () => {
  const m = baseManifest()
  const refuse = (manifest, state, code, step = 'C') => assert.ok(codes(mayStart(manifest, step, state)).includes(code), code)
  refuse(withChange(x => { x.steps[2].resumable_after_stop = false }), stopState(), 'NOT_RESUMABLE')
  refuse(withChange(x => { delete x.steps[2].independent_of_failed_steps }), stopState(), 'NOT_INDEPENDENT')
  refuse(m, stopState({ statuses: { A: { status: 'FAILED' }, B: { status: 'NOT_STARTED', readOnlyEvidence: true }, C: { status: 'NOT_STARTED' } } }), 'STEP_NOT_STARTABLE')
  refuse(m, stopState({ statuses: { A: { status: 'FAILED' } } }), 'STEP_NOT_STARTABLE')
  refuse(m, stopState({ preconditionsPass: { C: false } }), 'PRECONDITIONS_NOT_PASS')
  refuse(m, stopState({ preconditionsPass: {} }), 'PRECONDITIONS_NOT_PASS')
  refuse(m, stopState({ sessionId: 's2' }), 'SESSION_DIFFERS')
  refuse(m, stopState({ manifestSha256: 'changed' }), 'MANIFEST_CHANGED')
  refuse(m, stopState({ windowReopenedByOwner: false }), 'WINDOW_NOT_REOPENED')
  refuse(m, stopState(), 'DEPENDENCY_NOT_COMMITTED', 'B') // B depends on A (FAILED)
  refuse(m, stopState(), 'STEP_NOT_STARTABLE', 'A') // the failed step is never repeated
  refuse(m, stopState({ statuses: { A: { status: 'UNKNOWN' }, B: { status: 'NOT_STARTED', readOnlyEvidence: true }, C: { status: 'COMMITTED' } } }), 'STEP_NOT_STARTABLE')
  assert.ok(codes(mayStart(m, 'X', stopState())).includes('STEP_UNKNOWN'))
  // C depending on A (not independent) is blocked even if flagged resumable.
  refuse(withChange(x => { x.steps[2].depends_on = ['A'] }), stopState(), 'DEPENDENCY_NOT_COMMITTED')
})

test('without a STOP the normal order is still enforced', () => {
  const m = baseManifest()
  const ok = { stopped: false, sessionId: 's', goSessionId: 's', manifestSha256: 'h', boundManifestSha256: 'h', statuses: { A: { status: 'COMMITTED' }, B: { status: 'NOT_STARTED', readOnlyEvidence: true } } }
  assert.deepEqual(mayStart(m, 'B', ok), [])
  assert.ok(codes(mayStart(m, 'B', { ...ok, statuses: { A: { status: 'STARTED' } } })).includes('DEPENDENCY_NOT_COMMITTED'))
})

// --- WP-C reuse and CLI ---------------------------------------------------------------

test('payload check reuses the WP-C runner serialization', async () => {
  const runner = await import('../scripts/sync-scmdb-blueprint-catalog.mjs')
  const built = await runner.buildPinnedLivePayload()
  const sha256 = runner.serializeSyncPayload(built.payload).sha256
  const step = { id: 'R', type: 'OWNER_RPC', payload_sha256: { type: 'SHA256', value: sha256 }, expect_version: built.pin.version }
  assert.deepEqual(await checkPayloadAgainstManifest(step), [])
  assert.deepEqual(codes(await checkPayloadAgainstManifest({ ...step, payload_sha256: sha('0') })), ['PAYLOAD_MISMATCH'])
  assert.deepEqual(codes(await checkPayloadAgainstManifest({ ...step, expect_version: '0.0.0' })), ['VERSION_MISMATCH'])
})

const cli = async argv => { let text = ''; const code = await main(argv, { out: s => { text += s }, err: s => { text += s } }); return { code, text } }

function writeManifest(dir, m) {
  const file = join(dir, 'manifest.json')
  writeFileSync(file, bytesOf(m))
  return file
}

/** Binds the SQL steps of a manifest to real files written next to it; returns the --sql arguments. */
function bindSql(dir, m, contents = {}) {
  const args = []
  for (const step of m.steps.filter(x => x.type === 'SQL')) {
    const bytes = Buffer.from(contents[step.id] ?? `select '${step.id}';\n`)
    const file = join(dir, `${step.id}.sql`)
    writeFileSync(file, bytes)
    step.sql_sha256 = { type: 'SHA256', value: sha256Hex(bytes) }
    step.develop_evidence.sha256 = step.sql_sha256
    args.push('--sql', `${step.id}=${file}`)
  }
  return args
}
const sqlManifest = (dir, contents) => { const m = baseManifest(); return { m, args: bindSql(dir, m, contents) } }

test('CLI: PASS exits 0, STOP exits 2, usage exits 1; output carries no GO claim', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'k1-wpd-cli-'))
  const { m, args } = sqlManifest(dir)
  const file = writeManifest(dir, m)
  const pass = await cli(['--manifest', file, '--package-kind', 'first', ...args])
  assert.equal(pass.code, 0, pass.text)
  assert.match(pass.text, /PASS: evidence only, this is no GO/)
  assert.match(pass.text, new RegExp(sha256Hex(bytesOf(m))))
  const bad = await cli(['--manifest', file, '--package-kind', 'first', ...args, '--go-line', 'GO package=K1-SYNTH workpackage=WP-SYNTH target="PRODUCTION - Synthetic Target" manifest-sha256=abcd1234'])
  assert.equal(bad.code, 2)
  assert.match(bad.text, /STOP GO_HASH_NOT_FULL/)
  assert.equal((await cli([])).code, 1)
  assert.equal((await cli(['--manifest', file, '--package-kind', 'first', '--bogus'])).code, 1)
})

test('CLI: the package kind is mandatory and must agree with the manifest (fail closed)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'k1-wpd-kind-'))
  const m = baseManifest()
  m.steps.push({ ...mergeStep(), order: 4, id: 'M', expected_deploy_trigger: 'Vercel deploy from main' })
  const args = bindSql(dir, m)
  const file = writeManifest(dir, m)
  assert.equal((await cli(['--manifest', file, ...args])).code, 1) // no kind: usage error, nothing passes
  assert.equal((await cli(['--manifest', file, '--package-kind', 'sometimes', ...args])).code, 1)
  const first = await cli(['--manifest', file, '--package-kind', 'first', ...args])
  assert.equal(first.code, 2)
  assert.match(first.text, /OWNER_MERGE/)
  const later = await cli(['--manifest', file, '--package-kind', 'later', ...args])
  assert.match(later.text, /PACKAGE_KIND_MISMATCH/) // manifest says first
  // Library level: a missing kind is never read as "not the first package".
  const raw = codes(rawCheckManifest(bytesOf(m), {}))
  assert.ok(raw.includes('PACKAGE_KIND_MISSING'))
  assert.ok(raw.includes('OWNER_MERGE_FIRST_PACKAGE'))
})

test('T-33 via CLI: a bound SQL artifact that mentions location is STOP, missing or unreadable SQL is STOP', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'k1-wpd-loc-'))
  for (const sql of ['create table public.location_names (id int);\n', '-- sync of Locations\nselect 1;\n', 'select * from "LOCATION";\n']) {
    const { m, args } = sqlManifest(dir, { A: sql })
    const run = await cli(['--manifest', writeManifest(dir, m), '--package-kind', 'first', ...args])
    assert.equal(run.code, 2)
    assert.match(run.text, /STOP LOCATION_IN_PACKAGE: step A/)
  }
  // Hash-correct but not valid UTF-8: unclassifiable.
  const { m, args } = sqlManifest(dir, { A: Buffer.from([0x73, 0xff, 0x3b]).toString('latin1') })
  writeFileSync(join(dir, 'A.sql'), Buffer.from([0x73, 0xff, 0x3b]))
  m.steps[0].sql_sha256 = { type: 'SHA256', value: sha256Hex(Buffer.from([0x73, 0xff, 0x3b])) }
  m.steps[0].develop_evidence.sha256 = m.steps[0].sql_sha256
  assert.match((await cli(['--manifest', writeManifest(dir, m), '--package-kind', 'first', ...args])).text, /SQL_UNCLASSIFIABLE/)
  // No file supplied for an SQL step: cannot classify.
  const { m: m2 } = sqlManifest(dir)
  const none = await cli(['--manifest', writeManifest(dir, m2), '--package-kind', 'first'])
  assert.equal(none.code, 2)
  assert.match(none.text, /SQL_BYTES_MISSING/)
  // For a later package the first-package exclusion does not apply.
  const { m: m3, args: a3 } = sqlManifest(dir, { A: 'select 1 -- location\n' })
  m3.package_kind = 'later'
  assert.equal((await cli(['--manifest', writeManifest(dir, m3), '--package-kind', 'later', ...a3])).code, 0)
  assert.deepEqual(classifySqlBytes({ id: 'X' }, Buffer.from('select 1;')), [])
  assert.ok(codes(checkSqlArtifacts(m2, { Z: Buffer.from('x') })).includes('SQL_STEP_UNKNOWN'))
})

test('T-33: the payload key names (not values) are scanned for location fields', async () => {
  const { payloadKeyNames } = await import('../scripts/k1-manifest-check.mjs')
  assert.ok([...payloadKeyNames({ p_rows: [{ a: 1, location_id: 2 }] })].some(k => /locat/i.test(k)))
  assert.ok(![...payloadKeyNames({ p_rows: [{ pool_name: 'Location Pool' }] })].some(k => /locat/i.test(k)))
  const runner = await import('../scripts/sync-scmdb-blueprint-catalog.mjs')
  const built = await runner.buildPinnedLivePayload()
  assert.ok(![...payloadKeyNames(built.payload)].some(k => /locat/i.test(k)))
})

// --- End-to-end CLI: T-35 pre-merge and T-08 post-merge from a real repository ---------------

function mergeScenario() {
  const f = remoteFixture()
  const { git: g, commit, dir, push } = f
  commit('base.txt', 'base\n', 'base')
  push('main')
  g('checkout', '-q', '-b', 'develop')
  const dev = commit('dev.txt', 'dev\n', 'dev')
  push('develop'); g('fetch', '-q', 'origin')
  g('checkout', '-q', 'main')
  const git = gitReader(dir)
  const mainHead = g('rev-parse', 'main')
  const mergeTree = git.mergeTree(mainHead, dev)
  const m = baseManifest()
  m.package_kind = 'later'
  m.steps.push({
    ...mergeStep(), order: 4, id: 'M', expected_deploy_trigger: 'Vercel production deploy from main',
    develop_head_gitoid: { type: 'GITOID', algorithm: 'sha1', value: dev },
    develop_tree_gitoid: { type: 'GITOID', algorithm: 'sha1', value: git.treeOf(dev) },
    base_main_gitoid: { type: 'GITOID', algorithm: 'sha1', value: mainHead },
    expected_merge_tree_gitoid: { type: 'GITOID', algorithm: 'sha1', value: mergeTree },
  })
  const out = mkdtempSync(join(tmpdir(), 'k1-wpd-e2e-'))
  const args = bindSql(out, m)
  const file = writeManifest(out, m)
  return { ...f, reader: git, dev, mainHead, mergeTree, file, args, step: m.steps[3] }
}

test('T-35 via CLI: a perfect state is still STOP because the WP-I safeguard is unproven', async () => {
  const s = mergeScenario()
  const run = await cli(['--manifest', s.file, '--package-kind', 'later', ...s.args, '--repo', s.dir, '--pre-merge', 'M', '--develop-ref', 'origin/develop', '--main-ref', 'origin/main', '--merge-method', 'merge'])
  assert.equal(run.code, 2)
  assert.deepEqual(run.text.match(/STOP \w+/g), ['STOP MERGE_SAFEGUARD_UNPROVEN'], run.text)
})

test('T-35 via CLI: every deviation is STOP', async () => {
  const s = mergeScenario()
  const common = ['--manifest', s.file, '--package-kind', 'later', ...s.args, '--repo', s.dir, '--pre-merge', 'M']
  const refs = ['--develop-ref', 'origin/develop', '--main-ref', 'origin/main']
  assert.match((await cli([...common, ...refs, '--merge-method', 'squash'])).text, /MERGE_METHOD/)
  // missing arguments are usage errors, never defaults
  assert.equal((await cli([...common, '--develop-ref', 'origin/develop', '--merge-method', 'merge'])).code, 1)
  assert.equal((await cli([...common, ...refs])).code, 1)
  // local refs are no basis
  assert.match((await cli([...common, '--develop-ref', 'develop', '--main-ref', 'main', '--merge-method', 'merge'])).text, /REF_NOT_REMOTE_TRACKING/)
  // unknown deploy trigger in the manifest blocks the merge
  const git = gitReader(s.dir)
  const noTrigger = { ...s.step, expected_deploy_trigger: '' }
  assert.ok(codes(runPreMerge(noTrigger, git, { developRef: 'origin/develop', mainRef: 'origin/main', mergeMethod: 'merge' })).includes('MERGE_DEPLOY_TRIGGER_UNKNOWN'))
  // a further commit on develop (remote and tracking ref updated): head, tree, merge tree and extra commit deviate
  s.git('checkout', '-q', 'develop'); s.commit('extra.txt', 'x\n', 'extra'); s.push('develop'); s.git('fetch', '-q', 'origin'); s.git('checkout', '-q', 'main')
  const moved = await cli([...common, ...refs, '--merge-method', 'merge'])
  for (const c of ['MERGE_DEVELOP_HEAD', 'MERGE_DEVELOP_TREE', 'MERGE_TREE', 'MERGE_EXTRA_COMMITS', 'MERGE_SAFEGUARD_UNPROVEN']) assert.match(moved.text, new RegExp(c), c)
  // the remote main moves on without a fetch: stale tracking ref
  s.commit('main2.txt', 'm\n', 'main moved'); s.push('main')
  s.git('update-ref', 'refs/remotes/origin/main', s.mainHead)
  assert.match((await cli([...common, ...refs, '--merge-method', 'merge'])).text, /REF_STALE/)
})

test('T-08 via CLI: the tree is read from the repository; a real deviating tree is STOP', async () => {
  const s = mergeScenario()
  const args = ['--manifest', s.file, '--package-kind', 'later', ...s.args, '--repo', s.dir, '--post-merge', 'M', '--main-ref', 'origin/main']
  const before = await cli(args)
  assert.equal(before.code, 2)
  assert.match(before.text, /POST_MERGE_TREE_MISMATCH/)
  assert.match(before.text, /did not prevent anything/)
  assert.match(before.text, new RegExp(`main ${s.mainHead} tree ${s.reader.treeOf(s.mainHead)} \\(read from the repository\\)`))
  // The merge happens in the test fixture only: the tree then equals the bound tree.
  s.git('merge', '-q', '--no-ff', '-m', 'merge develop', 'origin/develop'); s.push('main'); s.git('fetch', '-q', 'origin')
  const after = await cli(args)
  assert.equal(after.code, 0, after.text)
  assert.match(after.text, /not a preventive safeguard/)
  assert.match(after.text, new RegExp(s.mergeTree))
  // There is no argument to hand in a tree.
  assert.equal((await cli([...args, '--main-tree', s.mergeTree])).code, 1)
  assert.equal(runPostMerge(s.step, s.reader, { mainRef: 'main' }).ok, false)
})
