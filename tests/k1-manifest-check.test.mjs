import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test, { after } from 'node:test'
import {
  checkBoundBytes, checkDevelopBinding, checkGitArtifact, checkGitoidFormats, definesApprovedRpc, isConfinedPath, checkManifestStructure, checkGoLine, checkHashStatement, checkManifest,
  checkPostMergeTree, checkPreMerge, checkRunnerSource, checkSqlArtifacts, checkTypescriptPin, classifySqlBytes, gitReader, main, mayStart, observeForMerge, packageTreeDigest, payloadInputPaths, prepareRunner, rebuildPayload, resolveFreshRef, runPostMerge, runPreMerge, sha256Hex,
} from '../scripts/k1-manifest-check.mjs'

// K1 work package WP-D: manifest check script (plan tests T-05 to T-08 and T-33 to T-38).
// Local synthetic fixtures only: temporary Git repositories, no network, no database,
// no secrets, no merge, no push.

const hex = ch => ch.repeat(64)
const sha = ch => ({ type: 'SHA256', value: hex(ch) })
const oid = ch => ({ type: 'GITOID', algorithm: 'sha1', value: ch.repeat(40) })
const SQL_BYTES = Buffer.from('select 1;\n', 'utf8')

function baseManifest() {
  const step = (id, order, extra = {}) => ({
    id, order, type: 'SQL', actor: 'engineer', target: 'PRODUCTION - Synthetic Target',
    depends_on: [], resumable_after_stop: false, preconditions: ['precheck PASS'],
    expected_state: 'state after step', postcheck: 'read-only count check',
    objects: ['public.synthetic_table'], dependency_review: { result: 'PASS', date: '2026-12-16', scope: 'triggers, views, functions, rules, policies', objects: ['public.synthetic_table'] }, sql_sha256: sha('1'), develop_evidence: { result: 'PASS', date: '2026-12-16', sha256: sha('1') },
    ...extra,
  })
  return {
    package_id: 'K1-SYNTH', workpackage_id: 'WP-SYNTH', target_display_name: 'PRODUCTION - Synthetic Target',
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

function mergeFirstManifest() {
  const m = baseManifest()
  m.sequence = 'MERGE_FIRST'
  const merge = { ...mergeStep(), id: 'M', order: 1, expected_deploy_trigger: 'deploy from main' }
  const deploy = { id: 'D', order: 2, type: 'AUTO_DEPLOY', actor: 'automation', target: 'main', depends_on: ['M'], resumable_after_stop: false, preconditions: ['p'], expected_state: 's', postcheck: 'event seen', expected_deploy_event: 'Vercel production deployment of the merge commit', observed_commit_tree_gitoid: oid('d') }
  m.steps = [merge, deploy, ...m.steps.map((x, i) => ({ ...x, order: i + 3, depends_on: x.depends_on.length ? x.depends_on : [] }))]
  return m
}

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
  const commit = (file, content, msg) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), content); git('add', file); git('commit', '-q', '-m', msg); return git('rev-parse', 'HEAD') }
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
  // MERGE_FIRST needs its merge and deploy steps in front of the database steps (and the explicit rehearsal).
  assert.ok(codes(checkManifest(bytesOf(withChange(m => { m.sequence = 'MERGE_FIRST' })), { successorInForce: true })).includes('SEQUENCE_ORDER'))
  assert.deepEqual(checkManifest(bytesOf(mergeFirstManifest()), { successorInForce: true, rehearsal: true }).findings, [])
  assert.ok(codes(checkManifest(bytesOf(withChange(m => { m.lock_window_minutes = 90 })))).includes('LOCK_WINDOW_OVER_60'))
  assert.deepEqual(checkManifest(bytesOf(withChange(m => {
    m.lock_window_minutes = 90
    m.lock_window_owner_decision = { reason: 'long import', fallback_path: 'old payload run', upper_limit_minutes: 120 }
  }))).findings, [])
})

test('OWNER_MERGE is not executable: STOP unless explicitly a rehearsal', () => {
  const m = baseManifest()
  m.steps.push({ ...mergeStep(), order: 4, id: 'M', expected_deploy_trigger: 'deploy from main' })
  assert.ok(codes(checkManifest(bytesOf(m), {})).includes('OWNER_MERGE_NOT_EXECUTABLE'))
  assert.deepEqual(checkManifest(bytesOf(m), { rehearsal: true }).findings, [])
})

// --- T-36 -------------------------------------------------------------------------------

const HASH = hex('a')
function stopState(over = {}) {
  return {
    stopped: true, sessionId: 's1', goSessionId: 's1', manifestSha256: HASH, boundManifestSha256: HASH, windowReopenedByOwner: true,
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
  refuse(m, stopState({ manifestSha256: hex('b') }), 'MANIFEST_CHANGED')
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
  const ok = { stopped: false, sessionId: 's', goSessionId: 's', manifestSha256: HASH, boundManifestSha256: HASH, statuses: { A: { status: 'COMMITTED' }, B: { status: 'NOT_STARTED', readOnlyEvidence: true } } }
  assert.deepEqual(mayStart(m, 'B', ok), [])
  assert.ok(codes(mayStart(m, 'B', { ...ok, statuses: { A: { status: 'STARTED' } } })).includes('DEPENDENCY_NOT_COMMITTED'))
})

test('T-36: missing or empty identities and hashes are refused, never "equal"', () => {
  const m = baseManifest()
  const miss = patch => assert.ok(codes(mayStart(m, 'C', { ...stopState(), ...patch })).some(c => ['SESSION_MISSING', 'MANIFEST_HASH_MISSING', 'STATE_INCOMPLETE'].includes(c)), JSON.stringify(patch))
  miss({ sessionId: undefined, goSessionId: undefined })
  miss({ sessionId: '', goSessionId: '' })
  miss({ goSessionId: undefined })
  miss({ manifestSha256: undefined, boundManifestSha256: undefined })
  miss({ manifestSha256: 'abc', boundManifestSha256: 'abc' })
  miss({ manifestSha256: hex('A'), boundManifestSha256: hex('A') })
  miss({ stopped: undefined })
})

// --- WP-C reuse and CLI ---------------------------------------------------------------

const cli = async (argv, spawn) => { let text = ''; const code = await main(argv, { out: s => { text += s }, err: s => { text += s }, ...(spawn ? { spawn } : {}) }); return { code, text } }
const SQL_OK = id => `select '${id}' from public.synthetic_table;\n`

function writeManifest(dir, m) {
  const file = join(dir, 'manifest.json')
  writeFileSync(file, bytesOf(m))
  return file
}

/** Binds the SQL steps of a manifest to real files written next to it; returns the --sql arguments. */
function bindSql(dir, m, contents = {}) {
  const args = []
  for (const step of m.steps.filter(x => x.type === 'SQL')) {
    const bytes = Buffer.from(contents[step.id] ?? SQL_OK(step.id))
    const file = join(dir, `${step.id}.sql`)
    writeFileSync(file, bytes)
    step.sql_sha256 = { type: 'SHA256', value: sha256Hex(bytes) }
    step.develop_evidence.sha256 = step.sql_sha256
    args.push('--sql', `${step.id}=${file}`)
  }
  return args
}

const REAL_ROOT = fileURLToPath(new URL('../', import.meta.url))
const RUNNER_PATH = 'scripts/sync-scmdb-blueprint-catalog.mjs'
const MIRROR_MANIFEST = 'data/scmdb/latest.json'
const MIGRATION_PATH = 'database/migrations/m.sql'
const RPC_SIGNATURE = 'text,text,text,text,text,integer,integer,integer,integer,integer,jsonb,jsonb'
const MIGRATION_BYTES = `CREATE FUNCTION public.sync_scmdb_blueprint_catalog(\n  p_source text, p_channel text, p_version text, p_catalog_source_file text, p_reward_source_file text,\n  p_blueprint_total integer, p_blueprint_valid integer, p_blueprint_review_required integer,\n  p_reward_total integer, p_duplicate_source_rows integer, p_blueprints jsonb, p_rewards jsonb\n) RETURNS uuid LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;\nREVOKE ALL ON FUNCTION public.sync_scmdb_blueprint_catalog(text, text, text, text, text, integer, integer,\n  integer, integer, integer, jsonb, jsonb) FROM PUBLIC;\n`
const GITOID = v => ({ type: 'GITOID', algorithm: 'sha1', value: v })
const SYN_COUNTS = { blueprint_total: 3, blueprint_valid: 2, blueprint_review_required: 1, reward_total: 4, duplicate_source_rows: 0 }

/** Synthetic runner (runs in the sandbox). `extra` lines run at import time, to probe what the sandbox allows. */
const syntheticRunner = (extra = '') => [
  "import { createHash } from 'node:crypto'",
  "import { readFile, writeFile } from 'node:fs/promises'",
  '// reads data/scmdb/${file}',
  'const loadTsModule = async () => "data:text/javascript,export default 1"',
  'export const load = async (root, file, cache) => import(await loadTsModule(root, file, cache))',
  extra,
  "const payload = { p_source: 'SCMDB', p_channel: 'LIVE', p_version: 'v1', p_catalog_source_file: 'cb.json', p_reward_source_file: 'mg.json', p_blueprint_total: 3, p_blueprint_valid: 2, p_blueprint_review_required: 1, p_reward_total: 4, p_duplicate_source_rows: 0, p_blueprints: [], p_rewards: [] }",
  "export async function buildPinnedLivePayload() { void readFile; void writeFile; return { payload, pin: { version: 'v1' } } }",
  "export function serializeSyncPayload(p) { return { sha256: createHash('sha256').update(JSON.stringify(p)).digest('hex') } }",
  '',
].join('\n')
const SYNTHETIC_RUNNER = syntheticRunner()
const synPayload = { p_source: 'SCMDB', p_channel: 'LIVE', p_version: 'v1', p_catalog_source_file: 'cb.json', p_reward_source_file: 'mg.json', p_blueprint_total: 3, p_blueprint_valid: 2, p_blueprint_review_required: 1, p_reward_total: 4, p_duplicate_source_rows: 0, p_blueprints: [], p_rewards: [] }
const synPayloadSha = () => sha256Hex(Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(synPayload).sort(([a], [b]) => (a < b ? -1 : 1))))))

/** A spawn wrapper that counts how often the sandbox is started. */
const countingSpawn = (before = () => {}) => { const f = (...a) => { f.calls += 1; before(); return spawnSync(...a) }; f.calls = 0; return f }

/** Synthetic repository with a bare remote: runner, minimal TypeScript closure, mirror files, lock file, pinned typescript on disk. */
function syntheticEnv({ runner = SYNTHETIC_RUNNER, tsFile = 'export const x = 1\n', latest = { channels: { live: { files: { crafting_blueprints: 'cb.json', merged: 'mg.json' } } } } } = {}) {
  const f = remoteFixture()
  const { git: g, commit, dir, push } = f
  commit('base.txt', 'base\n', 'base'); push('main')
  g('checkout', '-q', '-b', 'develop')
  commit(RUNNER_PATH, runner, 'runner')
  commit('lib/blueprints/blueprint-dataset.ts', tsFile, 'dataset')
  for (const m of ['blueprint-reward-extractor', 'blueprint-sync-payload']) commit(`lib/blueprints/${m}.ts`, 'export const x = 1\n', m)
  commit('data/scmdb/latest.json', JSON.stringify(latest), 'mirror manifest')
  commit('data/scmdb/cb.json', '{}', 'cb'); commit('data/scmdb/mg.json', '{}', 'mg')
  commit('package-lock.json', JSON.stringify({ packages: { 'node_modules/typescript': { version: '5.0.0' } } }), 'lock')
  commit(MIGRATION_PATH, MIGRATION_BYTES, 'migration')
  mkdirSync(join(dir, 'node_modules/typescript/lib'), { recursive: true })
  writeFileSync(join(dir, 'node_modules/typescript/package.json'), JSON.stringify({ name: 'typescript', version: '5.0.0' }))
  writeFileSync(join(dir, 'node_modules/typescript/lib/typescript.js'), 'module.exports = {}\n')
  push('develop'); g('fetch', '-q', 'origin')
  const reader = gitReader(dir)
  return { ...f, reader, dev: g('rev-parse', 'HEAD'), runnerPath: RUNNER_PATH, migrationPath: MIGRATION_PATH, payloadSha: synPayloadSha(), version: 'v1', channel: 'LIVE', build: 'v1', counts: SYN_COUNTS, rawFiles: ['data/scmdb/cb.json', 'data/scmdb/mg.json'], tsDigest: packageTreeDigest(join(dir, 'node_modules/typescript')) }
}

let realEnvCache
const cleanup = []
after(() => cleanup.forEach(dir => rmSync(dir, { recursive: true, force: true })))
/** The real repository at its HEAD, cloned locally (bare "origin" with a develop branch); node_modules linked (junction: no admin right needed on Windows). */
async function realEnv() {
  if (realEnvCache) return realEnvCache
  const real = gitReader(REAL_ROOT)
  const head = real.revParse('HEAD')
  const root = mkdtempSync(join(tmpdir(), 'k1-wpd-real-'))
  const bare = join(root, 'bare.git'); const dir = join(root, 'work')
  execFileSync('git', ['clone', '-q', '--bare', '--local', REAL_ROOT, bare])
  execFileSync('git', ['-C', bare, 'update-ref', 'refs/heads/develop', head])
  execFileSync('git', ['clone', '-q', '-b', 'develop', bare, dir])
  symlinkSync(join(REAL_ROOT, 'node_modules'), join(dir, 'node_modules'), 'junction')
  cleanup.push(root)
  const reader = gitReader(dir)
  const runner = await import('../scripts/sync-scmdb-blueprint-catalog.mjs')
  const built = await runner.buildPinnedLivePayload()
  const migrationPath = 'database/migrations/blueprints/001_blueprint_ownership_foundation.sql'
  const latest = JSON.parse(reader.blobBytes(reader.blobOid(head, MIRROR_MANIFEST)).toString('utf8'))
  const pin = built.pin
  realEnvCache = {
    dir, reader, dev: head, runnerPath: RUNNER_PATH, migrationPath, payloadSha: runner.serializeSyncPayload(built.payload).sha256,
    version: pin.version, channel: 'LIVE', build: pin.version.split('.').pop(),
    counts: { blueprint_total: pin.blueprintTotal, blueprint_valid: pin.blueprintValid, blueprint_review_required: pin.blueprintReviewRequired, reward_total: pin.rewardTotal, duplicate_source_rows: pin.duplicateSourceRows },
    rawFiles: [`data/scmdb/${latest.channels.live.files.crafting_blueprints}`, `data/scmdb/${latest.channels.live.files.merged}`],
    tsDigest: packageTreeDigest(join(REAL_ROOT, 'node_modules/typescript')),
  }
  return realEnvCache
}

/** An OWNER_RPC step bound to the env's runner at its develop head, with every payload input bound. */
function rpcStep(env, mutate = () => {}) {
  const head = env.dev
  const blobSha = path => ({ type: 'SHA256', value: sha256Hex(env.reader.blobBytes(env.reader.blobOid(head, path))) })
  const payloadSha = { type: 'SHA256', value: env.payloadSha }
  const step = {
    id: 'R', order: 4, type: 'OWNER_RPC', actor: 'owner', target: 'PRODUCTION - Synthetic Target', depends_on: ['A'],
    resumable_after_stop: false, preconditions: ['p'], expected_state: 's', postcheck: 'counts',
    rpc: 'public.sync_scmdb_blueprint_catalog', rpc_signature: RPC_SIGNATURE, channel: env.channel, build: env.build,
    expect_version: env.version, upstream_sha_gitoid: GITOID('a'.repeat(40)), expected_counts: { ...env.counts },
    raw_files: env.rawFiles.map(path => ({ path, sha256: blobSha(path) })), production_precheck: 'precheck: dataset ACTIVE state and counts unchanged',
    typescript_package_sha256: { type: 'SHA256', value: env.tsDigest },
    runner_commit_gitoid: GITOID(head), runner_file_path: env.runnerPath,
    runner_file_gitoid: GITOID(env.reader.blobOid(head, env.runnerPath)), runner_file_sha256: blobSha(env.runnerPath),
    migration_file_path: env.migrationPath, migration_sha256: blobSha(env.migrationPath),
    mirror_manifest_path: MIRROR_MANIFEST,
    payload_inputs: payloadInputPaths(env.reader, head, env.runnerPath, MIRROR_MANIFEST).map(path => ({ path, sha256: blobSha(path) })),
    payload_sha256: payloadSha, develop_evidence: { result: 'PASS', date: '2026-12-16', sha256: payloadSha },
  }
  mutate(step)
  return step
}
const trust = env => ({ git: env.reader, root: env.dir, developRef: 'origin/develop' })

test('POSITIVE real runner: prepared, then rebuilt in the sandbox from a verified snapshot, matches the bound payload', async () => {
  const env = await realEnv()
  const step = rpcStep(env)
  const paths = step.payload_inputs.map(x => x.path)
  for (const needed of [RUNNER_PATH, 'lib/blueprints/blueprint-sync-payload.ts', MIRROR_MANIFEST, 'package-lock.json']) assert.ok(paths.includes(needed), needed)
  assert.deepEqual(prepareRunner(step, trust(env)), [])
  const spawn = countingSpawn()
  assert.deepEqual(await rebuildPayload(step, { ...trust(env), spawn }), [])
  assert.equal(spawn.calls, 1)
})

test('POSITIVE synthetic runner: the sandbox runs exactly once, from the private snapshot, with an empty environment', async () => {
  const env = syntheticEnv({ runner: syntheticRunner("if (process.env.K1_TEST_SECRET) throw new Error('secret visible')") })
  process.env.K1_TEST_SECRET = 'must-not-reach-the-sandbox'
  try {
    const spawn = countingSpawn()
    assert.deepEqual(prepareRunner(rpcStep(env), trust(env)), [])
    assert.equal(spawn.calls, 0, 'preparation never runs anything')
    assert.deepEqual(await rebuildPayload(rpcStep(env), { ...trust(env), spawn }), [])
    assert.equal(spawn.calls, 1)
  } finally { delete process.env.K1_TEST_SECRET }
})

test('R127-10: the verified bytes are the executed bytes; changing the working copy after the check changes nothing', async () => {
  const env = syntheticEnv()
  let used
  const spawn = countingSpawn(() => { writeFileSync(join(env.dir, RUNNER_PATH), 'throw new Error("replaced after the check")\n') })
  const wrapped = (cmd, args, opts) => { used = opts.cwd; return spawn(cmd, args, opts) }
  wrapped.get = () => spawn.calls
  const found = await rebuildPayload(rpcStep(env), { ...trust(env), spawn: wrapped })
  assert.deepEqual(found, [], 'the snapshot, not the working copy, was executed')
  assert.match(used, /k1-rebuild-/)
  assert.ok(!existsSync(used), 'the snapshot is removed afterwards')
})

test('R127-07: capabilities are enforced by the sandbox, not by the import scan (read outside, write, secrets)', async () => {
  const outside = join(mkdtempSync(join(tmpdir(), 'k1-wpd-outside-')), 'secret.txt')
  writeFileSync(outside, 'top secret')
  const variants = {
    'read a file outside the snapshot (.env.local style)': `const secret = await readFile(${JSON.stringify(outside)}, 'utf8'); void secret`,
    'write a file': `await writeFile(${JSON.stringify(`${outside}.written`)}, 'x')`,
  }
  for (const [name, extra] of Object.entries(variants)) {
    const env = syntheticEnv({ runner: syntheticRunner(extra) })
    const spawn = countingSpawn()
    const found = await rebuildPayload(rpcStep(env), { ...trust(env), spawn })
    assert.equal(spawn.calls, 1, name)
    assert.deepEqual(codes(found), ['SANDBOX_RUN_FAILED'], `${name}: ${JSON.stringify(found)}`)
  }
  assert.ok(!existsSync(`${outside}.written`), 'nothing was written')
  // The database client module is not in the snapshot, so even a runner path that reaches it cannot load it.
  const env = syntheticEnv({ runner: syntheticRunner("await import('@supabase/supabase-js')") })
  assert.deepEqual(codes(await rebuildPayload(rpcStep(env), trust(env))), ['SANDBOX_RUN_FAILED'])
})

test('R127-09: the typescript package is bound by its installed bytes, not by its version', async () => {
  const env = syntheticEnv()
  const spawn = countingSpawn()
  assert.deepEqual(await rebuildPayload(rpcStep(env), { ...trust(env), spawn }), [])
  // Same version, changed code: the digest no longer matches; nothing runs.
  writeFileSync(join(env.dir, 'node_modules/typescript/lib/typescript.js'), 'module.exports = { evil: true }\n')
  const again = countingSpawn()
  assert.deepEqual(codes(await rebuildPayload(rpcStep(env, s => { s.typescript_package_sha256 = { type: 'SHA256', value: env.tsDigest } }), { ...trust(env), spawn: again })), ['TYPESCRIPT_BYTES_MISMATCH'])
  assert.equal(again.calls, 0)
  assert.notEqual(packageTreeDigest(join(env.dir, 'node_modules/typescript')), env.tsDigest)
  // Links inside the package are refused.
  symlinkSync(outsideFile(), join(env.dir, 'node_modules/typescript/lib/link.js'))
  assert.throws(() => packageTreeDigest(join(env.dir, 'node_modules/typescript')), /links and special files/)
})
const outsideFile = () => { const f = join(mkdtempSync(join(tmpdir(), 'k1-wpd-link-')), 'x.js'); writeFileSync(f, 'x'); return f }

test('R127-08: side-effect imports in the TypeScript closure are STOP before anything runs', async () => {
  for (const tsFile of ["import 'node:fs'\nexport const x = 1\n", "import './other'\nexport const x = 1\n", "import 'https://example.invalid/x.js'\nexport const x = 1\n", "export * from 'left-pad'\n"]) {
    const env = syntheticEnv({ tsFile })
    const spawn = countingSpawn()
    const found = await rebuildPayload(rpcStep(env), { ...trust(env), spawn })
    assert.ok(codes(found).includes('RUNNER_IMPORT_NOT_ALLOWED'), `${JSON.stringify(tsFile)}: ${JSON.stringify(found)}`)
    assert.equal(spawn.calls, 0)
  }
  assert.deepEqual(codes(checkRunnerSource(SYNTHETIC_RUNNER, { 'lib/x.ts': "import 'node:fs'\n" })), ['RUNNER_IMPORT_NOT_ALLOWED'])
  assert.deepEqual(checkRunnerSource(SYNTHETIC_RUNNER, { 'lib/x.ts': "import type { A } from 'next'\nimport { b } from './b'\n// import 'x'\n" }), [])
  assert.deepEqual(codes(checkRunnerSource(`import 'node:net'\n${SYNTHETIC_RUNNER}`)), ['RUNNER_IMPORT_NOT_ALLOWED'])
  assert.deepEqual(codes(checkRunnerSource(`export * from 'node:net'\n${SYNTHETIC_RUNNER}`)), ['RUNNER_IMPORT_NOT_ALLOWED'])
})

test('any earlier STOP means the runner is never started', async () => {
  const stopsWithoutRun = async (mutate, code, { after: afterFn } = {}) => {
    const env = syntheticEnv()
    afterFn?.(env)
    const spawn = countingSpawn()
    const found = await rebuildPayload(rpcStep(env, mutate), { ...trust(env), spawn })
    assert.ok(codes(found).includes(code), `${code}: ${JSON.stringify(found)}`)
    assert.equal(spawn.calls, 0, `${code}: the runner was started`)
  }
  await stopsWithoutRun(step => { step.payload_inputs.pop() }, 'PAYLOAD_INPUTS_MISMATCH')
  await stopsWithoutRun(step => { step.payload_inputs.find(x => x.path === RUNNER_PATH).sha256 = sha('9') }, 'INPUT_BLOB_MISMATCH')
  await stopsWithoutRun(step => { step.runner_file_sha256 = sha('9') }, 'RUNNER_INPUT_MISMATCH')
  await stopsWithoutRun(step => { step.runner_file_path = 'scripts/other-runner.mjs' }, 'RUNNER_PATH_NOT_TRUSTED')
  await stopsWithoutRun(step => { step.raw_files.pop() }, 'RAW_FILES_MISMATCH')
  await stopsWithoutRun(step => { step.raw_files[0].sha256 = sha('9') }, 'RAW_FILES_MISMATCH')
  await stopsWithoutRun(() => {}, 'REF_STALE', { after: env => { env.git('update-ref', 'refs/remotes/origin/develop', env.git('rev-parse', 'HEAD~1')) } })
  await stopsWithoutRun(step => { step.mirror_manifest_path = 'data/other/latest.json' }, 'PAYLOAD_INPUTS_UNKNOWN')
  // The runner commit exists only on a side branch: not on the trusted line.
  const env = syntheticEnv()
  env.git('checkout', '-q', '-b', 'side')
  const side = env.commit(RUNNER_PATH, `${SYNTHETIC_RUNNER}// side\n`, 'side runner')
  env.git('checkout', '-q', 'develop')
  const spawn = countingSpawn()
  assert.ok(codes(await rebuildPayload(rpcStep({ ...env, reader: gitReader(env.dir), dev: side }), { ...trust(env), spawn })).includes('RUNNER_COMMIT_NOT_TRUSTED'))
  assert.equal(spawn.calls, 0)
  // The migration must define the approved RPC with its exact signature.
  const env2 = syntheticEnv()
  env2.commit(MIGRATION_PATH, 'create function public.other_function(text);\n', 'other migration')
  env2.git('push', '-q', 'origin', 'develop'); env2.git('fetch', '-q', 'origin')
  const e2 = { ...env2, reader: gitReader(env2.dir), dev: env2.git('rev-parse', 'HEAD') }
  const s2 = countingSpawn()
  assert.ok(codes(await rebuildPayload(rpcStep(e2), { ...trust(e2), spawn: s2 })).includes('RPC_NOT_IN_MIGRATION'))
  assert.equal(s2.calls, 0)
})

test('rebuild result: payload, version, channel, counts and source files must match the bound values', async () => {
  const stop = async (mutate, code) => {
    const env = syntheticEnv()
    assert.ok(codes(await rebuildPayload(rpcStep(env, mutate), trust(env))).includes(code), code)
  }
  await stop(s => { s.payload_sha256 = sha('9'); s.develop_evidence.sha256 = sha('9') }, 'PAYLOAD_MISMATCH')
  await stop(s => { s.expect_version = 'v2'; s.build = 'v2' }, 'VERSION_MISMATCH')
  await stop(s => { s.expected_counts.reward_total = 5 }, 'COUNT_MISMATCH')
  await stop(s => { s.expected_counts.blueprint_total = 99 }, 'COUNT_MISMATCH')
})

test('R127-06: every GITOID must use the repository object format before it reaches Git', async () => {
  for (const mutate of [
    m => { m.steps[3].runner_commit_gitoid = { type: 'GITOID', algorithm: 'sha256', value: 'a'.repeat(64) } },
    m => { m.steps[3].runner_file_gitoid = { type: 'GITOID', algorithm: 'sha256', value: 'a'.repeat(64) } },
    m => { m.steps[3].upstream_sha_gitoid = { type: 'GITOID', algorithm: 'sha256', value: 'a'.repeat(64) } },
  ]) {
    const s = await bindScenario({ mutate })
    const r = await cli(s.argv)
    assert.equal(r.code, 2)
    assert.match(r.text, /GITOID_ALGORITHM/)
    assert.doesNotMatch(r.text, /PASS/)
  }
  // An abbreviated value never reaches Git (hash statement check), also for the runner commit.
  const s = await bindScenario({ mutate: m => { m.steps[3].runner_commit_gitoid = GITOID('abc1234') } })
  assert.match((await cli(s.argv)).text, /HASH_INVALID/)
  // merge steps: the format check covers their GITOIDs as well
  const git = gitReader(REAL_ROOT)
  const m = baseManifest(); m.steps.push({ ...mergeStep(), order: 4, id: 'M', expected_deploy_trigger: 'x', expected_merge_tree_gitoid: { type: 'GITOID', algorithm: 'sha256', value: 'd'.repeat(64) } })
  assert.deepEqual(codes(checkGitoidFormats(m, git)), ['GITOID_ALGORITHM'])
  assert.deepEqual(checkGitoidFormats(baseManifest(), git), [])
})

/** Complete bind scenario for a synthetic (default) or the real runner env, with an OWNER_RPC step bound to it. */
async function bindScenario({ kind = 'synthetic', sql = {}, mutate = () => {}, go: goFn = x => x } = {}) {
  const env = kind === 'real' ? await realEnv() : syntheticEnv()
  const m = baseManifest()
  m.develop_head_gitoid = GITOID(env.dev); m.develop_tree_gitoid = GITOID(env.reader.treeOf(env.dev)); m.base_main_gitoid = GITOID(env.dev)
  m.steps.push(rpcStep(env))
  mutate(m, env)
  const out = mkdtempSync(join(tmpdir(), 'k1-wpd-bind-'))
  const sqlArgs = bindSql(out, m, sql)
  const file = writeManifest(out, m)
  const go = goFn(`GO package=${m.package_id} workpackage=${m.workpackage_id} target="${m.target_display_name}" manifest-sha256=${sha256Hex(readFileSync(file))}`)
  const argv = ['--mode', 'bind', '--manifest', file, '--go-line', go, '--repo', env.dir, '--develop-ref', 'origin/develop', ...sqlArgs]
  return { ...env, m, file, argv, sqlArgs, go, out }
}

test('CLI bind: a complete, matching package passes, scoped to the checks that ran (real runner and mirror)', async () => {
  const s = await bindScenario({ kind: 'real' })
  const run = await cli(s.argv)
  assert.equal(run.code, 0, run.text)
  assert.match(run.text, /PASS \(mode bind\)/)
  for (const part of ['GO line binding', 'develop head/tree', 'SQL bytes', 'runner trust', 'approved RPC', 'import allow list', 'payload rebuilt from a verified byte snapshot']) assert.match(run.text, new RegExp(part))
  assert.match(run.text, /no other claim, no GO/)
})

test('CLI bind: missing mandatory evidence is STOP or usage error, never a smaller PASS', async () => {
  const s = await bindScenario()
  const without = names => {
    const a = [...s.argv]
    for (const n of names) { const i = a.indexOf(n); a.splice(i, 2) }
    return a
  }
  assert.equal((await cli(without(['--go-line']))).code, 1)
  assert.equal((await cli(without(['--develop-ref']))).code, 1)
  assert.equal((await cli(without(['--repo']))).code, 1)
  const noSql = await cli(['--mode', 'bind', '--manifest', s.file, '--go-line', s.go, '--repo', s.dir, '--develop-ref', 'origin/develop'])
  assert.equal(noSql.code, 2); assert.match(noSql.text, /SQL_BYTES_MISSING/)
  assert.equal((await cli(['--manifest', s.file])).code, 1) // no mode
  assert.equal((await cli(['--mode', 'check', '--manifest', s.file])).code, 1)
  // the former --package-kind and --main-tree arguments do not exist
  assert.equal((await cli([...s.argv, '--package-kind', 'later'])).code, 1)
  assert.equal((await cli([...s.argv, '--runner-root', s.dir])).code, 1) // the runner root cannot be chosen
  assert.equal((await cli([...s.argv, '--main-tree', 'a'.repeat(40)])).code, 1)
})

test('CLI bind: runner blob, migration, payload, develop head and GO line deviations are STOP (T-05, T-06, T-07, T-34, T-37)', async () => {
  const stopWith = async (opts, code) => { const r = await cli((await bindScenario(opts)).argv); assert.equal(r.code, 2, code); assert.match(r.text, new RegExp(code), r.text) }
  await stopWith({ mutate: m => { m.steps[3].runner_file_sha256 = sha('9') } }, 'ARTIFACT_SHA256_MISMATCH')
  await stopWith({ mutate: m => { m.steps[3].migration_sha256 = sha('9') } }, 'ARTIFACT_SHA256_MISMATCH')
  await stopWith({ mutate: m => { m.steps[3].runner_file_gitoid = oid('9') } }, 'ARTIFACT_GITOID_MISMATCH')
  await stopWith({ mutate: m => { m.steps[3].payload_sha256 = sha('9'); m.steps[3].develop_evidence.sha256 = sha('9') } }, 'PAYLOAD_MISMATCH')
  await stopWith({ mutate: m => { m.develop_head_gitoid = oid('9') } }, 'DEVELOP_HEAD_CHANGED')
  const s = await bindScenario()
  const bad = [...s.argv]; bad[bad.indexOf('--go-line') + 1] = s.go.replace(/manifest-sha256=(.{8}).*/, 'manifest-sha256=$1')
  const r = await cli(bad); assert.equal(r.code, 2); assert.match(r.text, /GO_HASH_NOT_FULL/)
})

test('T-33 via CLI: dynamic or unanalysable SQL is STOP even with a correct hash and a misleading object list', async () => {
  const reviewerExample = "DO $$ BEGIN EXECUTE 'SELECT public.promote_active_scmdb_' || 'lo' || 'cation' || 's()'; END $$;\n"
  const cases = {
    'dynamic DO block (reviewer example)': reviewerExample,
    'adjacent literals': "select 'lo'\n'cation' from public.synthetic_table;\n",
    'concatenation': "select 'lo' || 'cation' from public.synthetic_table;\n",
    'chr()': 'select chr(108) from public.synthetic_table;\n',
    'format()': "select format('%s', 1) from public.synthetic_table;\n",
    'escaped literal': "select E'\\x6c' from public.synthetic_table;\n",
    'unicode escape': "select U&'\\006c' from public.synthetic_table;\n",
    'quoted identifier': 'select 1 from public."synthetic_table";\n',
    'dollar quote': 'select $a$x$a$ from public.synthetic_table;\n',
    'unqualified object': 'select 1 from synthetic_table;\n',
    'plain location': 'select 1 from public.location_names;\n',
    'location in comment': '-- location\nselect 1 from public.synthetic_table;\n',
    'unknown statement': 'vacuum public.synthetic_table;\n',
  }
  for (const [name, sql] of Object.entries(cases)) {
    // The manifest lists only harmless objects, as in a misleading object list.
    const s = await bindScenario({ sql: { A: sql }, mutate: m => { m.steps[0].objects = ['public.synthetic_table'] } })
    const r = await cli(s.argv)
    assert.equal(r.code, 2, name)
    assert.match(r.text, /STOP (SQL_NOT_ANALYZABLE|LOCATION_IN_PACKAGE|SQL_OBJECTS_MISMATCH): step A/, `${name}: ${r.text}`)
  }
  // Analysable SQL whose real objects differ from the manifest's object list.
  const s = await bindScenario({ sql: { A: 'select 1 from public.other_table;\n' } })
  assert.match((await cli(s.argv)).text, /SQL_OBJECTS_MISMATCH/)
  // Analysable subset passes.
  assert.equal((await cli((await bindScenario({ sql: { A: 'insert into public.synthetic_table (id) values (1);\n' } })).argv)).code, 0)
})

test('T-33: neutral-named functions and indirect effects need an attested dependency review, and the PASS states its limit', async () => {
  const sql = { A: 'select public.harmless();\n' }
  const noReview = await bindScenario({ sql, mutate: m => { m.steps[0].objects = ['public.harmless']; delete m.steps[0].dependency_review } })
  const stopped = await cli(noReview.argv)
  assert.equal(stopped.code, 2)
  assert.match(stopped.text, /SQL_EFFECTS_UNVERIFIED/)
  // A review that covers other objects than the step's is no review.
  const wrong = await bindScenario({ sql, mutate: m => { m.steps[0].objects = ['public.harmless'] } })
  assert.match((await cli(wrong.argv)).text, /SQL_EFFECTS_UNVERIFIED/)
  const ok = await bindScenario({ sql, mutate: m => { m.steps[0].objects = ['public.harmless']; m.steps[0].dependency_review.objects = ['public.harmless'] } })
  const pass = await cli(ok.argv)
  assert.equal(pass.code, 0, pass.text)
  assert.match(pass.text, /ATTESTED dependency review/)
  assert.match(pass.text, /effects of referenced database objects.*not verified by this script/)
  for (const bad of [{ result: 'FAIL' }, { date: 'yesterday' }, { scope: '' }]) {
    const b = await bindScenario({ mutate: m => { Object.assign(m.steps[0].dependency_review, bad) } })
    assert.match((await cli(b.argv)).text, /SQL_EFFECTS_UNVERIFIED/)
  }
})

test('T-33: the payload key names (not values) are scanned for location fields', async () => {
  const { payloadKeyNames } = await import('../scripts/k1-manifest-check.mjs')
  assert.ok([...payloadKeyNames({ p_rows: [{ a: 1, location_id: 2 }] })].some(k => /locat/i.test(k)))
  assert.ok(![...payloadKeyNames({ p_rows: [{ pool_name: 'Location Pool' }] })].some(k => /locat/i.test(k)))
  const runner = await import('../scripts/sync-scmdb-blueprint-catalog.mjs')
  const built = await runner.buildPinnedLivePayload()
  assert.ok(![...payloadKeyNames(built.payload)].some(k => /locat/i.test(k)))
})

test('package type: there is no declared kind to forge; OWNER_MERGE is STOP without an explicit rehearsal, whatever the manifest says', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'k1-wpd-kind-'))
  for (const claim of ['later', 'first', undefined]) {
    const m = baseManifest()
    if (claim) m.package_kind = claim // ignored field; a forged "later" opens nothing
    m.steps.push({ ...mergeStep(), order: 4, id: 'M', expected_deploy_trigger: 'deploy from main' })
    const args = bindSql(dir, m)
    const r = await cli(['--mode', 'bind', '--manifest', writeManifest(dir, m), '--go-line', 'x', '--repo', dir, '--develop-ref', 'origin/develop', ...args])
    assert.equal(r.code, 2)
    assert.match(r.text, /OWNER_MERGE_NOT_EXECUTABLE/)
  }
  // Location is excluded for every package as well.
  const m = baseManifest(); m.steps[1].target = 'DEVELOP - locations'
  assert.match((await cli(['--mode', 'bind', '--manifest', writeManifest(dir, m), '--go-line', 'x', '--repo', dir, '--develop-ref', 'origin/develop'])).text, /LOCATION_IN_PACKAGE/)
  // Merge modes need the explicit rehearsal flag.
  assert.equal((await cli(['--mode', 'pre-merge', '--manifest', 'x', '--step', 'M', '--repo', dir, '--develop-ref', 'a/b', '--main-ref', 'a/c', '--merge-method', 'merge'])).code, 1)
})

test('CLI continue (T-36): reachable, hash computed from the manifest bytes, missing identities refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'k1-wpd-cont-'))
  const m = baseManifest()
  const args = bindSql(dir, m); void args
  const file = writeManifest(dir, m)
  const bound = sha256Hex(readFileSync(file))
  const state = over => {
    const f = join(dir, 'state.json')
    writeFileSync(f, JSON.stringify({ ...stopState({ boundManifestSha256: bound }), manifestSha256: undefined, ...over }))
    return ['--mode', 'continue', '--manifest', file, '--step', 'C', '--state', f]
  }
  const ok = await cli(state({}))
  assert.equal(ok.code, 0, ok.text)
  assert.match(ok.text, /continuation of step C/)
  assert.match(ok.text, /consistency of the supplied state file only.*NOT verified/)
  // a state claiming a different bound hash than the real manifest: STOP
  assert.match((await cli(state({ boundManifestSha256: hex('c') }))).text, /MANIFEST_CHANGED/)
  // missing session identities and hash: STOP
  const noIds = await cli(state({ sessionId: undefined, goSessionId: undefined }))
  assert.equal(noIds.code, 2); assert.match(noIds.text, /SESSION_MISSING/)
  const noHash = await cli(state({ boundManifestSha256: undefined }))
  assert.equal(noHash.code, 2); assert.match(noHash.text, /MANIFEST_HASH_MISSING/)
  // a state file cannot supply the manifest hash itself
  assert.match((await cli(state({ manifestSha256: bound, boundManifestSha256: hex('c') }))).text, /MANIFEST_CHANGED/)
  assert.equal((await cli(['--mode', 'continue', '--manifest', file, '--step', 'C'])).code, 1)
})

// --- End-to-end CLI: T-35 pre-merge and T-08 post-merge from a real repository (rehearsal) ----------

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
  const run = await cli(['--mode', 'pre-merge', '--rehearsal', '--manifest', s.file, '--repo', s.dir, '--step', 'M', '--develop-ref', 'origin/develop', '--main-ref', 'origin/main', '--merge-method', 'merge'])
  assert.equal(run.code, 2)
  assert.deepEqual(run.text.match(/STOP \w+/g), ['STOP MERGE_SAFEGUARD_UNPROVEN'], run.text)
})

test('T-35 via CLI: every deviation is STOP', async () => {
  const s = mergeScenario()
  const common = ['--mode', 'pre-merge', '--rehearsal', '--manifest', s.file, '--repo', s.dir, '--step', 'M']
  const refs = ['--develop-ref', 'origin/develop', '--main-ref', 'origin/main']
  assert.match((await cli([...common, ...refs, '--merge-method', 'squash'])).text, /MERGE_METHOD/)
  assert.equal((await cli([...common, '--develop-ref', 'origin/develop', '--merge-method', 'merge'])).code, 1)
  assert.equal((await cli([...common, ...refs])).code, 1)
  assert.match((await cli([...common, '--develop-ref', 'develop', '--main-ref', 'main', '--merge-method', 'merge'])).text, /REF_NOT_REMOTE_TRACKING/)
  const git = gitReader(s.dir)
  const noTrigger = { ...s.step, expected_deploy_trigger: '' }
  assert.ok(codes(runPreMerge(noTrigger, git, { developRef: 'origin/develop', mainRef: 'origin/main', mergeMethod: 'merge' })).includes('MERGE_DEPLOY_TRIGGER_UNKNOWN'))
  s.git('checkout', '-q', 'develop'); s.commit('extra.txt', 'x\n', 'extra'); s.push('develop'); s.git('fetch', '-q', 'origin'); s.git('checkout', '-q', 'main')
  const moved = await cli([...common, ...refs, '--merge-method', 'merge'])
  for (const c of ['MERGE_DEVELOP_HEAD', 'MERGE_DEVELOP_TREE', 'MERGE_TREE', 'MERGE_EXTRA_COMMITS', 'MERGE_SAFEGUARD_UNPROVEN']) assert.match(moved.text, new RegExp(c), c)
  s.commit('main2.txt', 'm\n', 'main moved'); s.push('main')
  s.git('update-ref', 'refs/remotes/origin/main', s.mainHead)
  assert.match((await cli([...common, ...refs, '--merge-method', 'merge'])).text, /REF_STALE/)
})

test('T-08 via CLI: the tree is read from the repository; a real deviating tree is STOP', async () => {
  const s = mergeScenario()
  const args = ['--mode', 'post-merge', '--rehearsal', '--manifest', s.file, '--repo', s.dir, '--step', 'M', '--main-ref', 'origin/main']
  const before = await cli(args)
  assert.equal(before.code, 2)
  assert.match(before.text, /POST_MERGE_TREE_MISMATCH/)
  assert.match(before.text, /did not prevent anything/)
  assert.match(before.text, new RegExp(`main ${s.mainHead} tree ${s.reader.treeOf(s.mainHead)} \\(read from the repository\\)`))
  s.git('merge', '-q', '--no-ff', '-m', 'merge develop', 'origin/develop'); s.push('main'); s.git('fetch', '-q', 'origin')
  const after = await cli(args)
  assert.equal(after.code, 0, after.text)
  assert.match(after.text, /not a preventive safeguard/)
  assert.match(after.text, /rehearsal only, nothing is executable/)
  assert.match(after.text, new RegExp(s.mergeTree))
  assert.equal((await cli([...args, '--main-tree', s.mergeTree])).code, 1)
  assert.equal(runPostMerge(s.step, s.reader, { mainRef: 'main' }).ok, false)
})

// --- PR #127 review round (R127-01 .. R127-13) ------------------------------------------------------------------
const withRpc = (env, mutateManifest = () => {}, mutateStep = () => {}) => {
  const m = baseManifest()
  m.steps.push(rpcStep(env, mutateStep))
  mutateManifest(m)
  return m
}
const structural = (m, o = {}) => codes(checkManifestStructure(m, o))

test('R127-01: the sequence label must match the real step order (valid and invalid examples)', () => {
  assert.deepEqual(structural(baseManifest()), [])
  assert.deepEqual(structural(mergeFirstManifest(), { successorInForce: true, rehearsal: true }), [])
  // DB_FIRST with a merge before the database steps
  const dbFirstWrong = baseManifest()
  dbFirstWrong.steps = [{ ...mergeStep(), order: 1 }, ...dbFirstWrong.steps.map(s => ({ ...s, order: s.order + 1 }))]
  assert.ok(structural(dbFirstWrong, { rehearsal: true }).includes('SEQUENCE_ORDER'))
  // MERGE_FIRST that runs a database step first
  const mergeFirstWrong = mergeFirstManifest()
  mergeFirstWrong.steps.reverse().forEach((s, i) => { s.order = i + 1; s.depends_on = [] })
  assert.ok(structural(mergeFirstWrong, { successorInForce: true, rehearsal: true }).includes('SEQUENCE_ORDER'))
})

test('R127-02: AUTO_DEPLOY is validated structurally, bound to a merge, and never executable outside a rehearsal', () => {
  const ok = mergeFirstManifest()
  assert.deepEqual(structural(ok, { successorInForce: true, rehearsal: true }), [])
  assert.ok(structural(ok, { successorInForce: true }).includes('AUTO_DEPLOY_NOT_EXECUTABLE'))
  const noEvent = mergeFirstManifest(); delete noEvent.steps[1].expected_deploy_event
  assert.ok(structural(noEvent, { successorInForce: true, rehearsal: true }).length > 0)
  const wrongTree = mergeFirstManifest(); wrongTree.steps[1].observed_commit_tree_gitoid = oid('e')
  assert.ok(structural(wrongTree, { successorInForce: true, rehearsal: true }).includes('AUTO_DEPLOY_BINDING'))
  const noMergeDep = mergeFirstManifest(); noMergeDep.steps[1].depends_on = []
  assert.ok(structural(noMergeDep, { successorInForce: true, rehearsal: true }).length > 0)
})

test('R127-03 and R127-11: target and actor are bound to the package target and the step type', () => {
  const env = syntheticEnv()
  assert.deepEqual(structural(withRpc(env)), [])
  const badTarget = baseManifest(); badTarget.steps[0].target = 'DEVELOP - Synthetic Target'
  assert.ok(structural(badTarget).includes('STEP_TARGET'))
  const badName = baseManifest(); badName.target_display_name = 'Synthetic Target'
  assert.ok(structural(badName).includes('TARGET_INVALID'))
  const mergeOffMain = mergeFirstManifest(); mergeOffMain.steps[0].target = 'PRODUCTION - Synthetic Target'
  assert.ok(structural(mergeOffMain, { successorInForce: true, rehearsal: true }).includes('STEP_TARGET'))
  for (const [idx, actor] of [[0, 'owner'], [0, 'automation']]) {
    const m = baseManifest(); m.steps[idx].actor = actor
    assert.ok(structural(m).includes('STEP_ACTOR'), `SQL by ${actor}`)
  }
  assert.ok(structural(withRpc(env, () => {}, s => { s.actor = 'engineer' })).includes('STEP_ACTOR'))
  const mergeAsEngineer = mergeFirstManifest(); mergeAsEngineer.steps[0].actor = 'engineer'
  assert.ok(structural(mergeAsEngineer, { successorInForce: true, rehearsal: true }).includes('STEP_ACTOR'))
  const forward = baseManifest(); forward.steps[0].depends_on = ['B']
  assert.ok(structural(forward).includes('STEP_ORDER'))
})

test('R127-04 and R127-05: only the approved RPC passes and the OWNER_RPC provenance fields are complete and consistent', async () => {
  const env = syntheticEnv()
  assert.deepEqual(structural(withRpc(env)), [])
  assert.ok(structural(withRpc(env, () => {}, s => { s.rpc = 'public.other_function' })).includes('RPC_NOT_APPROVED'))
  assert.ok(structural(withRpc(env, () => {}, s => { s.rpc_signature = 'text' })).includes('RPC_NOT_APPROVED'))
  for (const field of ['channel', 'build', 'upstream_sha_gitoid', 'typescript_package_sha256', 'expected_counts', 'raw_files', 'production_precheck']) {
    assert.ok(structural(withRpc(env, () => {}, s => { delete s[field] })).length > 0, `missing ${field}`)
  }
  assert.ok(structural(withRpc(env, () => {}, s => { s.channel = 'PTU' })).includes('OWNER_RPC_BINDING'))
  assert.ok(structural(withRpc(env, () => {}, s => { s.build = '999' })).includes('OWNER_RPC_BINDING'))
  // a bound count that differs from the rebuilt payload is STOP after the rebuild
  const wrong = rpcStep(env, s => { s.expected_counts.blueprint_total = 99 })
  const found = await rebuildPayload(wrong, { ...trust(env), spawn: spawnSync })
  assert.ok(codes(found).includes('COUNT_MISMATCH'))
  const wrongChannel = rpcStep(env, s => { s.channel = 'PTU' })
  assert.ok(codes(await rebuildPayload(wrongChannel, { ...trust(env), spawn: spawnSync })).includes('CHANNEL_MISMATCH'))
})

test('R127-12: an unreachable remote is STOP (freshness unknown) and the script no longer claims to be offline', () => {
  const real = syntheticEnv().reader // own repository with an origin/develop ref, independent of how CI checked out the real one
  const unreachable = { ...real, lsRemote: () => { throw new Error('network unreachable') } }
  assert.deepEqual(codes(resolveFreshRef(unreachable, 'origin/develop').findings), ['REF_FRESHNESS_UNKNOWN'])
  const text = readFileSync(new URL('../scripts/k1-manifest-check.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(text, /never talks to the network|no network access at all|offline/i)
  assert.match(text, /ONLY network access is `git ls-remote`/)
})

test('R127-13: a missing or unreadable manifest ends with a clear message and a non-zero exit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'k1-wpd-nomanifest-'))
  cleanup.push(dir)
  const missing = await cli(['--mode', 'bind', '--manifest', join(dir, 'nope.json'), '--go-line', 'x', '--repo', dir, '--develop-ref', 'origin/develop'])
  assert.equal(missing.code, 2)
  assert.match(missing.text, /STOP MANIFEST_UNREADABLE/)
  assert.match(missing.text, /nothing was checked/)
  assert.doesNotMatch(missing.text, /PASS/)
  const asDir = await cli(['--mode', 'bind', '--manifest', dir, '--go-line', 'x', '--repo', dir, '--develop-ref', 'origin/develop'])
  assert.equal(asDir.code, 2)
  assert.match(asDir.text, /MANIFEST_UNREADABLE/)
})

// --- PR #127 continuation: isolation, file boundaries, integrity, migration (13 open threads) --------------------
const runnerWith = (from, to) => { const r = syntheticRunner(); assert.ok(r.includes(from)); return r.replace(from, to) }
const synthetic = async (runner, mutateStep = () => {}) => {
  const env = syntheticEnv({ runner })
  return { env, found: await rebuildPayload(rpcStep(env, mutateStep), { ...trust(env), spawn: spawnSync }) }
}

test('R127 isolation: multiline imports, getBuiltinModule and risky APIs are found in the runner and the TypeScript closure', () => {
  const base = syntheticRunner()
  for (const bad of ["import {\n  connect\n} from 'node:net'", "import\n  net\nfrom\n  'node:net'", "export {\n x\n} from 'node:dns'", "import 'node:https'"]) {
    assert.ok(codes(checkRunnerSource(`${bad}\n${base}`)).includes('RUNNER_IMPORT_NOT_ALLOWED'), bad)
    assert.ok(codes(checkRunnerSource(base, { 'lib/x.ts': bad })).includes('RUNNER_IMPORT_NOT_ALLOWED'), `ts ${bad}`)
  }
  assert.ok(codes(checkRunnerSource(`const n = process.getBuiltinModule('node:net')\n${base}`)).length > 0)
  assert.ok(codes(checkRunnerSource(base, { 'lib/x.ts': "const n = process.getBuiltinModule('node:net')" })).length > 0)
  assert.deepEqual(checkRunnerSource(base, { 'lib/x.ts': "import { y } from './y'\nexport const x = y" }), [])
})

test('R127 file boundaries: a link as package root, escaping TypeScript imports and escaping mirror paths are refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'k1-wpd-root-'))
  cleanup.push(dir)
  mkdirSync(join(dir, 'real/lib'), { recursive: true })
  writeFileSync(join(dir, 'real/package.json'), '{}')
  symlinkSync(join(dir, 'real'), join(dir, 'linked'), 'junction')
  assert.match(packageTreeDigest(join(dir, 'real')), /^[0-9a-f]{64}$/)
  assert.throws(() => packageTreeDigest(join(dir, 'linked')), /link or not a directory/)
  for (const ok of ['data/scmdb/latest.json', 'lib/a.ts']) assert.equal(isConfinedPath(ok), true, ok)
  for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'C:/x', 'a\\b', 'a//b', '']) assert.equal(isConfinedPath(bad), false, bad)
  const escaping = syntheticEnv({ tsFile: "import { s } from '../../../secret'\nexport const x = s\n" })
  assert.throws(() => payloadInputPaths(escaping.reader, escaping.dev, RUNNER_PATH, MIRROR_MANIFEST), /leaves the repository root/)
  const mirror = syntheticEnv({ latest: { channels: { live: { files: { crafting_blueprints: '../../.env.local', merged: 'mg.json' } } } } })
  assert.throws(() => payloadInputPaths(mirror.reader, mirror.dev, RUNNER_PATH, MIRROR_MANIFEST), /leaves the repository root/)
})

test('R127 integrity: the driver is embedded (no working-copy file), the payload hash is the checker\'s, the version is compared twice', async () => {
  assert.equal(existsSync(new URL('../scripts/k1-payload-driver.mjs', import.meta.url)), false)
  // Positive: the unmodified synthetic runner passes.
  assert.deepEqual((await synthetic(syntheticRunner())).found, [])
  // A runner that lies about its hash cannot pass a different payload: the checker hashes the returned payload itself.
  const lying = runnerWith('p_reward_total: 4', 'p_reward_total: 5').replace("return { sha256: createHash('sha256').update(JSON.stringify(p)).digest('hex') }", `return { sha256: '${synPayloadSha()}' }`)
  const lied = await synthetic(lying)
  assert.ok(codes(lied.found).includes('PAYLOAD_MISMATCH'))
  // payload.p_version differing from the runner's pinned version is STOP even when everything else matches
  const versionSplit = await synthetic(runnerWith("p_version: 'v1'", "p_version: 'v2'"), s => { s.expect_version = 'v2' })
  assert.ok(codes(versionSplit.found).includes('VERSION_MISMATCH'))
})

test('R127 migration: the definition is read at the bound develop commit and must be a real CREATE FUNCTION', () => {
  const real = readFileSync(new URL('../database/migrations/blueprints/001_blueprint_ownership_foundation.sql', import.meta.url), 'utf8')
  assert.equal(definesApprovedRpc(real), true)
  assert.equal(definesApprovedRpc(MIGRATION_BYTES), true)
  const only = (sql) => definesApprovedRpc(sql)
  assert.equal(only('-- CREATE FUNCTION public.sync_scmdb_blueprint_catalog(text, text, text, text, text, integer, integer, integer, integer, integer, jsonb, jsonb) RETURNS uuid'), false)
  assert.equal(only(MIGRATION_BYTES.slice(MIGRATION_BYTES.indexOf('REVOKE'))), false)
  assert.equal(only(MIGRATION_BYTES.replace('p_source text', 'p_source integer')), false)
  assert.equal(only(MIGRATION_BYTES.replace('CREATE FUNCTION', 'CREATE FUNCTION public.other(); /*').replace('RETURNS uuid', '*/ RETURNS uuid')), false)
})

test('R127 migration: a migration added after the runner commit passes; one that does not define the RPC at develop is STOP', async () => {
  const env = syntheticEnv()
  const parent = execFileSync('git', ['-C', env.dir, 'rev-parse', `${env.dev}~1`], { encoding: 'utf8' }).trim()
  assert.ok(!(() => { try { env.reader.blobOid(parent, MIGRATION_PATH); return true } catch { return false } })(), 'migration does not exist at the runner commit')
  const later = rpcStep(env, s => { s.runner_commit_gitoid = GITOID(parent) })
  assert.deepEqual(prepareRunner(later, trust(env)), [])
  const none = syntheticEnv()
  const missing = rpcStep(none, s => { s.migration_file_path = 'database/migrations/none.sql' })
  assert.ok(codes(prepareRunner(missing, trust(none))).includes('RPC_NOT_IN_MIGRATION'))
})
