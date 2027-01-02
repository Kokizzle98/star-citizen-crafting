#!/usr/bin/env node
// Writes the synthetic samples for serve.mjs: invented source files, references and steps with the
// expected result. Everything goes through the code of the real run. The same input gives the same bytes.
//
// node tests/integration/catalog-reference/samples.mjs <new folder> [--tool <folder with the pinned generator>]
//   With --tool the check values of the results come from the real generator, so that the real client can
//   build them. Without it they come from the stand-in and fit only the simulated client.

import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { collectInput, runGenerator } from '../../../scripts/scmdb-publish/catalog-generator.mjs'
import { buildReference, inputPaths, SOURCES } from '../../../scripts/scmdb-publish/catalog-reference.mjs'
import { serializeSyncPayload } from '../../../scripts/scmdb-publish/payload-hash.mjs'
import { commit, label, pin, sha256, sourceFiles, standInGenerator, syntheticContent } from '../../catalog-reference-fixture.mjs'

const A = '900.0.0-live.9000001'
const B = '900.1.0-live.9000002'

export async function writeSamples(dir, { tool } = {}) {
  const work = await mkdtemp(path.join(tmpdir(), 'catalog-samples-'))
  const clones = { scmdb: path.join(work, 'scmdb'), scunpacked: path.join(work, 'scunpacked') }
  const generator = tool ? options => runGenerator({ tool, pin, ...options }) : standInGenerator
  let n = 0
  /** One state of both public sources, read and built like in the run. */
  const state = async (content, { edit, message } = {}) => {
    const version = content.catalog.p_version
    const files = sourceFiles(content, { edit })
    const date = new Date(Date.UTC(2027, 0, 1) + ++n * 3600_000).toISOString()
    for (const source of ['scunpacked', 'scmdb']) {
      await commit(clones[source], source, files, source === 'scmdb' ? `sync: ${date}` : message ?? version.replace('live', 'LIVE'), date)
    }
    // A later commit that changes no file of this build must not change the named revision.
    for (const source of ['scunpacked', 'scmdb']) await commit(clones[source], source, { [`${source}/note.txt`]: `${n}` }, '900.9.0-PTU.1', date)
    const place = path.join(work, `state-${n}`)
    await collectInput({ ...clones, version, out: path.join(place, 'input') })
    await generator({ work: place, input: path.join(place, 'input'), output: path.join(place, 'output') })
    const { bytes, sha256: content_sha256 } = serializeSyncPayload(content)
    const reference = await buildReference({ content: bytes, pin, work: place, manifest: {
      version, content_sha256, source_history: git('scmdb', 'rev-list', 'HEAD').toString().trim().split('\n'),
      files: Object.fromEntries(Object.entries(files).map(([name, text]) => [path.basename(name), sha256(text)])) } })
    for (const source of Object.keys(SOURCES)) await provide(source, reference.sources[source].revision, version)
    return reference
  }
  const git = (source, ...args) => execFileSync('git', ['-C', clones[source], ...args], { maxBuffer: 64 * 1024 * 1024 })
  /** What the two public addresses answer for one revision. */
  const provide = async (source, revision, version) => {
    for (const input of inputPaths(version).filter(i => i.source === source)) {
      const place = path.join(dir, 'raw', SOURCES[source], revision, input.path)
      await mkdir(path.dirname(place), { recursive: true })
      await writeFile(place, git(source, 'cat-file', 'blob', `${revision}:${input.path}`))
    }
    const place = path.join(dir, 'commits', SOURCES[source], `${revision}.json`)
    await mkdir(path.dirname(place), { recursive: true })
    const date = new Date(Number(git(source, 'log', '-1', '--format=%ct', revision)) * 1000).toISOString().replace('.000Z', 'Z')
    await writeFile(place, JSON.stringify({ sha: revision, commit: { message: git(source, 'log', '-1', '--format=%B', revision).toString('utf8').trim(), committer: { date } } }))
  }
  try {
    await mkdir(path.join(dir, 'references'), { recursive: true })
    const first = await state(syntheticContent(A))
    const corrected = await state(syntheticContent(A), { edit: label('Synthetic möon, corrected') })
    // Two blueprints more; the first one is gone.
    const content = syntheticContent(B, { count: 122 })
    content.catalog.p_blueprints.shift()
    content.catalog.p_rewards.shift()
    content.fabricator.blueprints.blueprints.shift()
    const newer = await state(content)
    const answer = (reference, activation_seq, revision, change = {}) =>
      ({ ...reference, environment: 'DEVELOP', catalog_revision: `cat1_${String(revision).repeat(32)}`, activation_seq, ...change })
    const steps = []
    // What has to be active after a step, also when the client calls an unchanged set something else.
    let active = null
    const identity = d => ({ game_version: d.game_version, activation_seq: d.activation_seq, catalog_revision: d.catalog_revision, release_id: d.release_id, sources: d.sources, outputs: d.outputs })
    const add = async (list, prefix, name, expected, document, more = {}) => {
      const file = document && `references/${prefix}${name}.json`
      if (document) await writeFile(path.join(dir, file), JSON.stringify(document))
      if (expected === 'TAKEN') active = identity(document)
      list.push({ name, expected, ...(file && { reference: file }), ...more, active })
    }
    const step = (...args) => add(steps, '', ...args)
    await step('first', 'TAKEN', answer(first, 1000, 1), { loads: 'all', note: '120 blueprints. Loads eleven files and the two commits.' })
    await step('same', 'UNCHANGED', answer(first, 1000, 1), { loads: 'none', note: '304 for the ETag of step first.' })
    await step('again', 'TAKEN', answer(first, 1001, 1), { loads: 'none', note: 'A new activation of exactly the same reference: only the number is stored. A client may call it unchanged, as long as `active` fits.' })
    await step('correction', 'TAKEN', answer(corrected, 1002, 1), { loads: 'changed', note: 'Same game_version and catalog_revision, new revision of scunpacked: one name corrected. Files with a known checksum need not be loaded again.' })
    await step('newer', 'TAKEN', answer(newer, 1003, 2), { loads: 'changed', note: 'New build: two blueprints more, one gone.' })
    await step('stale', 'KEPT', answer(first, 1000, 1), { loads: 'none', note: 'An old cached answer: lower activation_seq.' })
    await step('contradiction', 'KEPT', answer(first, 1003, 2), { loads: 'none', note: 'The known activation_seq with another reference.' })
    await step('hotfix', 'UNCHANGED', answer(newer, 1003, 2), { loads: 'none', note: 'HOTFIX asks the same address and uses the LIVE catalog.' })
    await step('unavailable', 'KEPT', null, { answer: 503, loads: 'none', note: '503 with CATALOG_NOT_AVAILABLE.' })
    await step('sign-in-page', 'KEPT', null, { answer: 'html', loads: 'none', note: '200 with an HTML page, like a sign-in in front of the address.' })
    // All of these offer a later state that must not be taken. A reference that Web has not announced before.
    const offer = await state(syntheticContent(A), { edit: label('Synthetic möon, never taken') })
    for (const [kind, note] of Object.entries({ missing: 'One source file answers 404.', changed: 'One source file has the right size and a wrong checksum.', cut: 'The connection ends within one file.',
      refused: '403 for the commit, as GitHub answers above its limit without a sign-in.' })) {
      await step(`source-${kind}`, 'KEPT', answer(offer, 1004, 3), { fault: { kind, path: kind === 'refused' ? 'commit' : 'labels.json' }, note })
    }
    await step('result-differs', 'KEPT', answer({ ...offer, outputs: { ...offer.outputs, catalog: '0'.repeat(64) } }, 1004, 3), { note: 'All sources are right, but the built catalog has another check value than Web.' })
    // The sources themselves contradict the build, although every size and checksum is right.
    const ptu = structuredClone(offer)
    ptu.sources.scunpacked.revision = await commit(clones.scunpacked, 'scunpacked', { 'scunpacked/note.txt': 'ptu' }, '900.0.1-PTU.9000009', '2027-01-03T00:00:00Z')
    await provide('scunpacked', ptu.sources.scunpacked.revision, A)
    await step('source-other-build', 'KEPT', answer(ptu, 1004, 3), { note: 'The commit of scunpacked names a PTU build.' })
    const input = (i, change) => ({ inputs: offer.inputs.map((e, k) => k === i ? { ...e, ...change } : e) })
    for (const [name, [change, note]] of Object.entries({
      'schema-unknown': [{ schema_version: 4 }, 'A later form of this answer.'],
      'generator-unknown': [{ generator_version: 'catalog-local-v9' }, 'Needs a newer app. The app keeps its catalog and may say so; it never loads a generator.'],
      'wrong-environment': [{ environment: 'PRODUCTION' }, 'The answer of the other environment.'],
      'wrong-channel': [{ channel: 'PTU' }, 'PTU is never a part of this.'],
      'field-unknown': [{ files: {} }, 'A field that the contract does not know.'],
      'repo-foreign': [{ sources: { ...offer.sources, scmdb: { ...offer.sources.scmdb, repo: 'someone/else' } } }, 'Both repositories are fixed in the client.'],
      'revision-branch': [{ sources: { ...offer.sources, scmdb: { ...offer.sources.scmdb, revision: 'main' } } }, 'A branch instead of a commit.'],
      'path-outside': [input(3, { path: '../labels.json' }), 'Only the eleven known paths.'],
      'path-foreign': [input(3, { path: 'https://example.invalid/labels.json' }), 'Never a free address.'],
      'input-missing': [{ inputs: offer.inputs.slice(1) }, 'Ten of eleven files.'],
      'too-large': [input(3, { bytes: 129 * 1024 * 1024 }), 'Above 128 MiB for one file.'],
      'build-differs': [{ game_version: B }, 'game_version does not fit the paths.'],
    })) await step(name, 'KEPT', answer(offer, 1004, 3, change), { loads: 'none', note: `${note} Refused before the first load.` })
    await step('way-back', 'TAKEN', answer(first, 1005, 4), { loads: 'missing', note: 'Older build with a higher activation_seq: decided by Web. A client that keeps two built catalogs has dropped this one here and may load what is missing. `active` counts. The sequence way-back-kept shows the case without a load.' })
    // The other environment names the same reference; only what the environment adds differs.
    await writeFile(path.join(dir, 'references/production.json'), JSON.stringify(answer(first, 7, 5, { environment: 'PRODUCTION' })))
    // Each starts with an empty profile.
    const sequences = []
    const sequence = async (name, list) => {
      const q = { name, steps: [] }
      for (const args of list) await add(q.steps, `${name}.`, ...args)
      sequences.push(q)
    }
    await sequence('way-back-kept', [
      ['first', 'TAKEN', answer(first, 1000, 1), { loads: 'all' }],
      ['newer', 'TAKEN', answer(newer, 1001, 2), { loads: 'changed' }],
      ['way-back', 'TAKEN', answer(first, 1002, 3), { loads: 'none', note: 'The catalog of step first is still on the disk, so no source is asked.' }],
    ])
    const inFirst = (i, change) => ({ inputs: first.inputs.map((e, k) => k === i ? { ...e, ...change } : e) })
    const known = 'The known number, release_id and catalog_revision with another content. Also after a new start of the app.'
    const form = 'Not exactly the form of the contract. Refused before the first load.'
    for (const [name, document, note] of [
      ['number-reused', answer({ ...corrected, release_id: first.release_id }, 1000, 1), known],
      ['content-reused', answer(first, 1000, 1, { content_sha256: '0'.repeat(64) }), known],
      ['source-field-unknown', answer(first, 1001, 1, { sources: { ...first.sources, scmdb: { ...first.sources.scmdb, url: 'x' } } }), form],
      ['input-field-unknown', answer(first, 1001, 1, inFirst(3, { url: 'x' })), form],
      ['inputs-reordered', answer(first, 1001, 1, { inputs: first.inputs.toReversed() }), form],
      ['revision-format', answer(first, 1001, 1, { catalog_revision: 'synthetic' }), form],
    ]) await sequence(name, [
      ['first', 'TAKEN', answer(first, 1000, 1), { loads: 'all' }],
      ['wrong', 'KEPT', document, { loads: 'none', note }],
      ['right', 'TAKEN', answer(first, 1002, 1), { loads: 'none', note: 'The same content in the right form with a higher number. A client may call it unchanged, as long as `active` fits.' }],
    ])
    await writeFile(path.join(dir, 'sequences.json'), `${JSON.stringify(sequences, null, 2)}\n`)
    await writeFile(path.join(dir, 'steps.json'), `${JSON.stringify(steps, null, 2)}\n`)
    return steps
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values, positionals: [dir] } = parseArgs({ allowPositionals: true, options: { tool: { type: 'string' } } })
  if (!dir) throw new Error('USAGE: samples.mjs <new folder> [--tool <folder>]')
  console.log((await writeSamples(dir, values)).length, 'steps')
}
