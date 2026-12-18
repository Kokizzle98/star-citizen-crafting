import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test, { after } from 'node:test'
import {
  checkBoundBytes, checkDevelopBinding, checkGitArtifact, checkGoLine, checkHashStatement, checkManifest,
  checkPostMergeTree, checkPreMerge, checkRunnerSource, checkSqlArtifacts, checkTypescriptPin, classifySqlBytes, gitReader, main, mayStart, observeForMerge, payloadInputPaths, prepareRunner, rebuildPayload, resolveFreshRef, runPostMerge, runPreMerge, sha256Hex,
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
    id, order, type: 'SQL', actor: 'engineer', target: 'DEVELOP - Synthetic Target',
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
  assert.deepEqual(checkManifest(bytesOf(withChange(m => { m.sequence = 'MERGE_FIRST' })), { successorInForce: true }).findings, [])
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

const cli = async argv => { let text = ''; const code = await main(argv, { out: s => { text += s }, err: s => { text += s } }); return { code, text } }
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
const MIGRATION_BYTES = 'create table public.synthetic_table (id int);\n'
const GITOID = v => ({ type: 'GITOID', algorithm: 'sha1', value: v })
const SHA = bytes => ({ type: 'SHA256', value: sha256Hex(Buffer.from(bytes)) })

/** Synthetic runner: sets a global marker when imported, so tests can prove that nothing was executed. */
const SYNTHETIC_RUNNER = [
  "import { createHash } from 'node:crypto'",
  'globalThis.__k1Imported = (globalThis.__k1Imported ?? 0) + 1',
  "// reads data/scmdb/${file}",
  'const loadTsModule = async () => "data:text/javascript,export default 1"',
  'export const load = async (root, file, cache) => import(await loadTsModule(root, file, cache))',
  "export async function buildPinnedLivePayload() { return { payload: { p: 1 }, pin: { version: 'v1' } } }",
  "export function serializeSyncPayload(payload) { return { sha256: createHash('sha256').update(JSON.stringify(payload)).digest('hex') } }",
  '',
].join('\n')
const SYNTHETIC_PAYLOAD_SHA = sha256Hex(Buffer.from(JSON.stringify({ p: 1 })))

/** Synthetic repository with a bare remote: runner, minimal TypeScript closure, mirror files, lock file, pinned typescript on disk. */
function syntheticEnv({ runner = SYNTHETIC_RUNNER } = {}) {
  const f = remoteFixture()
  const { git: g, commit, dir, push } = f
  commit('base.txt', 'base\n', 'base'); push('main')
  g('checkout', '-q', '-b', 'develop')
  commit(RUNNER_PATH, runner, 'runner')
  for (const m of ['blueprint-dataset', 'blueprint-reward-extractor', 'blueprint-sync-payload']) commit(`lib/blueprints/${m}.ts`, 'export const x = 1\n', m)
  commit('data/scmdb/latest.json', JSON.stringify({ channels: { live: { files: { crafting_blueprints: 'cb.json', merged: 'mg.json' } } } }), 'mirror manifest')
  commit('data/scmdb/cb.json', '{}', 'cb'); commit('data/scmdb/mg.json', '{}', 'mg')
  commit('package-lock.json', JSON.stringify({ packages: { 'node_modules/typescript': { version: '5.0.0' } } }), 'lock')
  commit(MIGRATION_PATH, MIGRATION_BYTES, 'migration')
  mkdirSync(join(dir, 'node_modules/typescript'), { recursive: true })
  writeFileSync(join(dir, 'node_modules/typescript/package.json'), JSON.stringify({ version: '5.0.0' }))
  push('develop'); g('fetch', '-q', 'origin')
  const reader = gitReader(dir)
  return { ...f, reader, dev: g('rev-parse', 'HEAD'), runnerPath: RUNNER_PATH, migrationPath: MIGRATION_PATH, payloadSha: SYNTHETIC_PAYLOAD_SHA, version: 'v1' }
}

const cleanup = []
after(() => cleanup.forEach(dir => rmSync(dir, { recursive: true, force: true })))
let realEnvCache
/** The real repository at its HEAD, cloned locally (bare "origin" with a develop branch), node_modules shared. */
async function realEnv() {
  if (realEnvCache) return realEnvCache
  const real = gitReader(REAL_ROOT)
  const head = real.revParse('HEAD')
  const root = mkdtempSync(join(tmpdir(), 'k1-wpd-real-'))
  const bare = join(root, 'bare.git'); const dir = join(root, 'work')
  execFileSync('git', ['clone', '-q', '--bare', '--local', REAL_ROOT, bare])
  execFileSync('git', ['-C', bare, 'update-ref', 'refs/heads/develop', head])
  execFileSync('git', ['clone', '-q', '-b', 'develop', bare, dir])
  symlinkSync(join(REAL_ROOT, 'node_modules'), join(dir, 'node_modules'))
  cleanup.push(root) // the clone holds a full checkout of the mirror
  const reader = gitReader(dir)
  const runner = await import('../scripts/sync-scmdb-blueprint-catalog.mjs')
  const built = await runner.buildPinnedLivePayload()
  const migrationPath = execFileSync('git', ['-C', dir, 'ls-tree', '-r', '--name-only', head, 'database/migrations'], { encoding: 'utf8' }).split('\n').filter(Boolean)[0]
  realEnvCache = { dir, reader, dev: head, runnerPath: RUNNER_PATH, migrationPath, migrationBytes: reader.blobBytes(reader.blobOid(head, migrationPath)), payloadSha: runner.serializeSyncPayload(built.payload).sha256, version: built.pin.version, g: (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).trim() }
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
    rpc: 'public.sync_scmdb_blueprint_catalog', expect_version: env.version,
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
const markerCount = () => globalThis.__k1Imported ?? 0

test('payload rebuild with the real runner: all inputs bound, byte-identical, trusted ancestry, rebuilt with exactly that runner', async () => {
  const env = await realEnv()
  const step = rpcStep(env)
  const paths = step.payload_inputs.map(x => x.path)
  for (const needed of [RUNNER_PATH, 'lib/blueprints/blueprint-sync-payload.ts', MIRROR_MANIFEST, 'package-lock.json']) assert.ok(paths.includes(needed), needed)
  assert.deepEqual(prepareRunner(step, trust(env)), [])
  assert.deepEqual(await rebuildPayload(step, trust(env)), [])
})

test('payload rebuild (synthetic runner): positive case executes the verified runner exactly once', async () => {
  const env = syntheticEnv()
  globalThis.__k1Imported = 0
  assert.deepEqual(prepareRunner(rpcStep(env), trust(env)), [])
  assert.equal(markerCount(), 0, 'preparation never imports')
  assert.deepEqual(await rebuildPayload(rpcStep(env), trust(env)), [])
  assert.equal(markerCount(), 1)
})

test('BLOCKER 1: any earlier STOP means the runner is never imported (marker stays unset)', async () => {
  const stopsWithoutImport = async (mutate, code, { envOpts, trustOpts, after } = {}) => {
    const env = syntheticEnv(envOpts)
    after?.(env)
    globalThis.__k1Imported = 0
    const step = rpcStep(env, mutate)
    const found = await rebuildPayload(step, { ...trust(env), ...trustOpts })
    assert.ok(codes(found).includes(code), `${code}: ${JSON.stringify(found)}`)
    assert.equal(markerCount(), 0, `${code}: the runner was imported`)
  }
  await stopsWithoutImport(step => { step.payload_inputs.pop() }, 'PAYLOAD_INPUTS_MISMATCH')
  await stopsWithoutImport(step => { step.payload_inputs.find(x => x.path === RUNNER_PATH).sha256 = sha('9') }, 'INPUT_BLOB_MISMATCH')
  await stopsWithoutImport(step => { step.runner_file_sha256 = sha('9') }, 'RUNNER_INPUT_MISMATCH')
  await stopsWithoutImport(step => { step.runner_file_path = 'scripts/other-runner.mjs' }, 'RUNNER_PATH_NOT_TRUSTED')
  await stopsWithoutImport(() => {}, 'REF_STALE', { after: env => { env.git('update-ref', 'refs/remotes/origin/develop', env.git('rev-parse', 'HEAD~1')) } })
  // The runner commit is not on the trusted line (a commit that only exists on a side branch).
  {
    const env = syntheticEnv()
    env.git('checkout', '-q', '-b', 'side')
    const side = env.commit(RUNNER_PATH, `${SYNTHETIC_RUNNER}// side\n`, 'side runner')
    env.git('checkout', '-q', 'develop')
    env.reader = gitReader(env.dir)
    const step = rpcStep({ ...env, dev: side })
    globalThis.__k1Imported = 0
    assert.ok(codes(await rebuildPayload(step, trust(env))).includes('RUNNER_COMMIT_NOT_TRUSTED'))
    assert.equal(markerCount(), 0)
  }
})

test('BLOCKER 1 via CLI: wrong runner GITOID, wrong GO line or a stale develop head never import the runner', async () => {
  for (const [name, opts] of [
    ['wrong runner GITOID', { mutate: m => { m.steps[3].runner_file_gitoid = oid('9') } }],
    ['wrong GO line', { go: s => s.replace(/manifest-sha256=.*/, `manifest-sha256=${hex('0')}`) }],
    ['stale develop head', { mutate: m => { m.develop_head_gitoid = oid('9') } }],
    ['wrong SQL bytes', { sql: { A: 'select 1 from public.other_table;\n' } }],
  ]) {
    globalThis.__k1Imported = 0
    const s = await bindScenario({ kind: 'synthetic', ...opts })
    const r = await cli(s.argv)
    assert.equal(r.code, 2, name)
    assert.equal(markerCount(), 0, `${name}: runner imported`)
  }
  globalThis.__k1Imported = 0
  const ok = await bindScenario({ kind: 'synthetic' })
  const pass = await cli(ok.argv)
  assert.equal(pass.code, 0, pass.text)
  assert.equal(markerCount(), 1, 'the verified runner is imported once when everything passed')
})

test('BLOCKER 2: an additional runner import or dynamic loading is STOP before any import', async () => {
  const variants = {
    'extra static import': `import x from './extra.mjs'\n${SYNTHETIC_RUNNER}`,
    'extra node module': `import fs from 'node:child_process'\n${SYNTHETIC_RUNNER}`,
    'extra dynamic import': `${SYNTHETIC_RUNNER}export const y = () => import('./other.mjs')\n`,
    'require': `${SYNTHETIC_RUNNER}const z = require('x')\n`,
    'eval': `${SYNTHETIC_RUNNER}eval('1')\n`,
  }
  for (const [name, runner] of Object.entries(variants)) {
    const env = syntheticEnv({ runner })
    globalThis.__k1Imported = 0
    const found = await rebuildPayload(rpcStep(env), trust(env))
    assert.ok(codes(found).includes('RUNNER_IMPORT_NOT_ALLOWED'), `${name}: ${JSON.stringify(found)}`)
    assert.equal(markerCount(), 0, name)
  }
  // A non-relative import inside the bound TypeScript closure is STOP as well.
  assert.deepEqual(codes(checkRunnerSource(SYNTHETIC_RUNNER, { 'lib/x.ts': "import { a } from 'left-pad'\n" })), ['RUNNER_IMPORT_NOT_ALLOWED'])
  assert.deepEqual(checkRunnerSource(SYNTHETIC_RUNNER, { 'lib/x.ts': "import type { A } from 'next'\nimport { b } from './b'\n" }), [])
  assert.deepEqual(codes(checkRunnerSource(SYNTHETIC_RUNNER, { 'lib/x.ts': 'const m = await import("x")\n' })), ['RUNNER_IMPORT_NOT_ALLOWED'])
  // The real runner stays inside the allow list.
  const real = await realEnv()
  assert.deepEqual(checkRunnerSource(real.reader.blobBytes(real.reader.blobOid(real.dev, RUNNER_PATH)).toString('utf8')), [])
})

test('BLOCKER 2: the typescript that Node would resolve is the one checked (nearer installation = STOP)', async () => {
  const env = syntheticEnv()
  assert.deepEqual(checkTypescriptPin(env.reader, env.dir, env.dev, RUNNER_PATH), [])
  // Nearer installation next to the runner, as Node would resolve it first.
  mkdirSync(join(env.dir, 'scripts/node_modules/typescript'), { recursive: true })
  writeFileSync(join(env.dir, 'scripts/node_modules/typescript/package.json'), JSON.stringify({ version: '5.0.0' }))
  assert.deepEqual(codes(checkTypescriptPin(env.reader, env.dir, env.dev, RUNNER_PATH)), ['TYPESCRIPT_SHADOWED'])
  globalThis.__k1Imported = 0
  assert.ok(codes(await rebuildPayload(rpcStep(env), trust(env))).includes('TYPESCRIPT_SHADOWED'))
  assert.equal(markerCount(), 0)
  // Wrong version at the root, and no installation at all.
  const env2 = syntheticEnv()
  writeFileSync(join(env2.dir, 'node_modules/typescript/package.json'), JSON.stringify({ version: '4.0.0' }))
  assert.deepEqual(codes(checkTypescriptPin(env2.reader, env2.dir, env2.dev, RUNNER_PATH)), ['TYPESCRIPT_MISMATCH'])
  const env3 = syntheticEnv()
  rmSync(join(env3.dir, 'node_modules'), { recursive: true })
  assert.deepEqual(codes(checkTypescriptPin(env3.reader, env3.dir, env3.dev, RUNNER_PATH)), ['TYPESCRIPT_SHADOWED'])
})

test('payload rebuild: file and blob divergence on disk is STOP', async () => {
  const env = syntheticEnv()
  const step = rpcStep(env)
  assert.deepEqual(prepareRunner(step, trust(env)), [])
  writeFileSync(join(env.dir, RUNNER_PATH), `${SYNTHETIC_RUNNER}// modified on disk\n`)
  globalThis.__k1Imported = 0
  assert.ok(codes(await rebuildPayload(step, trust(env))).includes('INPUT_DISK_MISMATCH'))
  assert.equal(markerCount(), 0)
  writeFileSync(join(env.dir, RUNNER_PATH), SYNTHETIC_RUNNER)
  rmSync(join(env.dir, 'data/scmdb/cb.json'))
  assert.ok(codes(prepareRunner(step, trust(env))).includes('INPUT_DISK_MISSING'))
  assert.ok(codes(prepareRunner(rpcStep(env, x => { x.mirror_manifest_path = 'data/other/latest.json' }), trust(env))).includes('PAYLOAD_INPUTS_UNKNOWN'))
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
  for (const part of ['GO line binding', 'develop head/tree', 'SQL bytes', 'runner trust', 'import allow list', 'payload rebuilt with exactly the verified runner']) assert.match(run.text, new RegExp(part))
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
