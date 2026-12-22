#!/usr/bin/env node
// Publishes one prepared content to one target and proves it there
// (docs/frozen/SCMDB_LIVE_PUBLICATION_V1.md). It needs no installed package: the
// job that holds the token runs only this file and payload-hash.mjs.
//
// node scripts/scmdb-publish/publish.mjs --target DEVELOP|PRODUCTION --dir <folder of prepare.mjs> [--retry-restored]
// Environment: SCMDB_TARGET_URL, SCMDB_TARGET_KEY (publishable key), SCMDB_PUBLISH_TOKEN.

import { appendFile, readFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { serializeSyncPayload } from './payload-hash.mjs'

/** The server answered and refused: nothing was changed. */
export class Refused extends Error {}
/** No clear answer: the server may or may not have worked. */
export class Unclear extends Error {}

export function createClient({ url, key, token, fetch = globalThis.fetch, timeoutMs = 200_000 }) {
  return async function rpc(name, args) {
    let response, body
    try {
      response = await fetch(`${url.replace(/\/+$/, '')}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: { apikey: key, 'content-type': 'application/json', 'x-vector-publish-token': token },
        body: JSON.stringify(args),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      })
      body = await response.json()
    } catch (error) {
      throw new Unclear(`${name}: no clear answer (${error.name})`)
    }
    if (response.ok) return body
    // Only an error that names a database code is a decision of the database.
    if (response.status < 500 && typeof body?.code === 'string') {
      throw new Refused(`${name}: ${body.code} ${String(body.message).slice(0, 300)}`)
    }
    throw new Unclear(`${name}: HTTP ${response.status} ${String(body?.message ?? '').slice(0, 300)}`)
  }
}

/**
 * Publishes and checks. `report` gets short lines for the log.
 * Resolves with UNCHANGED or PUBLISHED; every other end throws and says what is active.
 */
export async function publish({ rpc, target, content, manifest, retryRestored = false, report = () => {}, waits = [5_000, 20_000, 60_000] }) {
  const text = content.toString('utf8')
  if (serializeSyncPayload(JSON.parse(text)).sha256 !== manifest.content_sha256) throw new Error('SCMDB_PUBLISH_LOCAL_CHECKSUM_MISMATCH')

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
  const sameContent = state => state.content !== null && serializeSyncPayload(state.content).sha256 === manifest.content_sha256

  const before = await read(false)
  if (before.target !== target) throw new Error(`SCMDB_PUBLISH_WRONG_TARGET: this database is ${before.target}, expected ${target}`)
  report(`Active before: ${before.version ?? 'nothing'}`)

  let answer
  for (let i = 0; !answer; i++) {
    try {
      answer = await rpc('publish_scmdb_live_v1', {
        p_content: text, p_content_sha256: manifest.content_sha256, p_source_revision: manifest.source_revision,
        p_source_committed_at: manifest.source_committed_at, p_retry_restored: retryRestored,
      })
    } catch (error) {
      if (!(error instanceof Unclear)) throw error
      report(`${error.message}. Reading the actual state first.`)
      const state = await read(false)
      // Compare the publication, not only the checksum: the same content may have been active before.
      if (state.content_sha256 === manifest.content_sha256 && state.publication_id !== before.publication_id) {
        answer = { result: 'PUBLISHED', publication_id: state.publication_id, version: state.version }
        report('The publication had arrived.')
      } else if (i >= waits.length) {
        throw new Error(`SCMDB_PUBLISH_NO_ANSWER: ${error.message}. Active at the last read: ${state.version}`)
      } else {
        // A repeat is safe: the database works on one at a time and writes the same content only once.
        await sleep(waits[i])
      }
    }
  }

  const after = await read(true)
  if (after.version === manifest.version && sameContent(after)) {
    report(`${answer.result}: ${after.version}, read back and equal`)
    return { result: answer.result, version: after.version, datasetId: after.dataset_id }
  }
  if (answer.result === 'UNCHANGED' || after.publication_id !== answer.publication_id) {
    throw new Error(`SCMDB_PUBLISH_OVERTAKEN: another publication is active (${after.version}); it was left as it is`)
  }
  const cause = 'SCMDB_PUBLISH_CHECK_FAILED: the read back content differs'
  for (let i = 0; ; i++) {
    try {
      const restored = await rpc('restore_scmdb_live_v1', {
        p_publication_id: answer.publication_id, p_reason: 'read back content differs from the prepared content',
      })
      throw new Error(`${cause}. Restored: ${restored.version}`)
    } catch (error) {
      if (!(error instanceof Unclear)) throw error instanceof Refused ? new Error(`${cause}. NOT restored: ${error.message}`) : error
      const state = await read(false)
      if (state.publication_id !== answer.publication_id) throw new Error(`${cause}. Restored: ${state.version}`)
      if (i >= waits.length) throw new Error(`${cause}. NOT restored: ${error.message}`)
      await sleep(waits[i])
    }
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    target: { type: 'string' }, dir: { type: 'string' }, 'retry-restored': { type: 'boolean', default: false },
  } })
  if (!['DEVELOP', 'PRODUCTION'].includes(values.target) || !values.dir) throw new Error('USAGE: --target DEVELOP|PRODUCTION and --dir are needed')
  const { SCMDB_TARGET_URL: url, SCMDB_TARGET_KEY: key, SCMDB_PUBLISH_TOKEN: token, GITHUB_STEP_SUMMARY: file } = process.env
  if (!url || !key || !token) throw new Error('SCMDB_PUBLISH_NOT_CONFIGURED: SCMDB_TARGET_URL, SCMDB_TARGET_KEY and SCMDB_PUBLISH_TOKEN are needed')
  const lines = []
  const report = line => {
    lines.push(`- ${line}`)
    console.log(line)
  }
  try {
    const manifest = JSON.parse(await readFile(path.join(values.dir, 'manifest.json'), 'utf8'))
    const content = await readFile(path.join(values.dir, 'content.json'))
    await publish({ rpc: createClient({ url, key, token }), target: values.target, content, manifest, retryRestored: values['retry-restored'], report })
  } catch (error) {
    report(`FAILED: ${error.message}`)
    process.exitCode = 1
  } finally {
    if (file) await appendFile(file, `## ${values.target}\n\n${lines.join('\n')}\n`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
