// Every end of scripts/scmdb-publish/publish.mjs after the write, with a small
// stand-in for the database and no waiting. The same cases that need the real
// functions run in scmdb-publication-scenarios.mjs.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { serializeSyncPayload } from '../scripts/scmdb-publish/payload-hash.mjs'
import { publicMessage } from '../scripts/scmdb-publish/public-message.mjs'
import { createClient, publish, Refused, Unclear, Unknown } from '../scripts/scmdb-publish/publish.mjs'

const content = (version, note = '') => ({ catalog: { p_version: version, note }, fabricator: null })
const source = value => {
  const { bytes, sha256 } = serializeSyncPayload(value)
  return { content: bytes, manifest: { version: value.catalog.p_version, content_sha256: sha256, source_revision: 'a'.repeat(40), source_history: ['a'.repeat(40)], source_committed_at: '2026-01-01T00:00:00Z' } }
}
const OLD = content('1.0.0-live.1')
const NEW = content('2.0.0-live.2')
const OTHER = content('3.0.0-live.3')
const LOST = new Unclear('timeout')

/**
 * `fault(kind, n, db)` runs before call number n of a kind (state, full, publish, restore) and may change the database.
 * It returns 'before' (the request is lost), 'after' (the answer is lost), 'refuse' or nothing.
 */
function database(fault = () => {}, start = { id: 7, content: OLD }) {
  const db = { active: start, next: 8, calls: { state: 0, full: 0, publish: 0, restore: 0 }, saved: null }
  db.write = (value, operation = 'foreign') => { db.saved = db.active; db.active = { id: db.next++, operation, content: value } }
  const answer = {
    get_scmdb_live_publication_v1: ({ p_with_content: full }) => ({
      target: 'DEVELOP', version: db.active.content?.catalog.p_version ?? null, publication_id: db.active.id,
      operation_id: db.active.operation ?? null, content_sha256: db.active.content && serializeSyncPayload(db.active.content).sha256, dataset_id: 'd',
      content: full ? structuredClone(db.active.content) : null,
    }),
    publish_scmdb_live_v1: ({ p_content: text, p_operation_id: operation }) => {
      if (operation === db.active.operation) return { result: 'PUBLISHED', publication_id: db.active.id }
      const same = serializeSyncPayload(db.active.content).bytes.toString() === text
      if (!same) db.write(JSON.parse(text), operation)
      return { result: same ? 'UNCHANGED' : 'PUBLISHED', publication_id: db.active.id }
    },
    restore_scmdb_live_v1: ({ p_publication_id: id, p_operation_id: operation }) => {
      if (id !== db.active.id || operation !== db.active.operation || !db.saved) throw new Refused('SCMDB_RESTORE_REFUSED')
      db.active = db.saved
      return { result: 'RESTORED', version: db.active.content.catalog.p_version }
    },
  }
  db.rpc = async (name, args) => {
    const kind = { publish_scmdb_live_v1: 'publish', restore_scmdb_live_v1: 'restore' }[name] ?? (args.p_with_content ? 'full' : 'state')
    const how = fault(kind, ++db.calls[kind], db, args)
    if (how === 'before') throw LOST
    if (how === 'refuse') throw new Refused('synthetic refusal')
    const result = answer[name](args)
    if (how === 'after') throw LOST
    return result
  }
  return db
}
const run = (db, value = NEW, waits = [0]) => publish({ rpc: db.rpc, target: 'DEVELOP', ...source(value), waits })
/** From the check after the write on: full read number 1 is the predecessor. */
const unreadable = (kind, n) => kind === 'full' && n > 1

async function ends(db, type, expected, active) {
  const error = await run(db).then(() => assert.fail('must not succeed'), e => e)
  assert.equal(error instanceof Unknown, type === 'UNKNOWN', error.message)
  assert.match(error.message, expected)
  assert.deepEqual(db.active.content, active)
  return error
}

test('timeout after a successful write: the predecessor is restored, read back and named', async () => {
  // Two attempts of the check fail, then the database is readable again.
  const db = database((kind, n) => kind === 'full' && (n === 2 || n === 3) && 'before')
  await ends(db, 'KNOWN', /CHECK_FAILED: .*could not be read back.*Restored: 1\.0\.0-live\.1, read back and equal/, OLD)
  assert.equal(db.calls.restore, 1)
})

test('a refused read of the content is treated like a missing one', async () => {
  await ends(database((kind, n) => kind === 'full' && n === 2 && 'refuse'), 'KNOWN', /Restored: 1\.0\.0-live\.1/, OLD)
})

test('complete outage after the write: nothing is taken back blindly, the end is UNKNOWN', async () => {
  let written = false
  const db = database(kind => { if (written) return 'before'; written = kind === 'publish' })
  await ends(db, 'UNKNOWN', /SCMDB_PUBLISH_UNKNOWN.*Nothing was taken back.*Unknown state/, NEW)
  assert.equal(db.calls.restore, 0)
})

test('complete outage from the publication on: UNKNOWN, not sent blindly again', async () => {
  let out = false
  const db = database(kind => { out ||= kind === 'publish'; return out && (kind === 'publish' ? 'after' : 'before') })
  await ends(db, 'UNKNOWN', /SCMDB_PUBLISH_UNKNOWN: no clear answer to the publication/, NEW)
  assert.deepEqual([db.calls.publish, db.calls.restore], [1, 0])
})

test('only the content stays unreadable: the way back runs, but without proof the end is UNKNOWN', async () => {
  const db = database((kind, n) => unreadable(kind, n) && 'before')
  await ends(db, 'UNKNOWN', /The way back is not confirmed/, OLD)
  assert.equal(db.calls.restore, 1)
})

test('another state in between is never taken back', async () => {
  const db = database((kind, n, d) => {
    if (kind === 'full' && n === 2) d.write(OTHER)
    return unreadable(kind, n) && 'before'
  })
  await ends(db, 'KNOWN', /SCMDB_PUBLISH_OVERTAKEN.*3\.0\.0-live\.3/, OTHER)
  assert.equal(db.calls.restore, 0)
})

test('lost answer of the way back: done, not done, and done by nobody', async t => {
  const check = (kind, n) => kind === 'full' && (n === 2 || n === 3) && 'before'
  await t.test('it had worked', async () => {
    const db = database((kind, n) => check(kind, n) || (kind === 'restore' && 'after'))
    await ends(db, 'KNOWN', /CHECK_FAILED.*Restored: 1\.0\.0-live\.1, read back and equal/, OLD)
    assert.equal(db.calls.restore, 1)
  })
  await t.test('it had not arrived: sent again for the same publication', async () => {
    const db = database((kind, n) => check(kind, n) || (kind === 'restore' && n === 1 && 'before'))
    await ends(db, 'KNOWN', /CHECK_FAILED.*Restored: 1\.0\.0-live\.1/, OLD)
    assert.equal(db.calls.restore, 2)
  })
  await t.test('it finished only while it was repeated', async () => {
    const db = database((kind, n, d) => {
      if (kind === 'restore' && n === 2) d.active = d.saved
      return check(kind, n) || (kind === 'restore' && n === 1 && 'before')
    })
    await ends(db, 'KNOWN', /CHECK_FAILED.*Restored/, OLD)
  })
  await t.test('it never arrives', async () => {
    await ends(database((kind, n) => check(kind, n) || (kind === 'restore' && 'before')), 'UNKNOWN', /NOT restored/, NEW)
  })
  await t.test('it is refused', async () => {
    const db = database((kind, n) => check(kind, n) || (kind === 'restore' && 'refuse'))
    await ends(db, 'UNKNOWN', /NOT restored \(synthetic refusal\)/, NEW)
    assert.equal(db.calls.restore, 1)
  })
  await t.test('a changed publication is no proof: another state, or the predecessor with other content', async () => {
    for (const active of [{ id: 20, content: OTHER }, { id: 7, content: content('1.0.0-live.1', 'changed') }, { id: 21, content: OLD }]) {
      const db = database((kind, n, d) => {
        if (kind === 'restore') { d.active = active; return 'before' }
        return check(kind, n)
      })
      await ends(db, 'UNKNOWN', /neither this publication nor its predecessor/, active.content)
      assert.equal(db.calls.restore, 1)
    }
  })
})

test('a restore that answers success without the right content is not believed', async () => {
  const db = database((kind, n, d) => {
    if (kind === 'restore') d.saved = { id: 7, content: content('1.0.0-live.1', 'changed') }
    return kind === 'full' && (n === 2 || n === 3) && 'before'
  })
  await ends(db, 'UNKNOWN', /neither this publication nor its predecessor/, content('1.0.0-live.1', 'changed'))
})

test('UNCHANGED takes nothing back, whether the content is unreadable or different', async () => {
  for (const [fault, type, expected] of [
    [(kind, n) => unreadable(kind, n) && 'before', 'UNKNOWN', /written nothing and takes nothing back/],
    [(kind, n, d) => { if (unreadable(kind, n)) d.write(OTHER) }, 'KNOWN', /OVERTAKEN/],
  ]) {
    const db = database(fault, { id: 7, content: NEW })
    const error = await run(db).catch(e => e)
    assert.equal(error instanceof Unknown, type === 'UNKNOWN')
    assert.match(error.message, expected)
    assert.equal(db.calls.restore, 0)
  }
  assert.equal((await run(database(undefined, { id: 7, content: NEW }))).result, 'UNCHANGED')
})

test('a lost publication that finishes late still counts as the own one', async () => {
  const late = (kind, n, d, args) => {
    if (kind === 'publish') { if (n === 1) return 'before'; if (n === 2) d.write(NEW, args.p_operation_id) }
  }
  assert.equal((await run(database(late))).result, 'PUBLISHED')
  await ends(database((...call) => late(...call) || (call[0] === 'full' && (call[1] === 2 || call[1] === 3) && 'before')), 'KNOWN', /Restored/, OLD)
})

test('SCMDB-006-01: the request is lost and another caller publishes the same content: it is never taken back', async t => {
  /** The request is lost; `when` is the moment in which the other caller writes. */
  const foreign = (when, rest = () => {}) => (kind, n, d) => {
    if (when(kind, n)) d.write(NEW)
    return (kind === 'publish' && n === 1 && 'before') || rest(kind, n)
  }
  const moments = {
    'before the state is read': (kind, n) => kind === 'publish' && n === 1,
    'before the repeat': (kind, n) => kind === 'publish' && n === 2,
  }
  for (const [name, when] of Object.entries(moments)) await t.test(name, async () => {
    const outage = database(foreign(when, (kind, n) => unreadable(kind, n) && 'before'))
    await ends(outage, 'UNKNOWN', /written nothing and takes nothing back/, NEW)
    assert.deepEqual([outage.calls.restore, outage.active.operation], [0, 'foreign'])
    const fine = database(foreign(when))
    assert.equal((await run(fine)).result, 'UNCHANGED', 'not reported as the own publication')
    assert.equal(fine.active.operation, 'foreign')
  })
})

test('a first publication has no predecessor to go back to', async () => {
  const db = database((kind, n) => unreadable(kind, n) && 'before', { id: null, content: null })
  await ends(db, 'UNKNOWN', /no earlier state/, NEW)
  assert.equal(db.calls.restore, 0)
})

test('a real timeout of the client is an unclear answer', async () => {
  const hanging = (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  const rpc = createClient({ url: 'https://example.invalid', key: 'k', token: 't', fetch: hanging, timeoutMs: 1 })
  const alive = setTimeout(() => {}, 5000)
  for (const p_with_content of [true, false]) await assert.rejects(rpc('get_scmdb_live_publication_v1', { p_with_content }), Unclear)
  clearTimeout(alive)
})

test('the program ends with an error in every failure, so the PRODUCTION job never starts', async t => {
  const script = fileURLToPath(new URL('../scripts/scmdb-publish/publish.mjs', import.meta.url))
  const dir = await mkdtemp(path.join(tmpdir(), 'scmdb-exit-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { content: bytes, manifest } = source(NEW)
  await writeFile(path.join(dir, 'content.json'), bytes)
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest))
  for (const [name, fault, code, expected] of [
    ['success', undefined, 0, /PUBLISHED: 2\.0\.0-live\.2/],
    ['restored', (kind, n) => kind === 'full' && n === 2 && 'refuse', 1, /CHECK_FAILED/],
    ['unknown', (kind, n) => unreadable(kind, n) && 'refuse', 3, /SCMDB_PUBLISH_UNKNOWN/],
  ]) {
    const db = database(fault)
    const server = http.createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      const [status, answer] = await db.rpc(req.url.split('/').pop(), JSON.parse(body))
        .then(a => [200, a], e => [400, { code: '22023', message: e.message }])
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer))
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const summary = path.join(dir, `${name}.md`)
    const child = spawn(process.execPath, [script, '--target', 'DEVELOP', '--dir', dir], { stdio: 'ignore', env: { ...process.env,
      SCMDB_TARGET_URL: `http://127.0.0.1:${server.address().port}/`, SCMDB_TARGET_ORIGIN: `http://127.0.0.1:${server.address().port}`, SCMDB_TARGET_KEY: 'k', SCMDB_PUBLISH_TOKEN: 't', GITHUB_STEP_SUMMARY: summary } })
    assert.equal(await new Promise(resolve => child.on('close', resolve)), code, name)
    server.closeAllConnections()
    server.close()
    assert.match(await readFile(summary, 'utf8'), expected)
  }
})

const MARK = 'SYNTHETIC-CONTENT'
/** Error answers with a text nobody may see, and what may be shown of them. */
const marked = Object.entries({
  PGRST202: { code: 'PGRST202', message: MARK },
  22023: { code: '22023', message: `SCMDB_PUBLISH_STALE ${MARK}` },
  '22P02': { code: '22P02', message: `invalid input syntax: "${MARK}"` },
  'unknown code': { code: `PGRST202 ${MARK}`, message: 'x' },
}).map(([shown, answer]) => [shown, { ...answer, details: MARK, hint: MARK }])

test('the program shows no text of the other side in log, summary or outputs', async t => {
  const script = fileURLToPath(new URL('../scripts/scmdb-publish/publish.mjs', import.meta.url))
  const dir = await mkdtemp(path.join(tmpdir(), 'scmdb-public-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { content: bytes, manifest } = source(NEW)
  await writeFile(path.join(dir, 'content.json'), bytes)
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest))
  for (const [i, [shown, answer]] of marked.entries()) {
    let calls = 0
    const server = http.createServer((req, res) => {
      calls++
      req.resume().on('end', () => res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify(answer)))
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${server.address().port}`
    const [summary, output] = ['md', 'out'].map(x => path.join(dir, `${i}.${x}`))
    await writeFile(output, '')
    const child = spawn(process.execPath, [script, '--target', 'DEVELOP', '--dir', dir], { env: { ...process.env, SCMDB_TARGET_URL: url,
      SCMDB_TARGET_ORIGIN: url, SCMDB_TARGET_KEY: 'k', SCMDB_PUBLISH_TOKEN: 't', GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output } })
    let log = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', c => { log += c })
    const code = await new Promise(resolve => child.on('close', resolve))
    server.closeAllConnections()
    server.close()
    const [text, outputs] = [await readFile(summary, 'utf8'), await readFile(output, 'utf8')]
    assert.deepEqual([calls, code], [1, 1], shown)
    assert.ok([log, text].every(x => x.includes(`FAILED: get_scmdb_live_publication_v1: ${shown}\n`)), log)
    assert.ok(![log, text, outputs].join().includes(MARK), shown)
  }
})

test('nor do the lines about repeating, reading and taking back', async () => {
  /** The stand-in behind the real client; `reply(kind, n)` replaces an answer by one of the other side. */
  const attempt = async reply => {
    const db = database()
    const seen = []
    const calls = {}
    const fetch = async (url, { body }) => {
      const [name, args] = [url.split('/').pop(), JSON.parse(body)]
      const kind = { publish_scmdb_live_v1: 'publish', restore_scmdb_live_v1: 'restore' }[name] ?? (args.p_with_content ? 'full' : 'state')
      const [status, answer] = reply(kind, calls[kind] = (calls[kind] ?? 0) + 1) || []
      if (status >= 400) return new Response(JSON.stringify(answer), { status })
      return new Response(JSON.stringify({ ...await db.rpc(name, args), ...answer }))
    }
    const rpc = createClient({ url: 'https://example.invalid', key: 'k', token: 't', fetch })
    const error = await publish({ rpc, target: 'DEVELOP', ...source(NEW), waits: [0], report: line => seen.push(line) }).then(() => null, e => e)
    seen.push(error ? publicMessage(error) : 'succeeded')
    assert.ok(!seen.join().includes(MARK), seen.join('\n'))
    return seen.join('\n')
  }
  for (const [shown, answer] of [...marked, ['HTTP 502', null]]) {
    const wrong = answer ? [400, answer] : [502, { message: MARK, details: MARK }]
    const text = `: ${shown}`
    assert.ok((await attempt(kind => kind === 'publish' && wrong)).includes(`publish_scmdb_live_v1${text}`))
    assert.ok((await attempt((kind, n) => kind === 'publish' ? [502, { message: MARK }] : kind === 'state' && wrong)).includes(`not readable (get_scmdb_live_publication_v1${text})`))
    assert.match(await attempt((kind, n) => kind === 'full' && n > 1 && n < 4 && wrong), /CHECK_FAILED|UNKNOWN/)
    assert.ok((await attempt((kind, n) => kind === 'restore' ? wrong : kind === 'full' && n === 2 && [200, { content: { [MARK]: MARK } }]))
      .includes(`NOT restored (restore_scmdb_live_v1${text})`))
  }
  // Values of an answer that succeeded are not repeated either.
  assert.match(await attempt(kind => kind === 'full' && [200, { target: MARK }]), /WRONG_TARGET: this database is an unknown one/)
  assert.match(await attempt((kind, n) => kind === 'full' && n > 1 && [200, { version: MARK, publication_id: 99 }]), /OVERTAKEN: another state is active \(an unknown version\)/)
  assert.match(await attempt(kind => kind === 'publish' && [200, { result: MARK }]), /^PUBLISHED: 2\.0\.0-live\.2/m)
})
