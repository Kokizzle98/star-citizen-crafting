#!/usr/bin/env node
// Publishes one prepared content to one target and proves it there
// (docs/frozen/SCMDB_LIVE_PUBLICATION_V1.md). It needs no installed package: the
// job that holds the token runs only this file and the two it imports.
//
// node scripts/scmdb-publish/publish.mjs --target DEVELOP|PRODUCTION --dir <folder of prepare.mjs> [--retry-restored]
// Exit codes: 0 published or unchanged and checked, 1 failed with a known state, 3 state UNKNOWN.
// Environment: SCMDB_TARGET_URL, SCMDB_TARGET_ORIGIN (the expected origin, set independently of the
// URL), SCMDB_TARGET_KEY (publishable key), SCMDB_PUBLISH_TOKEN.

import { randomUUID } from 'node:crypto'
import { appendFile, readFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { serializeSyncPayload } from './payload-hash.mjs'
import { publicDatabaseError, PublicError, publicMessage, publicVersion } from './public-message.mjs'

/** The server answered and refused: nothing was changed. */
export class Refused extends PublicError {}
/** No clear answer: the server may or may not have worked. */
export class Unclear extends PublicError {}

/**
 * The origin to send the token to: the configured URL, only if it is exactly the expected one. Runs before the first
 * request, because the check of the target name in the database comes after the token has been sent.
 * Neither value is named in the error; the log is public.
 */
export function checkedOrigin(url, expected) {
  const parse = value => {
    try { return new URL(value) } catch { return null }
  }
  const [actual, wanted] = [parse(url), parse(expected)]
  const bare = u => u && !u.username && !u.password && u.pathname === '/' && !u.search && !u.hash
    // Plain HTTP only to this machine, for local tests.
    && (u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === '127.0.0.1'))
  if (!bare(actual) || !bare(wanted) || actual.origin !== wanted.origin) {
    throw new PublicError('SCMDB_PUBLISH_WRONG_ORIGIN: SCMDB_TARGET_URL is not the expected origin; nothing was sent')
  }
  return actual.origin
}

export function createClient({ url, key, token, fetch = globalThis.fetch, timeoutMs = 200_000 }) {
  return async function rpc(name, args) {
    let response, body
    try {
      response = await fetch(`${url.replace(/\/+$/, '')}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: { apikey: key, 'content-type': 'application/json', 'x-vector-publish-token': token },
        body: JSON.stringify(args),
        redirect: 'error',
        // The state without the content is a small answer; it need not wait for long.
        signal: AbortSignal.timeout(args.p_with_content === false ? Math.min(timeoutMs, 30_000) : timeoutMs),
      })
      body = await response.json()
    } catch (error) {
      throw new Unclear(`${name}: no clear answer (${['AbortError', 'SyntaxError', 'TimeoutError', 'TypeError'].includes(error.name) ? error.name : 'Error'})`)
    }
    if (response.ok) return body
    // Only an error that names a database code is a decision of the database.
    if (response.status < 500 && typeof body?.code === 'string') throw new Refused(`${name}: ${publicDatabaseError(body)}`)
    throw new Unclear(`${name}: HTTP ${response.status}`)
  }
}

/** The end state could not be confirmed. Nobody may build on it; the run ends with exit code 3. */
export class Unknown extends PublicError {}

const RESUME = 'Read the active state before anything else; docs/workflows/SCMDB_LIVE_PUBLICATION.md, "Unknown state"'

/**
 * Publishes and checks. `report` gets short lines for the log.
 * Resolves with UNCHANGED or PUBLISHED only after the complete content was read
 * back and compared. Every other end throws, so no further target follows.
 */
export async function publish({ rpc, target, content, manifest, retryRestored = false, report = () => {}, waits = [5_000, 20_000, 60_000] }) {
  const text = content.toString('utf8')
  if (serializeSyncPayload(JSON.parse(text)).sha256 !== manifest.content_sha256) throw new PublicError('SCMDB_PUBLISH_LOCAL_CHECKSUM_MISMATCH')

  // Reading is repeated; it changes nothing.
  const read = async withContent => {
    for (let i = 0; ; i++) {
      try {
        return await rpc('get_scmdb_live_publication_v1', { p_with_content: withContent })
      } catch (error) {
        if (!(error instanceof Unclear) || i >= waits.length) throw error
        await sleep(waits[i])
      }
    }
  }
  const hash = state => serializeSyncPayload(state.content).sha256

  // The complete predecessor is read before the write: only it can prove a way back later.
  const before = await read(true)
  if (before.target !== target) {
    const actual = ['DEVELOP', 'PRODUCTION'].includes(before.target) ? before.target : 'an unknown one'
    throw new PublicError(`SCMDB_PUBLISH_WRONG_TARGET: this database is ${actual}, expected ${target}`)
  }
  const previous = { publication: before.publication_id, version: before.version, sha256: hash(before) }
  report(`Active before: ${publicVersion(before.version)}`)
  // Stored with the publication. Only this proves that a publication is the one of this run;
  // another caller may publish the same content.
  const operation = randomUUID()

  let answer
  for (let i = 0; !answer; i++) {
    try {
      answer = await rpc('publish_scmdb_live_v1', {
        p_content: text, p_content_sha256: manifest.content_sha256, p_source_revision: manifest.source_revision,
        p_source_committed_at: manifest.source_committed_at, p_source_history: manifest.source_history,
        p_operation_id: operation, p_retry_restored: retryRestored,
      })
    } catch (error) {
      if (!(error instanceof Unclear)) throw error
      report(`${publicMessage(error)}. Reading the actual state first.`)
      const state = await read(false).catch(failure => {
        throw new Unknown(`SCMDB_PUBLISH_UNKNOWN: no clear answer to the publication and the state is not readable (${publicMessage(failure)}). ${RESUME}`)
      })
      if (state.operation_id === operation) {
        answer = { result: 'PUBLISHED', publication_id: state.publication_id, version: state.version }
        report('The publication had arrived.')
      } else if (i >= waits.length) {
        throw new Unknown(`SCMDB_PUBLISH_NO_ANSWER: ${publicMessage(error)}. Active at the last read: ${publicVersion(state.version)}. ${RESUME}`)
      } else {
        // A repeat is safe: the database works on one at a time and writes the same content only once.
        await sleep(waits[i])
      }
    }
  }

  let cause, state
  try {
    state = await read(true)
    if (state.version === manifest.version && hash(state) === manifest.content_sha256) {
      report(`${answer.result === 'UNCHANGED' ? 'UNCHANGED' : 'PUBLISHED'}: ${publicVersion(state.version)}, read back and equal`)
      return { result: answer.result, version: state.version, datasetId: state.dataset_id }
    }
    cause = 'the read back content differs'
  } catch (error) {
    cause = `the content could not be read back (${publicMessage(error)})`
    if (answer.result === 'UNCHANGED') {
      throw new Unknown(`SCMDB_PUBLISH_UNKNOWN: ${cause}. This run has written nothing and takes nothing back. ${RESUME}`)
    }
    report(`${cause}. Reading which publication is active.`)
    // The answer without the content is small, so it may still arrive.
    state = await read(false).catch(failure => {
      throw new Unknown(`SCMDB_PUBLISH_UNKNOWN: ${cause}, and the active state is not readable (${publicMessage(failure)}). Nothing was taken back. ${RESUME}`)
    })
  }
  if (answer.result === 'UNCHANGED' || state.publication_id !== answer.publication_id || state.operation_id !== operation) {
    throw new PublicError(`SCMDB_PUBLISH_OVERTAKEN: another state is active (${publicVersion(state.version)}); it was left as it is`)
  }
  await takeBack({ rpc, read, hash, answer, operation, previous, cause, waits, report })
}

/**
 * Takes back exactly this publication and proves it. Always throws: CHECK_FAILED
 * when the predecessor is active again with its complete content, else UNKNOWN.
 */
async function takeBack({ rpc, read, hash, answer, operation, previous, cause, waits, report }) {
  const unknown = detail => new Unknown(`SCMDB_PUBLISH_UNKNOWN: ${cause}. ${detail} ${RESUME}`)
  if (previous.version === null) throw unknown('There is no earlier state to go back to; the new publication is still active, unchecked.')
  for (let i = 0; ; i++) {
    let failure = null
    try {
      await rpc('restore_scmdb_live_v1', { p_publication_id: answer.publication_id, p_operation_id: operation, p_reason: cause })
    } catch (error) {
      failure = error
      report(`${publicMessage(error)}. Reading the actual state first.`)
    }
    // Whatever the answer was: only the stored content counts, never a changed publication alone.
    const state = await read(true).catch(error => { throw unknown(`The way back is not confirmed (${publicMessage(error)}).`) })
    if (state.publication_id === previous.publication && state.version === previous.version && hash(state) === previous.sha256) {
      throw new PublicError(`SCMDB_PUBLISH_CHECK_FAILED: ${cause}. Restored: ${publicVersion(state.version)}, read back and equal`)
    }
    if (state.publication_id !== answer.publication_id) {
      throw unknown(`The active state (${publicVersion(state.version)}) is neither this publication nor its predecessor; it was left as it is.`)
    }
    // Still this publication. A repeat names it again, so it cannot touch a later one.
    if (!(failure instanceof Unclear) || i >= waits.length) {
      throw unknown(`NOT restored${failure ? ` (${publicMessage(failure)})` : ''}; the new publication is still active, unchecked.`)
    }
    await sleep(waits[i])
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    target: { type: 'string' }, dir: { type: 'string' }, 'retry-restored': { type: 'boolean', default: false },
  } })
  if (!['DEVELOP', 'PRODUCTION'].includes(values.target) || !values.dir) throw new PublicError('USAGE: --target DEVELOP|PRODUCTION and --dir are needed')
  const { SCMDB_TARGET_URL: url, SCMDB_TARGET_ORIGIN: expected, SCMDB_TARGET_KEY: key, SCMDB_PUBLISH_TOKEN: token, GITHUB_STEP_SUMMARY: file } = process.env
  if (!url || !expected || !key || !token) throw new PublicError('SCMDB_PUBLISH_NOT_CONFIGURED: SCMDB_TARGET_URL, SCMDB_TARGET_ORIGIN, SCMDB_TARGET_KEY and SCMDB_PUBLISH_TOKEN are needed')
  const lines = []
  const report = line => {
    lines.push(`- ${line}`)
    console.log(line)
  }
  try {
    const origin = checkedOrigin(url, expected)
    const manifest = JSON.parse(await readFile(path.join(values.dir, 'manifest.json'), 'utf8'))
    const content = await readFile(path.join(values.dir, 'content.json'))
    await publish({ rpc: createClient({ url: origin, key, token }), target: values.target, content, manifest, retryRestored: values['retry-restored'], report })
  } catch (error) {
    report(`FAILED: ${publicMessage(error)}`)
    process.exitCode = error instanceof Unknown ? 3 : 1
  } finally {
    if (file) await appendFile(file, `## ${values.target}\n\n${lines.join('\n')}\n`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(publicMessage(error))
    process.exitCode = 1
  })
}
