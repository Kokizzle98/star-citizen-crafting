#!/usr/bin/env node
// First step of the automatic LIVE publication (docs/frozen/SCMDB_LIVE_PUBLICATION_V1.md).
//
// Reads one source revision of SCMDB_DATA and builds the one content that every
// target gets: the blueprint catalog with its rewards and the two Fabricator
// documents. Version, totals and checksums come from the data. No network, no
// database, no secret. Anything incomplete, mixed or contradictory ends here.
//
// node scripts/scmdb-publish/prepare.mjs --source-dir <data folder> --revision <40 hex>
//   --history-file <git rev-list of the revision> --committed-at <ISO time> --out-dir <folder>

import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { buildLivePayload, loadTsModule } from '../sync-scmdb-blueprint-catalog.mjs'
import { serializeSyncPayload } from './payload-hash.mjs'
import { PublicError, publicMessage } from './public-message.mjs'

const ROOT = new URL('../../', import.meta.url)
const FILE_KINDS = ['crafting_blueprints', 'merged', 'crafting_items']

/** PTU is only looked at. A missing PTU never holds LIVE and nothing takes its place. */
export function ptuStatus(manifest) {
  const version = manifest?.channels?.ptu?.version
  return typeof version === 'string' && /^\d+\.\d+\.\d+-ptu\.\d+$/.test(version)
    ? { state: 'PRESENT', version }
    : { state: 'MISSING', version: null }
}

export async function prepareContent({ sourceDir, revision, history, committedAt }) {
  if (!/^[0-9a-f]{40}$/.test(revision ?? '')) throw new PublicError('SCMDB_PREPARE_REVISION_INVALID')
  // The revision and all its ancestors: the database refuses a revision older than the newest it has seen.
  if (!Array.isArray(history) || history[0] !== revision || !history.every(h => /^[0-9a-f]{40}$/.test(h))) {
    throw new PublicError('SCMDB_PREPARE_HISTORY_INVALID')
  }
  if (Number.isNaN(Date.parse(committedAt ?? ''))) throw new PublicError('SCMDB_PREPARE_COMMIT_TIME_INVALID')
  const source = pathToFileURL(path.resolve(sourceDir) + path.sep)
  const manifest = JSON.parse(await readFile(new URL('latest.json', source), 'utf8'))
  const live = manifest?.channels?.live
  if (!live) throw new PublicError('SCMDB_PREPARE_LIVE_MISSING')

  const { payload } = await buildLivePayload({ source })
  const files = {}
  const documents = {}
  for (const kind of FILE_KINDS) {
    const name = `${kind}-${payload.p_version}.json`
    if (live.files?.[kind] !== name) throw new PublicError(`SCMDB_PREPARE_FILE_MISMATCH: ${kind}`)
    const bytes = await readFile(new URL(name, source))
    files[name] = createHash('sha256').update(bytes).digest('hex')
    documents[kind] = JSON.parse(bytes.toString('utf8'))
  }

  // The same code that the Fabricator page runs decides whether it can read the documents.
  const fabricator = { blueprints: documents.crafting_blueprints, items: documents.crafting_items }
  const { prepareFabricatorDocuments } = await import(await loadTsModule(ROOT, 'lib/fabricator/fabricator-live-source-cache.ts'))
  const prepared = prepareFabricatorDocuments(payload.p_version, fabricator)
  if (prepared.source.blueprints.length !== payload.p_blueprint_total) throw new PublicError('SCMDB_PREPARE_FABRICATOR_TOTAL_MISMATCH')

  const { bytes, sha256 } = serializeSyncPayload({ catalog: payload, fabricator })
  return {
    content: bytes,
    manifest: {
      version: payload.p_version,
      source: 'https://github.com/KrovaxCode/SCMDB_DATA',
      source_revision: revision,
      source_history: history,
      source_committed_at: new Date(committedAt).toISOString(),
      content_sha256: sha256,
      content_bytes: bytes.length,
      files,
      totals: {
        blueprints: payload.p_blueprint_total,
        blueprints_valid: payload.p_blueprint_valid,
        blueprints_review_required: payload.p_blueprint_review_required,
        rewards: payload.p_reward_total,
        items: prepared.source.items.size,
      },
      ptu: ptuStatus(manifest),
    },
  }
}

export function summary({ version, source_revision, content_sha256, totals, ptu }) {
  return [
    `## LIVE ${version}`,
    '',
    `- Source revision: \`${source_revision}\``,
    `- Content SHA-256: \`${content_sha256}\``,
    `- Blueprints: ${totals.blueprints} (${totals.blueprints_review_required} marked for review), rewards: ${totals.rewards}, items: ${totals.items}`,
    ptu.state === 'PRESENT'
      ? `- PTU: ${ptu.version} exists upstream. It is not part of this publication.`
      : '- PTU: missing upstream. The last known PTU state is stale. LIVE continues.',
    '',
  ].join('\n')
}

async function main() {
  const { values } = parseArgs({ options: {
    'source-dir': { type: 'string' }, revision: { type: 'string' }, 'history-file': { type: 'string' }, 'committed-at': { type: 'string' }, 'out-dir': { type: 'string' },
  } })
  if (!values['source-dir'] || !values['history-file'] || !values['out-dir']) throw new PublicError('USAGE: --source-dir, --revision, --history-file, --committed-at and --out-dir are needed')
  const report = text => process.env.GITHUB_STEP_SUMMARY ? appendFile(process.env.GITHUB_STEP_SUMMARY, `${text}\n`) : undefined
  try {
    const { content, manifest } = await prepareContent({
      sourceDir: values['source-dir'], revision: values.revision,
      history: (await readFile(values['history-file'], 'utf8')).trim().split(/\s+/), committedAt: values['committed-at'],
    })
    await mkdir(values['out-dir'], { recursive: true })
    await writeFile(path.join(values['out-dir'], 'content.json'), content)
    await writeFile(path.join(values['out-dir'], 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    console.log(summary(manifest))
    await report(summary(manifest))
  } catch (error) {
    await report(`## Source refused\n\nNothing was published, every target keeps its last state.\n\nCause: \`${publicMessage(error)}\``)
    throw error
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(publicMessage(error))
    process.exitCode = 1
  })
}
