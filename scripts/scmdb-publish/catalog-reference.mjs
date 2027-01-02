#!/usr/bin/env node
// The reference that lets the desktop build the catalog of one LIVE content itself
// (docs/proposed/CATALOG_REFERENCE_V3.md): source revisions, and the size and checksum
// of every file that goes in and comes out. No game data, no database, no secret, no
// installed package.
//
// node scripts/scmdb-publish/catalog-reference.mjs --dir <folder of prepare.mjs>
//   --work <folder of catalog-generator.mjs> --scunpacked-history-file <git rev-list HEAD>
//   Writes reference.json into --dir. The built files stay in --work and go nowhere.

import { createHash } from 'node:crypto'
import { appendFile, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { canonicalJson, serializeSyncPayload } from './payload-hash.mjs'
import { PublicError, publicMessage, publicVersion } from './public-message.mjs'

export const SCHEMA_VERSION = 3
export const ROLES = ['blueprints', 'catalog', 'location_names']
export const SOURCES = { scunpacked: 'StarCitizenWiki/scunpacked-data', scmdb: 'KrovaxCode/SCMDB_DATA' }
export const MAX_FILE_BYTES = 128 * 1024 * 1024
export const LIVE_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}-live\.\d{1,18}$/
/** What only says when and how a file was made. It is no change of the data. */
const ORIGIN_FIELDS = ['generated_at', 'generator', 'herkunft', 'license_note', 'rechte_hinweis', 'source', 'sources']
const HASH = /^[0-9a-f]{64}$/
const REVISION = /^[0-9a-f]{40}$/
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const keysOf = value => value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).sort().join() : null

const fail = (code, detail) => { throw new PublicError(detail ? `${code}: ${detail}` : code) }

/** The only files anybody may load for this version, in the order of the contract. */
export const inputPaths = version => [
  ...['ships', 'items', 'blueprints', 'labels', 'resources/commodities', 'resources/resources', 'resources/locations', 'resources/commodity_trade_locations']
    .map(name => ({ source: 'scunpacked', path: `${name}.json` })),
  ...['latest', `crafting_blueprints-${version}`, `merged-${version}`].map(name => ({ source: 'scmdb', path: `data/${name}.json` })),
]

/** Refuses anything that is not exactly the part of a reference that Web builds. Returns it. */
export function checkReference(r) {
  const invalid = detail => fail('CATALOG_REFERENCE_INVALID', detail)
  if (keysOf(r) !== 'channel,content_sha256,game_version,generator_version,inputs,outputs,release_id,schema_version,sources') invalid('fields')
  if (r.schema_version !== SCHEMA_VERSION) invalid('schema_version')
  if (r.channel !== 'LIVE' || !LIVE_VERSION.test(r.game_version)) invalid('channel or game_version')
  if (!/^rel1_[0-9a-f]{64}$/.test(r.release_id) || !HASH.test(r.content_sha256)) invalid('release_id or content_sha256')
  if (!/^catalog-local-v[1-9]\d{0,3}$/.test(r.generator_version)) invalid('generator_version')
  if (keysOf(r.sources) !== 'scmdb,scunpacked' || !Object.entries(SOURCES).every(([name, repo]) => keysOf(r.sources[name]) === 'repo,revision'
    && r.sources[name].repo === repo && REVISION.test(r.sources[name].revision))) invalid('sources')
  const paths = inputPaths(r.game_version)
  if (!Array.isArray(r.inputs) || r.inputs.length !== paths.length || !paths.every((p, i) => keysOf(r.inputs[i]) === 'bytes,path,sha256,source'
    && r.inputs[i].source === p.source && r.inputs[i].path === p.path
    && Number.isSafeInteger(r.inputs[i].bytes) && r.inputs[i].bytes > 0 && r.inputs[i].bytes <= MAX_FILE_BYTES && HASH.test(r.inputs[i].sha256))) invalid('inputs')
  if (keysOf(r.outputs) !== ROLES.join() || !ROLES.every(role => HASH.test(r.outputs[role]))) invalid('outputs')
  return r
}

/** SHA-256 of the data alone: the same after a second build of the same data. */
export function dataSha256(document) {
  return serializeSyncPayload(Object.fromEntries(Object.entries(document).filter(([key]) => !ORIGIN_FIELDS.includes(key)))).sha256
}

/**
 * Names the data of Web and of all three files, not where they came from. So it stays the same when only a
 * source revision or the generator format changes, and nobody may cache by it alone. The 1 belongs to `rel1_`.
 */
export function releaseId(contentSha256, documents) {
  return `rel1_${sha256(canonicalJson({ schema: 1, content: contentSha256, ...Object.fromEntries(ROLES.map(role => [role, dataSha256(documents[role])])) }))}`
}

// ---------------------------------------------------------------------------
// The same facts on both sides
// ---------------------------------------------------------------------------

const empty = value => value ?? null

/** Blueprints, tags, recipes and the existence of a reward, compared with the content that Web activates. */
export function compareWithContent(documents, content) {
  const differs = (what, n = 1) => { if (n) fail('CATALOG_REFERENCE_DIFFERS_FROM_WEB', `${what}, ${n}`) }
  const { p_version: version, p_blueprints: rows, p_rewards: rewards } = content.catalog
  const { blueprints, catalog, location_names: names } = documents
  if (blueprints.game_version !== version || catalog.game_version !== version || names.build !== version) differs('game version')
  const own = new Map(blueprints.blueprints.map(b => [b.id, b]))
  const web = new Map(rows.map(b => [b.source_guid, b]))
  const source = new Map(content.fabricator.blueprints.blueprints.map(b => [b.guid, b]))
  differs('duplicate blueprints', blueprints.blueprints.length - own.size)
  differs('blueprints', [...own.keys()].filter(g => !web.has(g)).length + [...web.keys()].filter(g => !own.has(g)).length)
  differs('tags', rows.filter(b => own.get(b.source_guid).tag !== b.source_tag).length)
  const rewarded = new Set(rewards.map(r => r.blueprint_source_guid))
  differs('rewards', [...own.values()].filter(b => (b.sources.length > 0) !== rewarded.has(b.id)
    || b.sources.some(([contract]) => !blueprints.contracts[contract])).length)
  differs('recipes', [...own.values()].filter(b => {
    const tier = source.get(b.id)?.tiers?.[0]
    const expected = (tier?.slots ?? []).map(s => ({ name: empty(s.name), options: (s.options ?? []).map(o => [empty(o.type), empty(o.resourceName || o.itemName), empty(o.quantity), empty(o.minQuality)]) }))
    const actual = b.slots.map(s => ({ name: empty(s.name), options: s.options.map(o => [empty(o.kind), empty(o.name), empty(o.qty), empty(o.min_q)]) }))
    return empty(b.craft_s) !== empty(tier?.craftTimeSeconds) || !isDeepStrictEqual(actual, expected)
  }).length)
}

/** What the desktop demands before it uses a built catalog. The same limits here, so that Web never activates what every client refuses. */
export const MINIMUM = { blueprints: 100, ships: 1, items: 20, commodities: 1, location_names: 100 }
export function checkContents({ blueprints, catalog, location_names: names }) {
  const invalid = detail => fail('CATALOG_REFERENCE_CONTENTS_INVALID', detail)
  const size = value => Object.keys(value ?? {}).length
  const count = { blueprints: blueprints.blueprints.length, ships: size(catalog.ships), items: size(catalog.items), commodities: size(catalog.commodities), location_names: size(names.names) }
  for (const [what, least] of Object.entries(MINIMUM)) if (count[what] < least) invalid(`${what}, ${count[what]} of at least ${least}`)
  const ids = blueprints.blueprints.map(b => b.id)
  if (new Set(ids).size !== ids.length || ids.some(id => !id)) invalid('blueprint ids')
  const places = catalog.places?.length ?? 0
  for (const c of Object.values(catalog.commodities)) {
    if ((c.mined_at ?? []).some(e => !Number.isInteger(e?.[0]) || e[0] < 0 || e[0] >= places)) invalid('mined_at')
    if ((c.sold_at ?? []).some(s => typeof s !== 'string' || !s)) invalid('sold_at')
  }
  if (Object.values(catalog.deposits ?? {}).some(d => (d.parts ?? []).some(p => !Object.hasOwn(catalog.commodities, p.id)))) invalid('deposits')
}

// ---------------------------------------------------------------------------
// From a private build to the reference
// ---------------------------------------------------------------------------

/** The output of the generator: three files of one version, as its own proof says. */
async function readGeneratorOutput(dir, { version, pin, input }) {
  const names = Object.fromEntries(ROLES.map(role => [role, `${role}_${version}.json`]))
  const invalid = detail => fail('CATALOG_GENERATOR_OUTPUT_INVALID', detail)
  const found = (await readdir(dir)).sort()
  if (!isDeepStrictEqual(found, [...Object.values(names), 'BUILD_NACHWEIS.json'].sort())) invalid('files')
  const proof = JSON.parse(await readFile(path.join(dir, 'BUILD_NACHWEIS.json'), 'utf8'))
  if (proof.schema !== 1 || proof.ziel_build !== version || proof.eingang_sha256 !== sha256(input)) invalid('proof')
  if (!isDeepStrictEqual(proof.generatoren, pin.files)) fail('CATALOG_GENERATOR_CHANGED')
  const documents = {}
  const outputs = {}
  for (const role of ROLES) {
    const bytes = await readFile(path.join(dir, names[role]))
    const said = proof.dateien?.[names[role]]
    if (said?.size !== bytes.length || said.sha256 !== sha256(bytes) || !HASH.test(said.nutzdaten_sha256)) invalid(`${role} is not the file of the proof`)
    documents[role] = JSON.parse(bytes.toString('utf8'))
    // Taken from the pinned generator: its way to write numbers belongs to the checksum.
    outputs[role] = said.nutzdaten_sha256
  }
  return { documents, outputs }
}

/** The files the build has really read, read again. */
async function readInput(dir, { meta, manifest }) {
  const invalid = detail => fail('CATALOG_GENERATOR_INPUT_INVALID', detail)
  if (meta.schema !== 1 || meta.ziel_build !== manifest.version || keysOf(meta.repos) !== 'scmdb,scunpacked') invalid('build')
  const sources = Object.fromEntries(Object.entries(SOURCES).map(([name, repo]) => {
    if (meta.repos[name].repo !== repo || !REVISION.test(meta.repos[name].sha)) invalid(name)
    return [name, { repo, revision: meta.repos[name].sha }]
  }))
  const paths = inputPaths(manifest.version)
  if (meta.dateien?.length !== paths.length) invalid('files')
  const inputs = []
  for (const input of paths) {
    const bytes = await readFile(path.join(dir, input.source, input.path)).catch(() => invalid(input.path))
    const entry = { ...input, bytes: bytes.length, sha256: sha256(bytes) }
    const said = meta.dateien.find(d => d.pfad === `${input.source}/${input.path}`)
    if (said?.sha256 !== entry.sha256 || said.size !== entry.bytes) invalid(input.path)
    // The same bytes that the content of Web was made from.
    if (input.source === 'scmdb' && input.path !== 'data/latest.json' && manifest.files[path.basename(input.path)] !== entry.sha256) {
      fail('CATALOG_REFERENCE_DIFFERS_FROM_WEB', input.path)
    }
    inputs.push(entry)
  }
  return { sources, inputs }
}

/** `content` and `manifest` are those of prepare.mjs, `work` is the folder of catalog-generator.mjs. */
export async function buildReference({ content, manifest, pin, work, input = path.join(work, 'input'), output = path.join(work, 'output') }) {
  if (sha256(content) !== manifest.content_sha256) fail('CATALOG_REFERENCE_CONTENT_MISMATCH')
  const raw = await readFile(path.join(input, 'EINGANG.json'))
  const { sources, inputs } = await readInput(input, { meta: JSON.parse(raw), manifest })
  if (!manifest.source_history.includes(sources.scmdb.revision)) fail('CATALOG_REFERENCE_SOURCE_INVALID', 'scmdb')
  const { documents, outputs } = await readGeneratorOutput(output, { version: manifest.version, pin, input: raw })
  compareWithContent(documents, JSON.parse(content))
  checkContents(documents)
  return checkReference({
    schema_version: SCHEMA_VERSION, channel: 'LIVE', game_version: manifest.version, release_id: releaseId(manifest.content_sha256, documents),
    content_sha256: manifest.content_sha256, generator_version: pin.generator_version, sources, inputs, outputs,
  })
}

async function main() {
  const { values: v } = parseArgs({ options: Object.fromEntries(['dir', 'work', 'scunpacked-history-file'].map(name => [name, { type: 'string' }])) })
  if (!v.dir || !v.work || !v['scunpacked-history-file']) fail('USAGE', 'see the head of this file')
  const json = async file => JSON.parse(await readFile(file, 'utf8'))
  const reference = await buildReference({
    content: await readFile(path.join(v.dir, 'content.json')), manifest: await json(path.join(v.dir, 'manifest.json')),
    pin: await json(new URL('catalog-generator.json', import.meta.url)), work: v.work,
  })
  const history = (await readFile(v['scunpacked-history-file'], 'utf8')).trim().split(/\s+/)
  if (!history.every(h => REVISION.test(h)) || !history.includes(reference.sources.scunpacked.revision)) fail('CATALOG_REFERENCE_SOURCE_INVALID', 'scunpacked')
  await writeFile(path.join(v.dir, 'reference.json'), JSON.stringify({ reference, catalog_source_history: history }))
  const line = `Catalog reference ${reference.release_id} for ${publicVersion(reference.game_version)}, SCMDB_DATA ${reference.sources.scmdb.revision}, scunpacked-data ${reference.sources.scunpacked.revision}`
  console.log(line)
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `- ${line}\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(async error => {
    console.error(publicMessage(error))
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `## Catalog reference refused\n\nCause: \`${publicMessage(error)}\`\n`)
    process.exitCode = 1
  })
}
