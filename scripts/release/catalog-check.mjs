#!/usr/bin/env node
// Private comparison of the intended LIVE catalog with the state checked on
// DEVELOP (docs/workflows/PRODUCTION_CHECK.md). Runs locally only: the package
// holds data that never goes into this public repository or its logs (SLP-14).
// No network, no database, no write. It approves nothing and publishes nothing.
//
// node scripts/release/catalog-check.mjs --package <folder of scmdb-publish/prepare.mjs> --expect-version <LIVE version>
//   with at least one of
//   --state <JSON answer of get_scmdb_live_publication_v1 with content> [--target DEVELOP|PRODUCTION]
//   --expect-sha256 <content checksum recorded for DEVELOP>

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { serializeSyncPayload } from '../scmdb-publish/payload-hash.mjs'
import { PublicError, publicMessage } from '../scmdb-publish/public-message.mjs'
import { loadTsModule } from '../sync-scmdb-blueprint-catalog.mjs'

const LIVE = /^\d+\.\d+\.\d+-live\.\d+$/
const need = (ok, text) => { if (!ok) throw new PublicError(`CATALOG_CHECK: ${text}`) }

/** One content with everything it has to agree on; returns its version, checksum and totals. */
export async function readContent(content, label) {
  const { catalog, fabricator } = content ?? {}
  need(catalog && Array.isArray(catalog.p_blueprints) && Array.isArray(catalog.p_rewards), `${label}: no catalog`)
  const version = catalog.p_version
  need(catalog.p_channel === 'LIVE' && LIVE.test(version ?? ''), `${label}: not a LIVE catalog`)
  need(catalog.p_catalog_source_file === `crafting_blueprints-${version}.json` && catalog.p_reward_source_file === `merged-${version}.json`, `${label}: blueprints and rewards come from different versions`)
  for (const kind of ['blueprints', 'items']) {
    need(fabricator?.[kind], `${label}: Fabricator document ${kind} is missing`)
    need(fabricator[kind].version === version, `${label}: Fabricator document ${kind} has another version than the catalog`)
  }

  const guids = new Set(catalog.p_blueprints.map(b => b.source_guid))
  const valid = catalog.p_blueprints.filter(b => b.review_state === 'VALID').length
  const total = catalog.p_blueprints.length
  need(total > 0 && guids.size === total && catalog.p_blueprint_total === total && catalog.p_blueprint_valid === valid
    && catalog.p_blueprint_review_required === total - valid, `${label}: blueprint totals do not fit the rows`)
  need(catalog.p_rewards.length > 0 && catalog.p_reward_total === catalog.p_rewards.length, `${label}: reward total does not fit the rows`)
  need(catalog.p_rewards.every(r => guids.has(r.blueprint_source_guid)), `${label}: a reward names a blueprint that is not in the catalog`)

  // The code of the Fabricator page decides whether it can read the documents.
  const { prepareFabricatorDocuments } = await import(await loadTsModule(new URL('../../', import.meta.url), 'lib/fabricator/fabricator-live-source-cache.ts'))
  const { source } = prepareFabricatorDocuments(version, fabricator)
  need(source.blueprints.length === total && source.blueprints.every(b => guids.has(b.sourceGuid)), `${label}: the Fabricator has other blueprints than the catalog`)
  return {
    version, sha256: serializeSyncPayload(content).sha256,
    totals: { blueprints: total, blueprints_valid: valid, blueprints_review_required: total - valid, rewards: catalog.p_rewards.length, items: source.items.size },
  }
}

export async function checkCatalog({ bytes, manifest, expectVersion, expectSha256, state, target = 'DEVELOP' }) {
  need(LIVE.test(expectVersion ?? ''), '--expect-version must be a LIVE version')
  need(expectSha256 === undefined || /^[0-9a-f]{64}$/.test(expectSha256), '--expect-sha256 is not a checksum')
  need(state !== undefined || expectSha256 !== undefined, 'nothing to compare with: --state or --expect-sha256 is needed')

  const content = JSON.parse(bytes.toString('utf8'))
  const canonical = serializeSyncPayload(content)
  need(manifest?.content_sha256 === canonical.sha256 && canonical.bytes.equals(bytes) && manifest.content_bytes === bytes.length, 'package: content and checksum of the manifest differ')
  const wanted = await readContent(content, 'package')
  need(manifest.version === wanted.version && Object.entries(wanted.totals).every(([key, value]) => manifest.totals?.[key] === value), 'package: the manifest describes another content')
  const files = ['crafting_blueprints', 'crafting_items', 'merged'].map(kind => `${kind}-${wanted.version}.json`)
  need(Object.keys(manifest.files ?? {}).sort().join() === files.join(), 'package: the manifest names files of another version')
  need(wanted.version === expectVersion, 'package: not the intended version')
  need(expectSha256 === undefined || expectSha256 === wanted.sha256, `${target}: the recorded checksum belongs to another content`)

  if (state !== undefined) {
    need(state?.target === target, `state: not read from ${target}`)
    const active = await readContent(state.content, target)
    need(state.version === active.version, `${target}: version and content differ`)
    need(active.version === wanted.version && active.sha256 === wanted.sha256, `${target}: another content is active than in the package`)
  }
  return { ...wanted, sourceRevision: manifest.source_revision, compared: state === undefined ? 'checksum only' : `complete content of ${target}` }
}

async function main() {
  const { values } = parseArgs({ options: {
    package: { type: 'string' }, 'expect-version': { type: 'string' }, 'expect-sha256': { type: 'string' }, state: { type: 'string' }, target: { type: 'string', default: 'DEVELOP' },
  } })
  need(process.env.GITHUB_ACTIONS !== 'true', 'this comparison is private and does not run on GitHub')
  need(values.package && ['DEVELOP', 'PRODUCTION'].includes(values.target), '--package is needed; --target is DEVELOP or PRODUCTION')
  const result = await checkCatalog({
    bytes: await readFile(path.join(values.package, 'content.json')), manifest: JSON.parse(await readFile(path.join(values.package, 'manifest.json'), 'utf8')),
    expectVersion: values['expect-version'], expectSha256: values['expect-sha256'], target: values.target,
    state: values.state === undefined ? undefined : JSON.parse(await readFile(values.state, 'utf8')),
  })
  console.log(JSON.stringify({ result: 'EQUAL', approval: false, ...result }, null, 2))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(publicMessage(error))
    process.exitCode = 1
  })
}
