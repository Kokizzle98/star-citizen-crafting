// Invented source files in the format of the two public sources, a stand-in for the generator and a
// stand-in for the desktop client by the rules of docs/proposed/CATALOG_REFERENCE_V3.md. Neither is
// the real program of the desktop project; samples.mjs can run the real generator on the same files.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { readPin } from '../scripts/scmdb-publish/catalog-generator.mjs'
import { checkContents, checkReference, inputPaths, ROLES, SOURCES } from '../scripts/scmdb-publish/catalog-reference.mjs'
import { canonicalJson } from '../scripts/scmdb-publish/payload-hash.mjs'

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
export const pin = await readPin()
const list = (count, make) => Array.from({ length: count }, (_, i) => make(i + 1))
const guid = (kind, i) => `00000000-0000-4000-8${kind}00-${String(i).padStart(12, '0')}`

/** A few invented blueprints, in the parts of content.json that the built catalog is compared with. */
export function syntheticContent(version, { count = 120, product = i => `Synthetic product ${i}` } = {}) {
  const rows = list(count, i => ({
    guid: guid(0, i), tag: `SYN_BP_${i}`, productName: product(i), productEntityClass: `syn_product_${i}`, gear: 'Synthetic', type: 'Test', subtype: null, manufacturer: 'Synthetic',
    tiers: [{ craftTimeSeconds: 60 + i, slots: [{ name: 'Frame', modifiers: null, options: [{ type: 'resource', resourceName: 'Synthetic ore 1', quantity: i + 0.5, minQuality: 500 }] }] }],
  }))
  return {
    catalog: {
      p_version: version, p_blueprints: rows.map(b => ({ source_guid: b.guid, source_tag: b.tag })),
      p_rewards: rows.slice(0, 2).map(b => ({ blueprint_source_guid: b.guid })),
    },
    fabricator: { blueprints: { version, blueprints: rows }, items: { version, items: [] } },
  }
}

/** All eleven files for this content, as `<source>/<path>` -> text. `edit` changes the documents before. */
export function sourceFiles(content, { edit = () => {} } = {}) {
  const version = content.catalog.p_version
  const rows = content.fabricator.blueprints.blueprints
  const files = {
    'scunpacked/ships.json': list(50, i => ({ ClassName: `SYN_Ship_${i}`, UUID: guid(1, i), Name: `Synthetic ship ${i}`, Manufacturer: { Name: 'Synthetic' }, Career: 'Test', Role: 'Test', Size: 1, Crew: 1, Cargo: 0.5, Length: 20, IsSpaceship: true })),
    'scunpacked/items.json': list(1000, i => ({ reference: guid(2, i), className: `syn_item_${i}`, name: `Synthetic item ${i}`, type: 'Test', subType: null, size: 1, grade: 1, stdItem: {} })),
    'scunpacked/blueprints.json': rows.map(b => ({ UUID: b.guid, Output: { Class: b.productEntityClass, Name: b.productName, Type: 'Test' }, Availability: { Default: false } })),
    'scunpacked/labels.json': { ...Object.fromEntries(list(1000, i => [`Stanton_syn_label_${i}`, `Synthetic text ${i}`])), Stanton_syn_location: 'Synthetic möon' },
    'scunpacked/resources/commodities.json': list(20, i => ({ UUID: guid(3, i), Key: `syn_ore_${i}`, Name: `Synthetic ore ${i}`, Tier: 1, DensityGPerCc: 1.25, CommodityGroups: [] })),
    'scunpacked/resources/resources.json': [{ UUID: guid(4, 1), Key: 'syn_deposit', Name: 'Synthetic deposit', Kind: 'Test', Composition: { Parts: [{ ResourceTypeUUID: guid(3, 1), Name: 'Synthetic ore 1', MinPercentage: 1, MaxPercentage: 2, QualityRange: { EffectiveMin: 1, EffectiveMax: 2 } }] } }],
    'scunpacked/resources/locations.json': [{ Provider: { Name: 'Synthetic place' }, Locations: [{ Name: 'Synthetic möon', System: 'Synthetic', Type: 'Moon' }], Groups: [{ GroupName: 'Synthetic group', Deposits: [{ ResourceUUID: guid(4, 1) }] }] }],
    'scunpacked/resources/commodity_trade_locations.json': [{ CommodityUUID: guid(3, 1), SoldAt: [{ TradeLocationDisplayName: 'Synthetic shop' }] }],
    'scmdb/data/latest.json': { generated_at: '2027-01-01T00:00:00Z', channels: { live: { version, files: { crafting_blueprints: `crafting_blueprints-${version}.json`, merged: `merged-${version}.json` } } } },
    [`scmdb/data/crafting_blueprints-${version}.json`]: structuredClone(content.fabricator.blueprints),
    [`scmdb/data/merged-${version}.json`]: {
      contracts: [{ title: 'Synthetic contract', contractorName: 'Synthetic', missionType: 'Test', category: null, systems: [], illegal: false, blueprintRewards: [{ blueprintPool: 'syn_pool', poolName: 'Synthetic pool', chance: 1 }] }],
      blueprintPools: { syn_pool: { name: 'Synthetic pool', blueprints: [...new Set(content.catalog.p_rewards.map(r => r.blueprint_source_guid))].map(g => ({ blueprintRecord: g })) } },
    },
  }
  edit(files)
  return Object.fromEntries(Object.entries(files).map(([name, value]) => [name, JSON.stringify(value)]))
}

export const label = text => files => { files['scunpacked/labels.json'].Stanton_syn_location = text }

/** One commit in a local repository that stands for a public source. The same calls give the same revision. */
export async function commit(repository, source, files, message, date) {
  const git = (...args) => execFileSync('git', ['-C', repository, '-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args],
    { env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8').trim()
  await mkdir(repository, { recursive: true })
  git('init', '--quiet', '--initial-branch=main')
  for (const [name, text] of Object.entries(files)) {
    if (!name.startsWith(`${source}/`)) continue
    const place = path.join(repository, name.slice(source.length + 1))
    await mkdir(path.dirname(place), { recursive: true })
    await writeFile(place, text)
  }
  git('add', '--all')
  git('commit', '--quiet', '--allow-empty', '-m', message)
  return git('rev-parse', 'HEAD')
}

/** The folder of collectInput, without Git. `commits`: per source { sha, message, date }. */
export async function writeInput(dir, version, files, commits) {
  const dateien = []
  for (const input of inputPaths(version)) {
    const name = `${input.source}/${input.path}`
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await writeFile(path.join(dir, name), files[name])
    dateien.push({ pfad: name, sha256: sha256(files[name]), size: Buffer.byteLength(files[name]), url: `https://raw.githubusercontent.com/${SOURCES[input.source]}/${commits[input.source].sha}/${input.path}` })
  }
  const origin = source => ({ repo: SOURCES[source], sha: commits[source].sha, commit_message: commits[source].message, commit_datum: commits[source].date, beleg: `https://api.github.com/repos/${SOURCES[source]}/commits/${commits[source].sha}` })
  const latest = JSON.parse(files['scmdb/data/latest.json'])
  const repos = { scunpacked: origin('scunpacked'), scmdb: { ...origin('scmdb'), latest_live_version: latest.channels.live.version, latest_generated_at: latest.generated_at } }
  await writeFile(path.join(dir, 'scunpacked', 'MANIFEST.json'), JSON.stringify({ commit: repos.scunpacked.sha, commit_message: repos.scunpacked.commit_message, quelle: repos.scunpacked.beleg }))
  await writeFile(path.join(dir, 'EINGANG.json'), JSON.stringify({ schema: 1, ziel_build: version, abgerufen_utc: new Date().toISOString(), repos, dateien }))
}

/** Three documents in the format of the generator, with its proof. Like the real one it reads only the input folder. */
export async function standInGenerator({ input, output, edit = () => {} }) {
  const raw = await readFile(path.join(input, 'EINGANG.json'))
  const meta = JSON.parse(raw)
  const version = meta.ziel_build
  const json = async name => JSON.parse(await readFile(path.join(input, name), 'utf8'))
  const merged = await json(`scmdb/data/merged-${version}.json`)
  const rewarded = new Set(Object.values(merged.blueprintPools).flatMap(p => p.blueprints.map(b => b.blueprintRecord)))
  const { abgerufen_utc: loaded, ...origin } = { ziel_build: version, abgerufen_utc: meta.abgerufen_utc, ...meta.repos }
  const common = { generated_at: new Date().toISOString(), generator: 'stand-in', herkunft: { ...origin, abgerufen_utc: loaded } }
  const documents = {
    blueprints: {
      ...common, game_version: version, contracts: merged.contracts.map(c => ({ title: c.title })),
      blueprints: (await json(`scmdb/data/crafting_blueprints-${version}.json`)).blueprints.map(b => ({
        id: b.guid, tag: b.tag, name: b.productName, craft_s: b.tiers[0]?.craftTimeSeconds,
        slots: (b.tiers[0]?.slots ?? []).map(s => ({ name: s.name, options: (s.options ?? []).map(o => ({ kind: o.type, name: o.resourceName || o.itemName, qty: o.quantity, min_q: o.minQuality })) })),
        sources: rewarded.has(b.guid) ? [[0, 1]] : [],
      })),
    },
    catalog: {
      ...common, game_version: version,
      ships: Object.fromEntries((await json('scunpacked/ships.json')).map(s => [s.ClassName, { name: s.Name }])),
      items: Object.fromEntries((await json('scunpacked/items.json')).map(i => [i.reference, { name: i.name }])),
      commodities: Object.fromEntries((await json('scunpacked/resources/commodities.json')).map((c, i) => [c.UUID, { name: c.Name, mined_at: i ? [] : [[0]], sold_at: [] }])),
      places: await json('scunpacked/resources/locations.json'), deposits: {},
    },
    location_names: { ...common, build: version, names: Object.fromEntries(Object.entries(await json('scunpacked/labels.json')).filter(([k]) => k.startsWith('Stanton'))) },
  }
  edit(documents)
  await mkdir(output, { recursive: true })
  const dateien = {}
  for (const role of ROLES) {
    const { generated_at, herkunft: { abgerufen_utc, ...kept }, ...data } = documents[role]
    const bytes = JSON.stringify(documents[role])
    dateien[`${role}_${version}.json`] = { sha256: sha256(bytes), nutzdaten_sha256: sha256(canonicalJson({ ...data, herkunft: kept })), size: Buffer.byteLength(bytes) }
    await writeFile(path.join(output, `${role}_${version}.json`), bytes)
  }
  await writeFile(path.join(output, 'BUILD_NACHWEIS.json'), JSON.stringify({ schema: 1, ziel_build: version, eingang_sha256: sha256(raw), generatoren: pin.files, dateien }))
}

/**
 * The rules for a client, each as one line: it starts with what it has, takes a new reference only
 * complete and checked, and keeps what it has after every failure. `profile` is what lies on the disk:
 * one state per environment, and `keep` built catalogs, the active one and the newest others.
 * The real client keeps two per environment.
 */
export function simulatedClient({ environment, url, raw, api, generator = standInGenerator, keep = 2, versions = [pin.generator_version], profile = { environments: {}, built: new Map() } }) {
  const load = async (client, address, limit) => {
    client.loaded.push(address)
    const response = await client.fetch(address, { redirect: 'error' })
    const bytes = Buffer.from(await response.arrayBuffer())
    if (response.status !== 200 || bytes.length > limit) throw new Error('SOURCE')
    return bytes
  }
  const build = async (client, reference) => {
    const work = await mkdtemp(path.join(tmpdir(), 'catalog-client-'))
    try {
      const commits = {}
      for (const [source, { repo, revision }] of Object.entries(reference.sources)) {
        const { sha, commit: c } = JSON.parse(await load(client, `${api}/repos/${repo}/commits/${revision}`, 1024 * 1024))
        if (sha !== revision) throw new Error('REVISION')
        commits[source] = { sha, message: c.message, date: c.committer.date }
      }
      if (/(\d+\.\d+\.\d+)-(LIVE|PTU|EPTU|HOTFIX)\.(\d+)/i.exec(commits.scunpacked.message)?.[0].toLowerCase() !== reference.game_version) throw new Error('BUILD')
      const files = {}
      for (const input of reference.inputs) {
        const { repo, revision } = reference.sources[input.source]
        const bytes = await load(client, `${raw}/${repo}/${revision}/${input.path}`, input.bytes)
        if (bytes.length !== input.bytes || sha256(bytes) !== input.sha256) throw new Error('INPUT')
        files[`${input.source}/${input.path}`] = bytes
      }
      if (JSON.parse(files['scmdb/data/latest.json']).channels.live.version !== reference.game_version) throw new Error('BUILD')
      await writeInput(path.join(work, 'input'), reference.game_version, files, commits)
      await generator({ work, input: path.join(work, 'input'), output: path.join(work, 'output') })
      const proof = JSON.parse(await readFile(path.join(work, 'output', 'BUILD_NACHWEIS.json'), 'utf8'))
      if (!ROLES.every(role => proof.dateien[`${role}_${reference.game_version}.json`].nutzdaten_sha256 === reference.outputs[role])) throw new Error('OUTPUT')
      const documents = Object.fromEntries(await Promise.all(ROLES.map(async role => [role, JSON.parse(await readFile(path.join(work, 'output', `${role}_${reference.game_version}.json`), 'utf8'))])))
      checkContents(documents)
      return documents
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  }
  const client = {
    loaded: [], profile, fetch: (...args) => globalThis.fetch(...args), get state() { return profile.environments[environment] ?? null },
    async update({ ask = client.fetch } = {}) {
      const before = client.state
      try {
        const response = await ask(url, { headers: before ? { 'if-none-match': before.etag } : {}, redirect: 'error' })
        if (response.status === 304) return 'UNCHANGED'
        if (response.status !== 200 || !response.headers.get('content-type')?.startsWith('application/json')) return 'KEPT'
        const answer = await response.json()
        const { environment: target, catalog_revision: revision, activation_seq: sequence, ...reference } = answer
        checkReference(reference)
        if (target !== environment || !/^cat1_[0-9a-f]{32}$/.test(revision) || !Number.isSafeInteger(sequence) || sequence < 1) return 'KEPT'
        if (!versions.includes(reference.generator_version)) return 'KEPT'
        if (before && sequence === before.sequence && isDeepStrictEqual(answer, before.answer)) return 'UNCHANGED'
        if (before && sequence <= before.sequence) return 'KEPT'
        // Everything that decides the built files: never release_id alone.
        const key = canonicalJson(reference)
        if (!profile.built.has(key)) profile.built.set(key, await build(client, reference))
        profile.environments[environment] = { answer, reference, revision, sequence, etag: response.headers.get('etag'), documents: profile.built.get(key) }
        // Map keeps its order: the active one moves to the end, the oldest go.
        const documents = profile.built.get(key)
        profile.built.delete(key)
        profile.built.set(key, documents)
        for (const old of [...profile.built.keys()].slice(0, -keep)) profile.built.delete(old)
        return 'TAKEN'
      } catch {
        return 'KEPT'
      }
    },
  }
  return client
}
