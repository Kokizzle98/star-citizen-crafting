import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { retainPtu } from '../scripts/scmdb-sync/retain-ptu.mjs'

// Static guard for .github/workflows/scmdb-live-publish.yml and the PTU rule of
// the mirror run. Plain text checks: the repository has no YAML dependency.

const text = file => readFile(new URL(`../${file}`, import.meta.url), 'utf8')
const raw = (await text('.github/workflows/scmdb-live-publish.yml')).replaceAll('\r\n', '\n')
const code = raw.split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n')
const jobs = Object.fromEntries(code.slice(code.indexOf('\njobs:\n') + 7).split(/^ {2}(?=[a-z]+:$)/m).filter(b => b.trim())
  .map(block => [block.slice(0, block.indexOf(':')), block]))

test('the run can change data only: read permission, no push, no pull request, no migration, no deployment', () => {
  assert.match(code, /^permissions:\n {2}contents: read\n\n/m)
  assert.equal([...code.matchAll(/permissions:/g)].length, 1)
  assert.doesNotMatch(code, /git push|\bgh |github\.token|GITHUB_TOKEN|psql|supabase db|migrations|vercel|service_role|SECRET_KEY/i)
  assert.equal([...code.matchAll(/persist-credentials: false/g)].length, 3)
})

test('daily and by hand, one run at a time, only the code of develop', () => {
  assert.match(code, /schedule:\n\s+- cron: "\d+ \d+ \* \* \*"/)
  assert.match(code, /workflow_dispatch:/)
  assert.doesNotMatch(code, /pull_request|^ {2}push:/m)
  assert.match(code, /concurrency:\n {2}group: scmdb-live-publish\n {2}cancel-in-progress: false/)
  assert.match(jobs.prepare, /if: github\.ref == 'refs\/heads\/develop'/)
})

test('PRODUCTION follows only a successful DEVELOP and gets the same content', () => {
  assert.deepEqual(Object.keys(jobs), ['prepare', 'develop', 'production'])
  assert.match(jobs.develop, /needs: prepare\n/)
  assert.match(jobs.production, /needs: \[prepare, develop\]\n/)
  assert.match(jobs.production, /if: vars\.SCMDB_LIVE_PUBLISH_TARGETS == 'develop,production'\n/)
  assert.doesNotMatch(code, /always\(\)|failure\(\)|cancelled\(\)|continue-on-error/)
  assert.equal([...code.matchAll(/git clone/g)].length, 2, 'one revision of each source per run')
  const second = code.split(/^ {6}- /m).filter(step => step.includes('scunpacked-data'))
  assert.equal(second.length, 1)
  assert.match(second[0], /^ {8}if: vars\.SCMDB_CATALOG_REFERENCES == 'on'$/m, 'the second source is read only with the switch')
  assert.doesNotMatch(code, /--depth|--shallow/, 'the ancestry of the source revision is complete')
  const same = block => block.slice(block.indexOf('    runs-on')).replaceAll('PRODUCTION', 'DEVELOP').replaceAll('production', 'develop').trim()
  assert.equal(same(jobs.production), same(jobs.develop), 'both targets run the same steps')
})

test('the job that reads foreign data has no secret; a job with a token installs nothing', async () => {
  assert.doesNotMatch(jobs.prepare, /secrets\./)
  for (const [name, target] of [['develop', 'DEVELOP'], ['production', 'PRODUCTION']]) {
    assert.deepEqual([...jobs[name].matchAll(/secrets\.(\w+)/g)].map(m => m[1]),
      [`SCMDB_PACKAGE_KEY_${target}`, `SUPABASE_${target}_URL`, `SCMDB_TARGET_ORIGIN_${target}`, `SUPABASE_${target}_ANON_KEY`, `SCMDB_PUBLISH_TOKEN_${target}`])
    assert.doesNotMatch(jobs[name], /npm |npx |git clone/)
    assert.match(jobs[name], new RegExp(`--target ${target} `))
  }
  const imports = source => [...source.matchAll(/^import .* from '([^']+)'/gm)].map(m => m[1])
  for (const file of ['publish', 'package', 'payload-hash', 'public-message', 'catalog-reference']) {
    assert.ok(imports(await text(`scripts/scmdb-publish/${file}.mjs`)).every(i => /^node:|^\.\/(payload-hash|public-message|catalog-reference)\.mjs$/.test(i)), file)
  }
  // Everything else that leaves a job is readable for everybody.
  assert.equal([...code.matchAll(/upload-artifact/g)].length, 1)
  assert.match(jobs.prepare, /name: scmdb-live-encrypted\n\s+path: \$\{\{ runner\.temp \}\}\/scmdb-live\.cms\n/)
  assert.doesNotMatch(code, /actions\/cache|cache:|always\(\)|\btee\b|\bcat\b|set -x/)
  // No run block contains an expression, so no input becomes shell code.
  for (const block of code.split(/run: \|\n/).slice(1)) assert.doesNotMatch(block.split(/\n {6}- |\n {2}\w+:\n/)[0], /\$\{\{/)
})

test('mirror run: PTU missing upstream stays as the last known state, LIVE is untouched', async t => {
  const mirror = new URL('../data/scmdb/', import.meta.url)
  const latest = JSON.parse(await readFile(new URL('latest.json', mirror), 'utf8'))
  const readBaseline = name => readFile(new URL(name, mirror)).catch(() => null)
  const folder = async manifest => {
    const dir = await mkdtemp(path.join(tmpdir(), 'scmdb-ptu-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    await writeFile(path.join(dir, 'latest.json'), JSON.stringify(manifest))
    return dir
  }
  const read = async (dir, name) => JSON.parse(await readFile(path.join(dir, name), 'utf8'))

  const upstream = structuredClone(latest)
  delete upstream.channels.ptu
  upstream.channels.live.version = '5.0.0-live.13468618'
  const dir = await folder(upstream)
  assert.deepEqual(await retainPtu({ candidateDir: dir, readBaseline }),
    { state: 'STALE', version: latest.channels.ptu.version, reason: 'MISSING_UPSTREAM' })
  const result = await read(dir, 'latest.json')
  assert.deepEqual(result.channels.ptu, latest.channels.ptu)
  assert.deepEqual(result.channels.live, upstream.channels.live)
  for (const name of Object.values(latest.channels.ptu.files)) {
    assert.deepEqual(await readFile(path.join(dir, name)), await readBaseline(name), name)
  }

  const current = await folder(latest)
  assert.equal((await retainPtu({ candidateDir: current, readBaseline: () => assert.fail('not needed') })).state, 'CURRENT')
  // A missing LIVE is not repaired, so the precheck still holds it.
  const withoutLive = structuredClone(upstream)
  delete withoutLive.channels.live
  const broken = await folder(withoutLive)
  await retainPtu({ candidateDir: broken, readBaseline })
  assert.equal((await read(broken, 'latest.json')).channels.live, undefined)
  assert.equal((await retainPtu({ candidateDir: await folder(upstream), readBaseline: () => null })).state, 'MISSING')

  const workflow = await text('.github/workflows/sync-scmdb-data.yml')
  assert.ok(workflow.indexOf('rsync \\') < workflow.indexOf('retain-ptu.mjs') && workflow.indexOf('retain-ptu.mjs') < workflow.indexOf('local-mirror-manifest.json'))
})
