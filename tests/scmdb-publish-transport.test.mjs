// The way of the prepared content from the source to the targets: runs the steps
// of .github/workflows/scmdb-live-publish.yml as they stand in the file, with a
// synthetic source, two stand-ins for the databases and keys made for the test.
// A small stand-in replaces GitHub: jobs, conditions, artifacts, outputs.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { appendFile, cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { open, seal } from '../scripts/scmdb-publish/package.mjs'
import { serializeSyncPayload } from '../scripts/scmdb-publish/payload-hash.mjs'
import { DATABASE_CODES, PublicError, publicMessage, SOURCE_CODES } from '../scripts/scmdb-publish/public-message.mjs'
import { checkedOrigin, createClient, Refused } from '../scripts/scmdb-publish/publish.mjs'
import { commit, label, pin, sourceFiles } from './catalog-reference-fixture.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const works = command => spawnSync(command[0], command.slice(1), { stdio: 'ignore' }).status === 0
const openssl = works(['openssl', 'version'])
const skip = !openssl ? 'openssl is not available' : false
// The steps are written for the Linux runner.
const skipRun = skip || (process.platform === 'win32' && 'the steps need the Linux runner')

/** Every readable value of the synthetic source has one of these; none may leave a job. */
const MARK = 'SYNTHETIC-CONTENT'
const VERSION = '9.1.0-live.7'
const work = await mkdtemp(path.join(tmpdir(), 'scmdb-transport-'))
after(() => rm(work, { recursive: true, force: true }))
const keys = {}
const servers = {}

const git = (dir, ...args) => {
  const { status, stdout, stderr } = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' })
  assert.equal(status, 0, stderr)
  return stdout.trim()
}

/** A repository like SCMDB_DATA with a handful of rows, and `more` blueprints without a reward, and two commits. */
async function sourceRepository(name, edit = () => {}, more = 0) {
  const dir = path.join(work, name)
  const data = path.join(dir, 'data')
  await mkdir(data, { recursive: true })
  const mirror = path.join(root, 'data', 'scmdb')
  const read = async file => JSON.parse(await readFile(path.join(mirror, file), 'utf8'))
  const { files } = (await read('latest.json')).channels.live
  const [blueprints, items, merged] = await Promise.all([files.crafting_blueprints, files.crafting_items, files.merged].map(read))
  // Shapes of the real files, own values.
  const contract = structuredClone(merged.contracts.find(c => c.blueprintRewards?.length === 1))
  const pool = contract.blueprintRewards[0].blueprintPool
  const rows = merged.blueprintPools[pool].blueprints
  const guids = new Set(rows.map(r => r.blueprintRecord))
  for (const b of blueprints.blueprints.filter(b => !guids.has(b.guid)).slice(0, more)) guids.add(b.guid)
  contract.debugName = `${MARK} contract`
  merged.blueprintPools[pool].name = `${MARK} pool`
  rows.forEach((r, i) => { r.name = `${MARK} product ${i}` })
  const documents = {
    crafting_blueprints: { ...blueprints, version: VERSION, blueprints: blueprints.blueprints.filter(b => guids.has(b.guid))
      .map((b, i) => ({ ...b, tag: `${MARK} tag ${i}`, productName: `${MARK} product ${i}` })) },
    crafting_items: { ...items, version: VERSION, items: items.items.slice(0, 2).map((x, i) => ({ ...x, name: `${MARK} item ${i}` })) },
    merged: { version: VERSION, blueprintPools: { [pool]: merged.blueprintPools[pool] }, contracts: [contract], legacyContracts: [] },
  }
  const latest = { schema: 2, channels: { live: { version: VERSION, files: Object.fromEntries(Object.keys(documents).map(k => [k, `${k}-${VERSION}.json`])) } } }
  const texts = Object.fromEntries(Object.entries(documents).map(([k, d]) => [latest.channels.live.files[k], JSON.stringify(d)]))
  edit(texts)
  git(work, 'init', '-q', '-b', 'main', dir)
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'first')
  for (const [file, text] of Object.entries({ ...texts, 'latest.json': JSON.stringify(latest) })) await writeFile(path.join(data, file), text)
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '-m', 'second')
  return dir
}

/** Stand-in for one database behind HTTP. `refuse`: the publication is refused with this message or error. */
async function target(name) {
  const db = { requests: [], tokens: new Set(), published: null, refuse: null }
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const call = req.url.split('/').pop()
    db.requests.push(call)
    db.tokens.add(req.headers['x-vector-publish-token'])
    const args = JSON.parse(body)
    const send = (status, answer) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer))
    if (call === 'get_catalog_reference_v1') return send(200, db.published?.p_reference ? { ...db.published.p_reference, environment: name, catalog_revision: `cat1_${'1'.repeat(32)}`, activation_seq: 1 } : null)
    if (call === 'publish_scmdb_live_v1' || call === 'publish_catalog_reference_v1') {
      if (db.refuse) return send(400, typeof db.refuse === 'string' ? { code: '22023', message: db.refuse } : db.refuse)
      db.published = args
      return send(200, { result: 'PUBLISHED', publication_id: 1, version: JSON.parse(args.p_content).catalog.p_version, ...(args.p_reference && { reference_result: 'PUBLISHED', activation_seq: 1 }) })
    }
    send(200, { target: name, version: db.published && VERSION, publication_id: db.published && 1, operation_id: db.published?.p_operation_id ?? null,
      content: args.p_with_content && db.published ? JSON.parse(db.published.p_content) : null })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return Object.assign(db, { server, url: `http://127.0.0.1:${server.address().port}`, reset() {
    Object.assign(db, { requests: [], tokens: new Set(), published: null, refuse: null })
  } })
}

let source
before(async () => {
  if (skip) return
  for (const name of ['DEVELOP', 'PRODUCTION', 'OTHER']) {
    const [key, crt] = ['k', 'c'].map(x => path.join(work, `${name}-${x}`))
    const config = path.join(work, 'openssl.cnf')
    await writeFile(config, `[req]\ndistinguished_name = dn\nprompt = no\n[dn]\nCN = test-${name}\n`)
    assert.ok(works(['openssl', 'req', '-x509', '-newkey', 'rsa:3072', '-nodes', '-config', config, '-keyout', key, '-out', crt, '-days', '1']))
    keys[name] = { key: await readFile(key, 'utf8'), crt: await readFile(crt, 'utf8') }
  }
  if (skipRun) return
  servers.DEVELOP = await target('DEVELOP')
  servers.PRODUCTION = await target('PRODUCTION')
  source = await sourceRepository('source')
})
after(() => { for (const s of Object.values(servers)) { s.server.closeAllConnections(); s.server.close() } })

// ---------------------------------------------------------------------------
// The stand-in for GitHub. It knows only what this workflow uses and stops at anything else.
// ---------------------------------------------------------------------------
const lines = (await readFile(path.join(root, '.github', 'workflows', 'scmdb-live-publish.yml'), 'utf8')).replaceAll('\r\n', '\n')
  .split('\n').filter(l => !/^\s*#/.test(l)).join('\n')

/** `key: value`, one level of nested maps and `|` blocks: enough for a step. */
function map(text, indent) {
  const result = {}
  const pad = ' '.repeat(indent)
  for (const part of text.split(new RegExp(`^${pad}(?=[\\w-]+:)`, 'm')).filter(p => p.trim())) {
    const [, key, value, rest] = part.match(/^([\w-]+):[ ]?(.*)\n?([\s\S]*)$/)
    result[key] = value === '|' ? rest.replaceAll(new RegExp(`^${pad}  `, 'gm'), '')
      : value ? value.replace(/^"(.*)"$/, '$1') : map(rest, indent + 2)
  }
  return result
}
const jobs = Object.fromEntries(lines.slice(lines.indexOf('\njobs:\n') + 7).split(/^ {2}(?=[a-z]+:\n)/m).filter(b => b.trim()).map(block => {
  const name = block.slice(0, block.indexOf(':'))
  const [head, steps] = block.slice(block.indexOf('\n') + 1).split(/^ {4}steps:\n/m)
  return [name, { ...map(head, 4), steps: steps.split(/^ {6}- /m).filter(s => s.trim()).map(s => map(' '.repeat(8) + s, 8)) }]
}))

/** `checkout`: the folder that stands for the checked out repository. */
async function github({ targets, repository = source, second = repository, secrets = {}, vars = {}, between = {}, checkout = root } = {}) {
  const run = { log: '', summary: '', artifacts: {}, results: {} }
  const home = await mkdtemp(path.join(work, 'run-'))
  run.home = home
  const context = {
    github: { ref: 'refs/heads/develop', event_name: 'schedule' }, inputs: {}, needs: {},
    vars: { SCMDB_LIVE_PUBLISH_TARGETS: targets, SCMDB_PACKAGE_CERT_DEVELOP: keys.DEVELOP.crt, SCMDB_PACKAGE_CERT_PRODUCTION: keys.PRODUCTION.crt, ...vars },
    secrets: Object.assign(Object.fromEntries(['DEVELOP', 'PRODUCTION'].flatMap(t => Object.entries({
      [`SUPABASE_${t}_URL`]: servers[t].url, [`SCMDB_TARGET_ORIGIN_${t}`]: servers[t].url, [`SUPABASE_${t}_ANON_KEY`]: 'publishable',
      [`SCMDB_PUBLISH_TOKEN_${t}`]: `token-${t}`, [`SCMDB_PACKAGE_KEY_${t}`]: keys[t].key }))), secrets),
  }
  // Only the npm install is left out; it needs the network.
  const bin = path.join(home, 'bin')
  await mkdir(bin)
  await writeFile(path.join(bin, 'npm'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })

  for (const [name, job] of Object.entries(jobs)) {
    const temp = path.join(home, name, 'temp')
    const place = path.join(home, name, 'work')
    await mkdir(temp, { recursive: true })
    const steps = Object.fromEntries(job.steps.filter(s => s.id).map(s => [s.id, { outcome: '', outputs: {} }]))
    const value = expression => new Function(...Object.keys(context), 'steps', 'runner', `return ${expression.replaceAll('==', '===')}`)(
      ...Object.values(context), steps, { temp })
    const text = s => s.replaceAll(/\$\{\{(.*?)\}\}/g, (_, e) => value(e) ?? '')
    const needs = [job.needs ?? []].flat().flatMap(n => n.replaceAll(/[[\]\s]/g, '').split(',')).filter(Boolean)
    if (needs.some(n => run.results[n] !== 'success') || (job.if && !value(job.if))) { run.results[name] = 'skipped'; continue }
    await between[name]?.(run)

    run.results[name] = 'success'
    let cwd = place
    for (const step of job.steps) {
      if (step.if && !value(step.if)) { if (step.id) steps[step.id] = { outcome: 'skipped', outputs: {} }; continue }
      let failed = false
      const outputs = {}
      if (step.uses === 'actions/checkout@v4') {
        // The publishing jobs get only what they check out: no npm package is there.
        if (step.with['sparse-checkout']) await cp(path.join(checkout, step.with['sparse-checkout']), path.join(place, step.with['sparse-checkout']), { recursive: true })
        else cwd = checkout
      } else if (step.uses === 'actions/upload-artifact@v4') {
        const file = text(step.with.path)
        run.artifacts[step.with.name] = { name: path.basename(file), bytes: await readFile(file) }
      } else if (step.uses === 'actions/download-artifact@v4') {
        const artifact = run.artifacts[step.with.name]
        await writeFile(path.join(text(step.with.path), artifact.name), artifact.bytes)
      } else if (step.run) {
        const [output, summary] = ['output', 'summary'].map(f => path.join(temp, `github-${f}`))
        await Promise.all([output, summary].map(f => writeFile(f, '')))
        const env = Object.fromEntries(Object.entries(step.env ?? {}).map(([k, v]) => [k, text(v)]))
        const child = spawn('bash', ['--noprofile', '--norc', '-c', step.run], { cwd, env: {
          PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: home, RUNNER_TEMP: temp, GITHUB_WORKSPACE: cwd, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary,
          GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_1: `url.${pathToFileURL(second)}.insteadOf`,
          GIT_CONFIG_VALUE_1: 'https://github.com/StarCitizenWiki/scunpacked-data.git', GIT_CONFIG_KEY_0: `url.${pathToFileURL(repository)}.insteadOf`,
          GIT_CONFIG_VALUE_0: 'https://github.com/KrovaxCode/SCMDB_DATA.git', ...env } })
        for (const stream of [child.stdout, child.stderr]) stream.on('data', c => { run.log += c })
        failed = await new Promise(resolve => child.on('close', resolve)) !== 0
        run.summary += await readFile(summary, 'utf8')
        for (const l of (await readFile(output, 'utf8')).split('\n').filter(Boolean)) outputs[l.split('=')[0]] = l.slice(l.indexOf('=') + 1)
      } else assert.equal(step.uses, 'actions/setup-node@v4')
      if (step.id) steps[step.id] = { outcome: failed ? 'failure' : 'success', outputs }
      if (failed) { run.results[name] = 'failure'; break }
    }
    context.needs[name] = { outputs: Object.fromEntries(Object.entries(job.outputs ?? {}).map(([k, v]) => [k, text(v)])) }
    run.outputs = { ...run.outputs, ...context.needs[name].outputs }
  }
  // Whatever happened: nobody can read the data, a token, a key or an address outside the jobs.
  const seen = Buffer.concat([Buffer.from([run.log, run.summary, JSON.stringify(run.outputs ?? {})].join('\n')), ...Object.values(run.artifacts).map(a => a.bytes)]).toString('latin1')
  for (const hidden of [MARK, 'p_blueprints', 'token-', 'PRIVATE KEY', servers.DEVELOP.url, servers.PRODUCTION.url]) assert.ok(!seen.includes(hidden), `public: ${hidden}`)
  assert.ok(Object.values(run.artifacts).every(a => a.name === 'scmdb-live.cms'))
  return run
}
const results = run => [run.results.prepare, run.results.develop, run.results.production]
const reset = () => { servers.DEVELOP.reset(); servers.PRODUCTION.reset() }

test('without a target: only the check and a short report, nothing is handed on', { skip: skipRun }, async () => {
  for (const targets of [undefined, '', 'production', 'all']) {
    reset()
    const run = await github({ targets })
    assert.deepEqual(results(run), ['success', 'skipped', 'skipped'], run.log)
    assert.deepEqual([run.artifacts, servers.DEVELOP.requests, servers.PRODUCTION.requests], [{}, [], []])
    assert.match(run.summary, new RegExp(`## LIVE ${VERSION}[\\s\\S]+\`${git(source, 'rev-parse', 'HEAD')}\`[\\s\\S]+Content SHA-256: \`[0-9a-f]{64}\`[\\s\\S]+Blueprints: \\d+ .*rewards: \\d+, items: 2`))
    assert.ok(run.summary.length < 1000)
  }
})

test('only DEVELOP: it gets the content, PRODUCTION is not a recipient', { skip: skipRun }, async () => {
  reset()
  const run = await github({ targets: 'develop' })
  assert.deepEqual(results(run), ['success', 'success', 'skipped'], run.log)
  assert.match(servers.DEVELOP.published.p_content, new RegExp(MARK))
  assert.deepEqual([[...servers.DEVELOP.tokens], servers.PRODUCTION.requests], [['token-DEVELOP'], []])
  const file = path.join(work, 'develop-only.cms')
  await writeFile(file, run.artifacts['scmdb-live-encrypted'].bytes)
  await assert.rejects(open({ file, dir: path.join(work, 'x'), expected: run.outputs.package_sha256, key: keys.PRODUCTION.key }), /SCMDB_PACKAGE_OPEN_FAILED/)
})

test('both targets get the same checked content, also when the source moves on during the run', { skip: skipRun }, async () => {
  reset()
  const moving = await sourceRepository('moving')
  const revision = git(moving, 'rev-parse', 'HEAD')
  const run = await github({ targets: 'develop,production', repository: moving,
    between: { production: () => { git(moving, 'commit', '-q', '--allow-empty', '-m', 'third') } } })
  assert.deepEqual(results(run), ['success', 'success', 'success'], run.log)
  const [a, b] = [servers.DEVELOP.published, servers.PRODUCTION.published]
  assert.deepEqual([b.p_content, b.p_content_sha256, b.p_source_revision, b.p_source_history], [a.p_content, a.p_content_sha256, revision, a.p_source_history])
  assert.equal(serializeSyncPayload(JSON.parse(a.p_content)).sha256, a.p_content_sha256)
  assert.ok(run.summary.includes(a.p_content_sha256), 'the checksum of the report is the one of the targets')
  assert.deepEqual([...servers.PRODUCTION.tokens], ['token-PRODUCTION'])
})

test('after a failed DEVELOP nothing is sent to PRODUCTION', { skip: skipRun }, async () => {
  reset()
  servers.DEVELOP.refuse = 'SCMDB_PUBLISH_STALE'
  const run = await github({ targets: 'develop,production' })
  assert.deepEqual(results(run), ['success', 'failure', 'skipped'])
  assert.match(run.summary, /FAILED: publish_scmdb_live_v1: 22023 SCMDB_PUBLISH_STALE/)
  assert.deepEqual(servers.PRODUCTION.requests, [])
  // A message that quotes a value is not repeated.
  servers.DEVELOP.refuse = `invalid input syntax: "${MARK}"`
  assert.match((await github({ targets: 'develop' })).summary, /FAILED: publish_scmdb_live_v1: 22023\n/)
  // Nor is one with a known beginning; github() looks for MARK in log, summary and outputs.
  for (const [code, message, shown] of [['PGRST202', MARK, 'PGRST202'], ['22023', `SCMDB_PUBLISH_STALE ${MARK}`, '22023'], [`PGRST202 ${MARK}`, 'x', 'unknown code']]) {
    reset()
    servers.DEVELOP.refuse = { code, message, details: MARK, hint: MARK }
    const marked = await github({ targets: 'develop,production' })
    assert.deepEqual(results(marked), ['success', 'failure', 'skipped'])
    assert.ok(marked.summary.includes(`FAILED: publish_scmdb_live_v1: ${shown}\n`), marked.summary)
    assert.ok(servers.DEVELOP.requests.includes('publish_scmdb_live_v1'))
    assert.deepEqual(servers.PRODUCTION.requests, [])
  }
})

test('a wrong target address ends the job before the token is sent', { skip: skipRun }, async () => {
  const wrong = { SUPABASE_DEVELOP_URL: servers.PRODUCTION.url }
  for (const [secrets, message] of [[wrong, /WRONG_ORIGIN/], [{ SUPABASE_DEVELOP_URL: `${servers.DEVELOP.url}/x` }, /WRONG_ORIGIN/],
    [{ SCMDB_TARGET_ORIGIN_DEVELOP: '' }, /NOT_CONFIGURED/]]) {
    reset()
    const run = await github({ targets: 'develop,production', secrets })
    assert.deepEqual(results(run), ['success', 'failure', 'skipped'])
    assert.match(run.log, message)
    assert.deepEqual([servers.DEVELOP.requests, servers.PRODUCTION.requests], [[], []])
  }
})

test('a damaged or exchanged package, a wrong key or a missing certificate: nothing is sent', { skip: skipRun }, async () => {
  const other = await github({ targets: 'develop', repository: await sourceRepository('other', texts => {
    for (const name of Object.keys(texts)) texts[name] = texts[name].replaceAll('product 0', 'product x')
  }) })
  const exchange = bytes => ({ develop: run => { run.artifacts['scmdb-live-encrypted'].bytes = bytes(run.artifacts['scmdb-live-encrypted'].bytes) } })
  for (const [options, message] of [
    [{ between: exchange(b => { const c = Buffer.from(b); c[c.length - 200] ^= 1; return c }) }, /SCMDB_PACKAGE_(OPEN_FAILED|CHECKSUM_MISMATCH)/],
    [{ between: exchange(b => b.subarray(0, b.length / 2)) }, /SCMDB_PACKAGE_OPEN_FAILED/],
    [{ between: exchange(() => other.artifacts['scmdb-live-encrypted'].bytes) }, /SCMDB_PACKAGE_CHECKSUM_MISMATCH/],
    [{ secrets: { SCMDB_PACKAGE_KEY_DEVELOP: keys.OTHER.key } }, /SCMDB_PACKAGE_OPEN_FAILED/],
    [{ secrets: { SCMDB_PACKAGE_KEY_DEVELOP: '' } }, /SCMDB_PACKAGE_NOT_CONFIGURED/],
  ]) {
    reset()
    const run = await github({ targets: 'develop,production', ...options })
    assert.deepEqual(results(run), ['success', 'failure', 'skipped'], run.log)
    assert.match(run.log, message)
    assert.deepEqual([servers.DEVELOP.requests, servers.PRODUCTION.requests], [[], []])
  }
  const run = await github({ targets: 'develop,production', vars: { SCMDB_PACKAGE_CERT_PRODUCTION: undefined } })
  assert.deepEqual([results(run), run.artifacts], [['failure', 'skipped', 'skipped'], {}])
  assert.match(run.summary, /SCMDB_PACKAGE_CERT_PRODUCTION is not a certificate/)
})

test('a source that cannot be read is reported without its text', { skip: skipRun }, async () => {
  for (const [name, edit] of Object.entries({
    broken: texts => { texts[`crafting_items-${VERSION}.json`] = `${MARK} {` },
    contradictory: texts => { texts[`merged-${VERSION}.json`] = texts[`merged-${VERSION}.json`].replaceAll('"blueprintRecord":"', '"blueprintRecord":"0') },
  })) {
    reset()
    const run = await github({ targets: 'develop,production', repository: await sourceRepository(name, edit) })
    assert.deepEqual([results(run), run.artifacts], [['failure', 'skipped', 'skipped'], {}])
    assert.match(run.summary, name === 'broken' ? /Cause: `SyntaxError \(details withheld/ : /Cause: `SCMDB_/)
  }
})

test('package: only for the certificates of the chosen targets', { skip }, async t => {
  const dir = path.join(work, 'plain')
  await mkdir(dir, { recursive: true })
  const { bytes, sha256 } = serializeSyncPayload({ catalog: { p_version: VERSION, note: `${MARK} ä€` }, fabricator: null })
  await writeFile(path.join(dir, 'content.json'), bytes)
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ version: VERSION, content_sha256: sha256 }))
  const certificates = { DEVELOP: keys.DEVELOP.crt, PRODUCTION: keys.PRODUCTION.crt }
  const file = path.join(work, 'package.cms')
  const expected = await seal({ dir, out: file, targets: 'develop,production', certificates })
  assert.ok(!(await readFile(file)).includes(MARK))
  for (const name of ['DEVELOP', 'PRODUCTION']) {
    const to = path.join(work, `opened-${name}`)
    assert.equal((await open({ file, dir: to, expected, key: keys[name].key })).content_sha256, sha256)
    assert.deepEqual(await readFile(path.join(to, 'content.json')), bytes)
  }
  const to = path.join(work, 'refused')
  await assert.rejects(open({ file, dir: to, expected, key: keys.OTHER.key }), /OPEN_FAILED/)
  await assert.rejects(open({ file, dir: to, expected: 'a'.repeat(64), key: keys.DEVELOP.key }), /CHECKSUM_MISMATCH/)
  await assert.rejects(open({ file, dir: to, expected: '', key: keys.DEVELOP.key }), /CHECKSUM_MISSING/)
  await assert.rejects(readdir(to), { code: 'ENOENT' })

  const out = path.join(work, 'never.cms')
  const refuse = (options, message) => assert.rejects(seal({ dir, out, targets: 'develop,production', certificates, ...options }), message)
  await refuse({ targets: 'production' }, /TARGETS_INVALID/)
  await refuse({ certificates: { DEVELOP: keys.DEVELOP.crt } }, /CERT_PRODUCTION is not a certificate/)
  await refuse({ certificates: { DEVELOP: keys.DEVELOP.crt, PRODUCTION: keys.DEVELOP.crt } }, /same key/)
  await assert.rejects(readFile(out), { code: 'ENOENT' })
  t.diagnostic(`package ${(await readFile(file)).length} bytes`)
})

test('the address must be exactly the expected origin', () => {
  assert.equal(checkedOrigin('https://a.example', 'https://a.example/'), 'https://a.example')
  for (const [url, expected] of [
    ['https://b.example', 'https://a.example'], ['http://a.example', 'http://a.example'], ['https://a.example:444', 'https://a.example'],
    ['https://a.example.evil.example', 'https://a.example'], ['https://a.example@evil.example', 'https://a.example'], ['https://a.example/x', 'https://a.example/x'],
    ['https://a.example?x', 'https://a.example'], ['', ''], [undefined, undefined], ['https://a.example', '*'],
  ]) assert.throws(() => checkedOrigin(url, expected), error => /^SCMDB_PUBLISH_WRONG_ORIGIN/.test(error.message) && !/example/.test(error.message), url)
})

test('messages of others are not repeated in the public log', async () => {
  let error
  try { JSON.parse(`${MARK} {`) } catch (e) { error = e }
  assert.equal(publicMessage(error), 'SyntaxError (details withheld, this log is public)')
  assert.equal(publicMessage(new PublicError('SCMDB_X: y')), 'SCMDB_X: y')
  for (const [message, kind] of [[`SCMDB_X ${MARK}`, 'Error'], [`USAGE ${MARK}`, 'Error'], [`FABRICATOR_X_${MARK}`, 'Error'],
    [`SCMDB_BLUEPRINT_ROW_INVALID${MARK}`, 'Error'], [`SCMDB_BLUEPRINT_ROW_INVALID: ${MARK}`, 'SCMDB_BLUEPRINT_ROW_INVALID']]) {
    assert.equal(publicMessage(new Error(message)), `${kind} (details withheld, this log is public)`)
  }
  assert.equal(publicMessage(Object.assign(new Error(MARK), { name: MARK, code: `E${MARK}` })), 'Error (details withheld, this log is public)')
  const answer = (status, body) => createClient({ url: 'https://example.invalid', key: 'k', token: 't', fetch: async () => new Response(JSON.stringify(body), { status }) })('f', {})
  await assert.rejects(answer(400, { code: '22P02', message: MARK }), e => e instanceof Refused && e.message === 'f: 22P02')
  await assert.rejects(answer(404, { code: 'PGRST202', message: MARK }), e => e.message === 'f: PGRST202')
  await assert.rejects(answer(502, { message: MARK }), e => e.message === 'f: HTTP 502')
})

test('the codes that may be shown are those of the code', async () => {
  const read = file => readFile(path.join(root, file), 'utf8')
  const sql = (await Promise.all(['migrations/blueprints/006_live_catalog_publication_v1', 'proposals/catalog-reference/catalog_reference_v1'].map(f => read(`database/${f}.sql`)))).join('\n')
  const raised = [...sql.matchAll(/RAISE EXCEPTION '([^']+)'/g)].map(m => m[1])
    // Those end the migration itself, not a call.
    .filter(m => !/^SCMDB_PUBLICATION_|_ALREADY_APPLIED$|_PRECONDITION_FAILED/.test(m))
  assert.deepEqual([...DATABASE_CODES].sort(), [...new Set(raised)].sort())
  const thrown = (text, pattern, prefix = '') => [...text.matchAll(pattern)].map(m => prefix + m[1])
  const literal = /new Error\(['`]([A-Z_]+)(?=[:'])/g
  const source = [
    ...(await Promise.all(['lib/blueprints/blueprint-dataset.ts', 'lib/blueprints/blueprint-extractor.ts', 'lib/blueprints/blueprint-reward-extractor.ts',
      'scripts/scmdb-publish/payload-hash.mjs'].map(read))).flatMap(t => thrown(t, literal)),
    ...thrown(await read('lib/blueprints/blueprint-sync-payload.ts'), /fail\('([A-Z_]+)'\)/g, 'SCMDB_BLUEPRINT_PAYLOAD_'),
    ...thrown(await read('lib/fabricator/fabricator-live-source.ts'), /fail\('([A-Z_]+)'\)/g, 'FABRICATOR_SOURCE_'),
  ]
  assert.ok(source.length > 40)
  assert.deepEqual(source.filter(c => !SOURCE_CODES.has(c)), [])
})

test('the reference for the desktop travels inside the encrypted content, and a run without one has none', { skip }, async () => {
  const dir = path.join(work, 'with-reference')
  await mkdir(dir)
  const { bytes, sha256 } = serializeSyncPayload({ a: 1 })
  await writeFile(path.join(dir, 'content.json'), bytes)
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ content_sha256: sha256 }))
  const out = path.join(work, 'reference.cms')
  const pass = async to => {
    const expected = await seal({ dir, out, targets: 'develop', certificates: { DEVELOP: keys.DEVELOP.crt } })
    await open({ file: out, dir: path.join(work, to), expected, key: keys.DEVELOP.key })
    return readdir(path.join(work, to))
  }
  assert.deepEqual((await pass('opened-without')).sort(), ['content.json', 'manifest.json'])
  const reference = { reference: { release_id: 'rel1_x' }, catalog_source_history: ['a'] }
  await writeFile(path.join(dir, 'reference.json'), JSON.stringify(reference))
  assert.deepEqual((await pass('opened-with')).sort(), ['content.json', 'manifest.json', 'reference.json'])
  assert.deepEqual(JSON.parse(await readFile(path.join(work, 'opened-with', 'reference.json'), 'utf8')), reference)
})

// --- with the switch for the desktop reference: the real generator of the repository on invented sources ---

const on = { SCMDB_CATALOG_REFERENCES: 'on' }
const skipGenerator = skipRun || (!works(['python3', '--version']) && 'python3 is not available')
const [number, build] = VERSION.split('-live.')
let sources
/** Both sources for one build with enough blueprints, and the second one also in a state without this build. */
async function bothSources() {
  sources ??= (async () => {
    const repository = await sourceRepository('large', undefined, 120)
    const blueprints = JSON.parse(await readFile(path.join(repository, 'data', `crafting_blueprints-${VERSION}.json`), 'utf8'))
    const files = sourceFiles({ catalog: { p_version: VERSION, p_rewards: [] }, fabricator: { blueprints } }, { edit: label(`${MARK} place`) })
    const [second, early] = ['second', 'second-early'].map(name => path.join(work, name))
    await commit(early, 'scunpacked', files, `${number}-PTU.${build}`, '2027-01-01T00:00:00Z')
    await commit(second, 'scunpacked', files, `${number}-LIVE.${build}`, '2027-01-01T00:00:00Z')
    return { repository, second, early }
  })()
  return sources
}
/** A copy of what the first job needs of the repository. `edit` gets the folder of the generator. */
async function checkoutCopy(name, edit) {
  const checkout = path.join(work, `checkout-${name}`)
  for (const part of ['scripts', 'lib', 'package.json', 'tsconfig.json']) await cp(path.join(root, part), path.join(checkout, part), { recursive: true })
  await symlink(path.join(root, 'node_modules'), path.join(checkout, 'node_modules'))
  await edit(path.join(checkout, 'scripts', 'scmdb-publish', 'generators', pin.generator_version))
  return checkout
}

test('the reference with the real generator: off, prepared only, DEVELOP, and both targets with the same one', { skip: skipGenerator }, async () => {
  const { repository, second } = await bothSources()
  for (const [targets, vars, expected] of [
    ['develop', {}, ['success', 'success', 'skipped']], [undefined, on, ['success', 'skipped', 'skipped']],
    ['develop', on, ['success', 'success', 'skipped']], ['develop,production', on, ['success', 'success', 'success']],
  ]) {
    reset()
    const run = await github({ targets, repository, second, vars })
    const what = `${targets} ${JSON.stringify(vars)}`
    assert.deepEqual(results(run), expected, `${what}\n${run.log}`)
    const content = path.join(run.home, 'prepare', 'temp', 'content')
    assert.equal((await readdir(content)).includes('reference.json'), vars === on, what)
    // github() has looked for readable content in log, summary and artifacts; here, that only the package is one.
    assert.deepEqual(Object.keys(run.artifacts), targets ? ['scmdb-live-encrypted'] : [], what)
    if (vars !== on) { assert.equal(servers.DEVELOP.published.p_reference, undefined); continue }
    const made = JSON.parse(await readFile(path.join(content, 'reference.json'), 'utf8')).reference
    assert.deepEqual([made.game_version, made.generator_version, made.inputs.length], [VERSION, pin.generator_version, 11])
    assert.match(run.log, /The generator has finished/)
    const got = ['DEVELOP', 'PRODUCTION'].filter((_, i) => expected[i + 1] === 'success')
    for (const name of got) assert.deepEqual(servers[name].published.p_reference, made, `${what} ${name}`)
    for (const name of ['DEVELOP', 'PRODUCTION'].filter(n => !got.includes(n))) assert.deepEqual(servers[name].requests, [], `${what} ${name}`)
    // The built catalogs stay with the first job.
    for (const job of ['develop', 'production']) {
      assert.ok(!(await readdir(path.join(run.home, job), { recursive: true }).catch(() => [])).some(name => /catalog-work|location_names_/.test(name)), what)
    }
  }
})

test('the reference: a refused or missing target gets no part of it', { skip: skipGenerator }, async () => {
  const { repository, second } = await bothSources()
  const both = { targets: 'develop,production', repository, second }
  reset()
  // The database proposal is not applied there.
  servers.DEVELOP.refuse = { code: 'PGRST202', message: MARK }
  const refused = await github({ ...both, vars: on })
  assert.deepEqual(results(refused), ['success', 'failure', 'skipped'])
  assert.match(refused.summary, /FAILED: publish_catalog_reference_v1: PGRST202\n/)
  assert.deepEqual([servers.DEVELOP.published, servers.DEVELOP.requests.includes('publish_scmdb_live_v1'), servers.PRODUCTION.requests], [null, false, []])
  reset()
  const missing = await github({ ...both, vars: { ...on, SCMDB_PACKAGE_CERT_PRODUCTION: undefined } })
  assert.deepEqual([results(missing), missing.artifacts, servers.DEVELOP.requests, servers.PRODUCTION.requests], [['failure', 'skipped', 'skipped'], {}, [], []])
})

test('the reference: without the second source or the exact generator nothing is published', { skip: skipGenerator }, async () => {
  const { repository, second, early } = await bothSources()
  const names = Object.keys(pin.files)
  const changed = (name, edit) => checkoutCopy(name, folder => edit(path.join(folder, names[1])))
  for (const [code, options] of [
    [/CATALOG_SOURCE_NOT_READY: scunpacked has no commit for this LIVE build/, { second: early }],
    [/CATALOG_GENERATOR_NOT_CONNECTED/, { checkout: await changed('missing', file => rm(file)) }],
    [/CATALOG_GENERATOR_NOT_CONNECTED/, { checkout: await checkoutCopy('none', folder => rm(folder, { recursive: true })) }],
    [/CATALOG_GENERATOR_CHANGED/, { checkout: await changed('changed', file => appendFile(file, '\n')) }],
    [/CATALOG_GENERATOR_CHANGED/, { checkout: await changed('crlf', async file => writeFile(file, (await readFile(file, 'utf8')).replaceAll('\n', '\r\n'))) }],
  ]) {
    reset()
    const run = await github({ targets: 'develop,production', repository, second, vars: on, ...options })
    assert.deepEqual(results(run), ['failure', 'skipped', 'skipped'])
    assert.match(run.log, code)
    assert.deepEqual([run.artifacts, servers.DEVELOP.requests, servers.PRODUCTION.requests], [{}, [], []])
    // Stopped before the generator was started.
    const built = await readdir(path.join(run.home, 'prepare', 'temp', 'catalog-work')).catch(() => [])
    assert.ok(!built.includes('output'), String(built))
  }
  // An unknown further file beside the pinned ones is not run.
  reset()
  const extra = await checkoutCopy('extra', folder => writeFile(path.join(folder, 'json.py'), 'raise SystemExit(1)\n'))
  assert.deepEqual(results(await github({ targets: 'develop', repository, second, vars: on, checkout: extra })), ['success', 'success', 'skipped'])
})
