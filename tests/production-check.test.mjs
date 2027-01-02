// The Production check of the release pull request and the private catalog
// comparison: one good candidate and everything that has to stop it.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkCatalog } from '../scripts/release/catalog-check.mjs'
import { AFTER_MERGE, JOBS, canMatch, check, gitIn, readTriggers } from '../scripts/release/production-check.mjs'
import { serializeSyncPayload } from '../scripts/scmdb-publish/payload-hash.mjs'
import { prepareContent } from '../scripts/scmdb-publish/prepare.mjs'

const file = name => fileURLToPath(new URL(`../${name}`, import.meta.url))
const text = async name => (await readFile(file(name), 'utf8')).replaceAll('\r\n', '\n')
const workflowNames = ['scmdb-live-publish', 'sync-scmdb-data', 'vector-calculation-tests', 'vector-item-data-audit', 'vector-pages-redirect',
  'vector-production-check', 'vector-rc-smoke', 'vector-release-preflight', 'vector-scaffold-check', 'vector-scmdb-preflight', 'vector-supabase-keepalive']
const workflows = Object.fromEntries(await Promise.all(workflowNames.map(async n => [`.github/workflows/${n}.yml`, await text(`.github/workflows/${n}.yml`)])))

const root = await mkdtemp(path.join(tmpdir(), 'production-check-'))
after(() => rm(root, { recursive: true, force: true }))

/** A small repository with its remote: main, develop on top of it, and the merge commit as GitHub makes it. */
const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, 'none'), GIT_CONFIG_NOSYSTEM: '1' }
for (const who of ['AUTHOR', 'COMMITTER']) Object.assign(env, { [`GIT_${who}_NAME`]: 'Test', [`GIT_${who}_EMAIL`]: 'test@example.invalid' })
const release = (change = {}) => JSON.stringify({ version: '1.2.0', releasePhase: 'RC', scmdb: { version: '4.10.3-live.1' }, promotion: { productionAllowed: false }, ...change })
const SCRIPTS = { 'scripts/check-pages-redirect.mjs': await text('scripts/check-pages-redirect.mjs') }
const BASE = { ...workflows, ...SCRIPTS, VERSION: '1.2.0\n', 'package.json': '{"version":"1.2.0"}', 'build/release/RELEASE.json': release(), 'database/migrations/a/001_a.sql': '-- a' }
const NEW = { 'app/page.tsx': 'new', 'tests/a.test.mjs': 'new', 'database/migrations/a/002_b.sql': '-- b', 'database/migrations/a/002_b.rollback.sql': '-- b', 'database/migrations/a/002_b.check.sql': '-- b' }

let count = 0
async function repository({ develop = NEW, onMain } = {}) {
  const dir = path.join(root, String(++count))
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const commit = async files => {
    for (const [name, body] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(dir, name)), { recursive: true })
      await writeFile(path.join(dir, name), body)
    }
    git('add', '-A')
    git('commit', '-q', '-m', 'state')
    return git('rev-parse', 'HEAD')
  }
  await mkdir(dir, { recursive: true })
  git('init', '-q', '-b', 'main')
  git('config', 'core.autocrlf', 'false')
  await commit(BASE)
  git('checkout', '-q', '-b', 'develop')
  const head = await commit(develop)
  git('checkout', '-q', 'main')
  const base = onMain ? await commit(onMain) : git('rev-parse', 'HEAD')
  git('clone', '-q', '--bare', '.', `${dir}.git`)
  git('remote', 'add', 'origin', `${dir}.git`)
  git('checkout', '-q', '--detach', 'main')
  git('merge', '-q', '--no-ff', '-m', 'merge', 'develop')
  return { dir, git, commit, base, head, merge: git('rev-parse', 'HEAD') }
}
/** Every answer but that of the remote is fixed by the commit, so Git is asked once per repository. */
const reader = r => {
  const read = gitIn(r.dir)
  r.known ??= new Map()
  return (...args) => {
    const key = args.join('\0')
    if (args[0] === 'ls-remote') return read(...args)
    if (!r.known.has(key)) r.known.set(key, read(...args))
    return r.known.get(key)
  }
}
const event = (change = {}) => ({ name: 'pull_request', repository: 'o/r', headRepository: 'o/r', baseRef: 'main', headRef: 'develop', ...change })
const green = Object.fromEntries(JOBS.map(job => [job, { result: 'success' }]))
/** The review names the good state from outside; a manipulated candidate has another one. */
const reviewedOf = r => r.git('rev-parse', `${r.head}^{tree}`)
const run = { repository: 'o/r', pull: 7, id: '4711', attempt: '2' }
const onGitHub = (r, change = {}) => check({ git: reader(r), head: r.head, merge: r.merge, event: event(), jobs: green, reviewed: reviewedOf(r), run, ...change })
/** The comparison by hand, with everything given by the person. */
const byHand = (r, evidence, change = {}) => check({ git: reader(r), base: r.base, head: r.head, reviewed: reviewedOf(r), run, evidence, ...change })
const stops = (report, reason) => {
  assert.equal(report.result, 'STOPPED')
  assert.match(report.problems.join('\n'), reason)
}

test('a good candidate is checked, named exactly and still not approved', async () => {
  const r = await repository()
  const report = onGitHub(r)
  assert.deepEqual(report.problems, [])
  assert.deepEqual([report.result, report.approval, report.base, report.head, report.version], ['PRECHECKED', false, r.base, r.head, '1.2.0'])
  assert.deepEqual([report.mergeTree, report.databaseTree], [r.git('rev-parse', `${r.merge}^{tree}`), r.git('rev-parse', `${r.merge}:database`)])
  assert.deepEqual(report.startsAfterMerge, AFTER_MERGE)
  assert.deepEqual([report.reviewedTree, report.workflowsTree], [report.mergeTree, r.git('rev-parse', `${r.merge}:.github/workflows`)])
  assert.deepEqual(report.run, { repository: 'o/r', pull: '7', id: '4711', attempt: '2' })
  assert.ok(report.open.some(entry => /tag that their owners can move: .*actions\/deploy-pages@v4/.test(entry)))
  const final = byHand(r, report)
  assert.deepEqual([final.result, final.stage, final.approval, final.problems], ['CHECKED', 'FINAL', false, []])
  for (const open of [/^Approval/, /^LIVE catalog/, /^Database: 1 migration/, /^Hosting/, /^GitHub/]) assert.ok(report.open.some(entry => open.test(entry)), String(open))
})

test('wrong base, wrong source branch, a fork and another event stop', async () => {
  const r = await repository()
  stops(onGitHub(r, { event: event({ baseRef: 'develop' }) }), /base branch is develop/)
  stops(onGitHub(r, { event: event({ headRef: 'feature/x' }) }), /source branch is feature\/x/)
  stops(onGitHub(r, { event: event({ headRepository: 'x/r' }) }), /another repository/)
  stops(onGitHub(r, { event: event({ headRepository: undefined }) }), /another repository/)
  stops(onGitHub(r, { event: event({ name: 'push' }) }), /event is push/)
})

test('another merge tree, another head, a plain commit and a change only on main stop', async () => {
  const r = await repository()
  stops(onGitHub(r, { merge: r.head }), /two parents/)
  stops(onGitHub(r, { head: r.base }), /does not contain the head/)
  await writeFile(path.join(r.dir, 'app/page.tsx'), 'changed while merging')
  r.git('commit', '-qa', '--amend', '--no-edit')
  stops(onGitHub(r, { merge: r.git('rev-parse', 'HEAD') }), /differs from the computed merge/)
  stops(onGitHub(await repository({ onMain: { 'hotfix.txt': 'only here' } })), /main has changes that develop does not have/)
  stops(check({ git: reader(r), base: 'main', head: r.head }), /full commit SHA/)
})

test('a candidate is outdated as soon as main or develop has moved', async () => {
  const r = await repository()
  r.git('push', '-q', 'origin', `${r.merge}:refs/heads/main`)
  stops(onGitHub(r), /main is at [0-9a-f]{40}.*outdated/)
  const second = await repository()
  second.git('push', '-q', 'origin', `${second.merge}:refs/heads/develop`)
  stops(onGitHub(second), /develop is at [0-9a-f]{40}.*outdated/)
  stops(onGitHub(second, { remote: 'missing' }), /unknown commit/)
})

test('only jobs of this run count, and evidence only for exactly this candidate', async () => {
  const r = await repository()
  for (const result of ['failure', 'cancelled', 'skipped']) stops(onGitHub(r, { jobs: { ...green, code: { result } } }), new RegExp(`job code: ${result}`))
  stops(onGitHub(r, { jobs: {} }), /job code: missing/)
  const report = onGitHub(r)
  const other = { ...report.run, id: '4712' }
  for (const wrong of [undefined, null, {}, byHand(r, report), { ...report, head: r.base }, { ...report, base: r.head }, { ...report, mergeTree: r.head }, { ...report, reviewedTree: null },
    { ...report, workflowsTree: r.head }, { ...report, databaseTree: r.head }, { ...report, version: '1.3.0' }, { ...report, result: 'STOPPED' }, { ...report, result: 'CHECKED' }, { ...report, problems: ['x'] },
    { ...report, jobs: { ...report.jobs, code: 'failure' } }, { ...report, jobs: {} }, { ...report, run: other }, { ...report, run: undefined }]) {
    stops(byHand(r, wrong), /evidence does not belong/)
  }
  // The person names the run; the file cannot choose it.
  for (const change of [{ id: '4712' }, { attempt: '1' }, { pull: 8 }, { repository: 'x/r' }]) stops(byHand(r, report, { run: { ...run, ...change } }), /evidence does not belong/)
  for (const key of Object.keys(run)) {
    stops(byHand(r, report, { run: { ...run, [key]: undefined } }), /not all named/)
    stops(onGitHub(r, { run: { ...run, [key]: '' } }), /not all named/)
  }
})

test('only the content that was reviewed passes; the candidate cannot name it itself', async () => {
  const good = await repository()
  const reviewed = reviewedOf(good)
  const report = onGitHub(good)
  for (const missing of [undefined, '', 'main', reviewed.slice(0, 12)]) {
    stops(onGitHub(good, { reviewed: missing }), /no reviewed tree was given/)
    stops(byHand(good, report, { reviewed: missing }), /no reviewed tree was given/)
  }
  const pages = '.github/workflows/vector-pages-redirect.yml'
  for (const [name, body] of Object.entries({
    [pages]: workflows[pages].replace('contents: read', 'contents: write'),
    '.github/workflows/vector-calculation-tests.yml': `${workflows['.github/workflows/vector-calculation-tests.yml']}      - run: echo more\n`,
    'scripts/check-pages-redirect.mjs': `${SCRIPTS['scripts/check-pages-redirect.mjs']}\nconsole.log('more')\n`,
    'package.json': '{"version":"1.2.0","scripts":{"test:calculation":"node other.mjs","preinstall":"node other.mjs"}}',
    'package-lock.json': '{}',
    'tests/b.test.mjs': 'another test is run as well',
  })) {
    const r = await repository({ develop: { ...NEW, [name]: body } })
    stops(onGitHub(r, { reviewed }), /reviewed was [0-9a-f]{40}: this content needs a new review/)
    assert.equal(onGitHub(r).result, 'PRECHECKED', `${name}: fine again once exactly this content was reviewed`)
  }
})

test('a branch that moves while the check runs stops it, and so does half an answer', async () => {
  const r = await repository()
  const report = onGitHub(r)
  const final = git => byHand(r, report, { git })
  for (const branch of ['main', 'develop']) {
    for (const go of [git => final(git), git => onGitHub(r, { git })]) {
      const read = reader(r)
      const was = branch === 'main' ? r.base : r.head
      const result = go((...args) => {
        const answer = read(...args)
        if (args[0] === 'ls-remote') r.git('push', '-q', '-f', 'origin', `${r.merge}:refs/heads/${branch}`)
        return answer
      })
      r.git('push', '-q', '-f', 'origin', `${was}:refs/heads/${branch}`)
      stops(result, new RegExp(`^end: ${branch} is at [0-9a-f]{40}`))
    }
    stops(final((...args) => args[0] === 'ls-remote' ? reader(r)(...args).split('\n').filter(line => !line.endsWith(`/${branch}`)).join('\n') : reader(r)(...args)), new RegExp(`start: ${branch} is at an unknown commit`))
  }
  let asked = 0
  stops(final((...args) => args[0] === 'merge-tree' && asked++ ? r.head : reader(r)(...args)), /end: the merge tree is another one/)
  stops(final((...args) => args.includes('--is-shallow-repository') ? 'true' : reader(r)(...args)), /clone is not complete/)
  // A branch whose name only ends like main does not stand in for it.
  r.git('push', '-q', 'origin', `${r.base}:refs/heads/x/refs/heads/main`)
  r.git(`--git-dir=${r.dir}.git`, 'update-ref', '-d', 'refs/heads/main')
  stops(final(reader(r)), /main is at an unknown commit/)
  r.git('push', '-q', 'origin', `${r.base}:refs/heads/main`)
  assert.equal(final(reader(r)).result, 'CHECKED')
})

test('a switched flag, another phase and mixed versions stop', async () => {
  const withRelease = async change => onGitHub(await repository({ develop: { ...NEW, 'build/release/RELEASE.json': release(change) } }))
  stops(await withRelease({ promotion: { productionAllowed: true } }), /productionAllowed must stay false/)
  stops(await withRelease({ promotion: undefined }), /productionAllowed must stay false/)
  stops(await withRelease({ releasePhase: 'PRODUCTION' }), /phase RC/)
  stops(await withRelease({ version: '1.3.0' }), /different versions/)
})

test('a merge that would start more than the two known workflows stops', async () => {
  const mirror = await repository({ develop: { ...NEW, 'data/scmdb/latest.json': '{}' } })
  stops(onGitHub(mirror), /would start vector-item-data-audit\.yml/)
  const extra = async source => onGitHub(await repository({ develop: { ...NEW, '.github/workflows/new.yml': source } }))
  for (const branch of ['main', "'mai+n'", "'ma[i]n'"]) stops(await extra(`on:\n  push:\n    branches: [${branch}]\njobs:\n`), /would start new\.yml/)
  assert.equal((await extra('on:\n  push:\n    branches: [develop, "release/**"]\njobs:\n')).result, 'PRECHECKED')
  const named = await repository({ develop: { ...NEW, '.github/workflows/übung.yml': 'on:\n  push:\njobs:\n' } })
  stops(onGitHub(named), /would start übung\.yml/)
  const many = await repository({ develop: { ...NEW, 'data/other.txt': 'x' } })
  stops(onGitHub(many, { git: (...args) => args[0] === 'rev-list' && args[1] === '--count' ? '1001' : reader(many)(...args) }), /would start vector-item-data-audit\.yml/)
  for (const trigger of ['pull_request_target', 'workflow_run', 'deployment_status']) stops(await extra(`on:\n  ${trigger}:\njobs:\n`), new RegExp(`not allowed: ${trigger}`))
  stops(await extra('on:\n  pull_request:\n    types: [closed]\njobs:\n'), /pull_request closed/)
  stops(await extra('on: [push]\njobs:\n'), /unreadable/)
})

test('triggers: what cannot be read for sure counts as started', () => {
  const starts = (push, changed = ['a/b.txt']) => readTriggers(`on:\n  push:\n${push}\njobs:\n`, changed).starts
  for (const push of ['', '    branches: ["ma*"]', '    branches:\n      - \'main\'', '    branches-ignore: [develop]', '    branches: [main]\n    paths: ["a/**"]', '    branches: main', '    branches: [main]\n    paths:\n      - "a/*.md"', '    paths: ["**", "!a/**"]']) {
    assert.equal(starts(push), true, push)
  }
  for (const push of ['    branches: [develop]', '    branches: [main]\n    paths:\n      - "c/*.md"', '    branches: [main]\n    paths: ["b/**"]']) assert.equal(starts(push), false, push)
  assert.equal(starts('    branches: [main]\r\n    paths:\r\n      - "a/**"\r'), true)
})

test('a filter rules a name out only when that is certain', () => {
  for (const pattern of ['main', 'mai+n', 'ma[i]n', 'mai?n', 'main?', 'mainx?', 'm**', '*', '!main', '{main}', 'main # comment', '\\x6dain', '&a main', 'main+']) assert.equal(canMatch(pattern, 'main'), true, pattern)
  for (const pattern of ['develop', 'mai', 'main2', 'Main', 'release/**', 'dev*', 'develop # main']) assert.equal(canMatch(pattern, 'main'), false, pattern)
  const push = '  push:\n    branches: [develop]\n'
  assert.equal(readTriggers(`on:\n${push}jobs:\n`, []).starts, false)
  for (const source of [
    `"on":\n${push}jobs:\n`, `on:\n${push}on:\n  push:\njobs:\n`, `on:\n${push}"on":\n  push:\njobs:\n`, `on:\n${push}  push:\njobs:\n`, `{on: {push: {}}}`,
    `on:\n${push}    branches: [main]\njobs:\n`, 'on:\n  push:\n    branches: [develop,\n      main]\njobs:\n', 'on:\n  push:\n    branches: &a [develop]\njobs:\n',
    'on:\n  push:\n    branches: []\njobs:\n', 'on:\n  push:\n    branches:\njobs:\n', 'on:\n  push:\n    "branches": [develop]\njobs:\n', 'on:\n  push: {branches: [main]}\njobs:\n',
    `on:\n  #\u2028  push:\n  workflow_dispatch:\njobs:\n`, `on:\n  push:\n    tags: ['v*']\njobs:\n`, `on:\n  push:\n    branches:\n      - develop\n      - *a\njobs:\n`,
  ]) assert.equal(readTriggers(source, []).starts, true, source)
  for (const types of ['["clos\\x65d"]', '*a', '[opened, *a]']) assert.ok(readTriggers(`on:\n  pull_request:\n    types: ${types}\njobs:\n`, []).triggers.includes('pull_request closed'), types)
})

test('the workflow reads only, always runs and publishes nothing', () => {
  const code = workflows['.github/workflows/vector-production-check.yml'].split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n')
  const on = code.slice(code.indexOf('\non:'), code.indexOf('\npermissions:'))
  assert.match(on, /^\non:\n {2}pull_request:\n {4}branches: \[main\]\n {4}types: \[opened, synchronize, reopened, ready_for_review, edited\]\n$/)
  assert.match(code, /\npermissions:\n {2}contents: read\n\n/)
  assert.doesNotMatch(code, /secrets|: write|environment:|deploy|pull_request_target|continue-on-error|workflow_dispatch|\bgh /i)
  assert.deepEqual(code.match(/\bvars\.\w+/g), ['vars.VECTOR_REVIEWED_TREE'])
  assert.deepEqual([...code.matchAll(/^ {4}uses: \.\/(.*)$/gm)].map(m => m[1]),
    ['release-preflight', 'scmdb-preflight', 'scaffold-check'].map(n => `.github/workflows/vector-${n}.yml`))
  const gate = code.slice(code.indexOf('\n  candidate:'))
  assert.match(gate, new RegExp(`needs: \\[${JOBS.join(', ')}\\]\\n {4}if: always\\(\\)\\n`))
  assert.match(gate, /fetch-depth: 0\n {10}persist-credentials: false/)
  assert.equal([...code.slice(0, code.indexOf('\n  candidate:')).matchAll(/^ +if:/gm)].length, 0, 'a skipped job would count as passed')
  for (const name of ['release-preflight', 'scmdb-preflight', 'scaffold-check']) {
    const called = workflows[`.github/workflows/vector-${name}.yml`]
    assert.match(called, /^ {2}workflow_call:$/m)
    assert.doesNotMatch(called, /secrets\.|: write|github\.event\b|continue-on-error/)
    assert.doesNotMatch(called, /^ {4}if:/m, 'a job left out inside would not be noticed')
  }
  // The real workflows: nothing but the two known ones follows a merge that changes code, tests and migrations.
  const changed = ['app/page.tsx', 'tests/a.test.mjs', 'package.json', 'src/calculation/a.js', 'database/migrations/a.sql', '.github/workflows/scmdb-live-publish.yml']
  assert.deepEqual(Object.entries(workflows).filter(([, source]) => readTriggers(source, changed).starts).map(([name]) => path.basename(name)), AFTER_MERGE)
})

test('the command on a pull request: report, exit code, and no write to the repository', async () => {
  const r = await repository()
  const command = async (headRef, jobs = green, more = {}) => {
    const eventFile = `${r.dir}.event.json`
    await writeFile(eventFile, JSON.stringify({ pull_request: { number: 7, base: { ref: 'main' }, head: { ref: headRef, sha: r.head, repo: { full_name: 'o/r' } } } }))
    const out = `${r.dir}.report.json`
    const done = spawnSync(process.execPath, [file('scripts/release/production-check.mjs'), '--out', out], { cwd: r.dir, encoding: 'utf8', env: {
      ...env, GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: eventFile, GITHUB_REPOSITORY: 'o/r', GITHUB_STEP_SUMMARY: '', JOBS: JSON.stringify(jobs),
      GITHUB_RUN_ID: '4711', GITHUB_RUN_ATTEMPT: '2', REVIEWED_TREE: reviewedOf(r), ...more } })
    return { status: done.status, out: done.stdout, report: JSON.parse(await readFile(out, 'utf8')) }
  }
  const before = r.git('for-each-ref')
  const good = await command('develop')
  assert.deepEqual([good.status, good.report.result, good.report.approval], [0, 'PRECHECKED', false])
  assert.match(good.out, /final comparison is still missing\. It is not approved by that, and nothing was published/)
  const bad = await command('other')
  assert.deepEqual([bad.status, bad.report.result], [1, 'STOPPED'])
  assert.match(bad.out, /Do not merge this state/)
  assert.equal((await command('develop', {})).status, 1)
  const unset = await command('develop', green, { REVIEWED_TREE: '' })
  assert.deepEqual([unset.status, unset.report.result], [1, 'STOPPED'], 'without the variable the check is red')
  await writeFile(`${r.dir}.evidence.json`, JSON.stringify(good.report))
  const final = (change = {}) => spawnSync(process.execPath, [file('scripts/release/production-check.mjs'), ...Object.entries({ base: r.base, head: r.head, tree: reviewedOf(r), repository: 'o/r', pull: '7', run: '4711', attempt: '2', evidence: `${r.dir}.evidence.json`, ...change })
    .flatMap(([name, value]) => value ? [`--${name}`, value] : [])], { cwd: r.dir, encoding: 'utf8', env: { ...env, GITHUB_ACTIONS: '' } })
  const done = final()
  assert.deepEqual([done.status, /\*\*CHECKED\*\*/.test(done.stdout)], [0, true])
  for (const change of [{ run: '4712' }, { tree: '' }, { tree: r.base }, { base: '' }, { evidence: '' }]) assert.equal(final(change).status, 1, JSON.stringify(change))
  assert.deepEqual([r.git('for-each-ref'), r.git('status', '--porcelain')], [before, ''])
})

test('the release preflight still refuses an approval by flag', { skip: spawnSync('python3', ['--version']).status !== 0 && 'python3 is missing' }, async () => {
  const source = workflows['.github/workflows/vector-release-preflight.yml'].match(/python3 - <<'PY'\n([\s\S]*?)\n {10}PY\n/)[1].replace(/^ {10}/gm, '')
  const real = JSON.parse(await text('build/release/RELEASE.json'))
  const run = async flag => {
    const dir = await mkdtemp(path.join(root, 'preflight-'))
    const files = { VERSION: await text('VERSION'), 'package.json': await text('package.json'), 'build/runbooks/ROLLBACK.md': await text('build/runbooks/ROLLBACK.md'),
      'build/release/RELEASE.json': JSON.stringify({ ...real, promotion: { ...real.promotion, productionAllowed: flag } }), ...Object.fromEntries(['manifest', 'blueprints', 'items'].map(k => [real.scmdb[k], '{}'])) }
    for (const [name, body] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(dir, name)), { recursive: true })
      await writeFile(path.join(dir, name), body)
    }
    return spawnSync('python3', ['-'], { cwd: dir, input: source, encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } }).status
  }
  assert.deepEqual([await run(false), await run(true), await run('false')], [0, 1, 1])
})

// --- the private comparison, with the real mirror cut to a few contracts ---

const prepared = await prepareContent({ sourceDir: file('data/scmdb'), revision: 'a'.repeat(40), history: ['a'.repeat(40)], committedAt: '2026-01-01T00:00:00Z' })
const full = JSON.parse(prepared.content)
const small = (() => {
  const content = structuredClone({ ...full, catalog: { ...full.catalog, p_blueprints: [], p_rewards: [] }, fabricator: { ...full.fabricator, blueprints: { ...full.fabricator.blueprints, blueprints: [] } } })
  const contracts = new Set(full.catalog.p_rewards.slice(0, 20).map(r => r.source_contract_id))
  const c = content.catalog
  c.p_rewards = full.catalog.p_rewards.filter(r => contracts.has(r.source_contract_id))
  const guids = new Set(c.p_rewards.map(r => r.blueprint_source_guid))
  c.p_blueprints = full.catalog.p_blueprints.filter(b => guids.has(b.source_guid))
  c.p_blueprint_total = c.p_blueprints.length
  c.p_blueprint_valid = c.p_blueprints.filter(b => b.review_state === 'VALID').length
  c.p_blueprint_review_required = c.p_blueprint_total - c.p_blueprint_valid
  c.p_reward_total = c.p_rewards.length
  content.fabricator.blueprints.blueprints = full.fabricator.blueprints.blueprints.filter(b => guids.has(b.guid))
  return content
})()
/** A package and the DEVELOP state that fits it; `change` edits the content before both are made. */
function catalogCase(change = () => {}) {
  const content = structuredClone(small)
  change(content)
  const { bytes, sha256 } = serializeSyncPayload(content)
  const c = content.catalog
  const manifest = {
    version: c.p_version, source_revision: 'a'.repeat(40), content_sha256: sha256, content_bytes: bytes.length, files: { ...prepared.manifest.files },
    totals: { blueprints: c.p_blueprints.length, blueprints_valid: c.p_blueprint_valid, blueprints_review_required: c.p_blueprint_review_required, rewards: c.p_rewards.length, items: prepared.manifest.totals.items },
  }
  return { bytes, manifest, expectVersion: small.catalog.p_version, state: { target: 'DEVELOP', version: c.p_version, content } }
}
const refused = (input, reason) => assert.rejects(checkCatalog(input), reason)

test('catalog: the same LIVE content is equal, by state and by recorded checksum', async () => {
  const c = catalogCase()
  assert.equal((await checkCatalog(c)).compared, 'complete content of DEVELOP')
  const only = await checkCatalog({ ...c, state: undefined, expectSha256: c.manifest.content_sha256 })
  assert.equal(only.compared, 'checksum only')
  const whole = await checkCatalog({ bytes: prepared.content, manifest: prepared.manifest, expectVersion: full.catalog.p_version, expectSha256: prepared.manifest.content_sha256 })
  assert.deepEqual(whole.totals, prepared.manifest.totals)
  await refused({ ...c, state: undefined }, /nothing to compare with/)
})

test('catalog: a manipulated checksum, changed bytes and another state are refused', async () => {
  const c = catalogCase()
  await refused({ ...c, manifest: { ...c.manifest, content_sha256: '0'.repeat(64) } }, /content and checksum of the manifest differ/)
  await refused({ ...c, bytes: Buffer.concat([c.bytes, Buffer.from('\n')]) }, /content and checksum/)
  await refused({ ...c, expectSha256: '0'.repeat(64) }, /recorded checksum belongs to another content/)
  await refused({ ...c, state: catalogCase(x => { x.catalog.p_blueprints[0].product_name = 'other' }).state }, /another content is active/)
  await refused({ ...c, state: { ...c.state, target: 'PRODUCTION' } }, /not read from DEVELOP/)
  await refused({ ...c, expectVersion: '9.9.9-live.1' }, /not the intended version/)
})

test('catalog: mixed versions, a missing Fabricator document, lost rows and PTU are refused', async () => {
  const other = '9.9.9-live.1'
  await refused(catalogCase(x => { x.fabricator.items.version = other }), /document items has another version/)
  await refused(catalogCase(x => { x.catalog.p_reward_source_file = `merged-${other}.json` }), /blueprints and rewards come from different versions/)
  await refused(catalogCase(x => { delete x.fabricator.items }), /document items is missing/)
  await refused(catalogCase(x => { x.fabricator = null }), /document blueprints is missing/)
  await refused(catalogCase(x => { x.fabricator.blueprints.blueprints.pop() }), /the Fabricator has other blueprints/)
  await refused(catalogCase(x => { x.catalog.p_rewards.pop() }), /reward total/)
  await refused(catalogCase(x => { x.catalog.p_rewards[0].blueprint_source_guid = '00000000-0000-4000-8000-000000000000' }), /names a blueprint that is not/)
  await refused(catalogCase(x => { x.catalog.p_version = '5.0.0-ptu.1' }), /not a LIVE catalog/)
  await refused(catalogCase(x => { x.catalog.p_channel = 'PTU' }), /not a LIVE catalog/)
  const c = catalogCase()
  await refused({ ...c, state: { ...c.state, content: { ...c.state.content, fabricator: null } } }, /DEVELOP: Fabricator document blueprints is missing/)
})
