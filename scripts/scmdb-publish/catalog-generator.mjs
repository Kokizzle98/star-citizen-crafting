#!/usr/bin/env node
// One private reference build of the desktop catalog (docs/proposed/CATALOG_REFERENCE_V3.md).
// It picks the revisions of the two public sources that belong to one LIVE build, reads
// exactly the files a client reads, and runs the generator of the desktop project in one
// fixed version. That code is not in this repository; only the SHA-256 of its files is
// (catalog-generator.json). Nothing that is built here leaves the machine.
//
// node scripts/scmdb-publish/catalog-generator.mjs --tool <folder with the pinned files> --version <LIVE version>
//   --scmdb <git clone> --scunpacked <git clone> --work <new folder>
//   VECTOR_PYTHON names the interpreter if it is not `python3` (Windows: `python`).
//   Writes <work>/input (sources, EINGANG.json) and <work>/output (three files, BUILD_NACHWEIS.json).

import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { inputPaths, LIVE_VERSION, SOURCES } from './catalog-reference.mjs'
import { PublicError, publicMessage } from './public-message.mjs'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

export const readPin = async () => JSON.parse(await readFile(new URL('catalog-generator.json', import.meta.url), 'utf8'))

/** Both sources at the revision that belongs to `version`, in the folder layout the generator and the client use. */
export async function collectInput({ scmdb, scunpacked, version, out }) {
  if (!LIVE_VERSION.test(version ?? '')) throw new PublicError('CATALOG_GENERATOR_INPUT_INVALID')
  const clones = { scmdb, scunpacked }
  const git = (source, ...args) => {
    try {
      return execFileSync('git', ['-C', clones[source], ...args], { maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
    } catch {
      throw new PublicError(`CATALOG_SOURCE_NOT_READY: ${source}, a revision or file is missing`)
    }
  }
  const text = (...args) => git(...args).toString('utf8').trim()
  const paths = inputPaths(version)
  const own = paths.filter(i => i.source === 'scmdb').map(i => i.path)

  // The last commit that changed one of the files. Later daily commits that change nothing here name the
  // same revision, so they cause no new activation and no new download.
  const revision = { scmdb: text('scmdb', 'log', '-1', '--format=%H', 'HEAD', '--', ...own) }
  if (!revision.scmdb) throw new PublicError('CATALOG_SOURCE_NOT_READY: scmdb has no file of this build')
  git('scmdb', 'diff', '--quiet', revision.scmdb, 'HEAD', '--', ...own)

  // The second source names its build in the commit message. Its newest commit can be a PTU build.
  for (const entry of text('scunpacked', 'log', '--format=%H%x09%B%x00', 'HEAD').split('\0')) {
    const [id, message = ''] = entry.trim().split(/\t([\s\S]*)/)
    const named = /(\d+\.\d+\.\d+)-(LIVE|PTU|EPTU|HOTFIX)\.(\d+)/i.exec(message)
    if (named?.[0].toLowerCase() === version) { revision.scunpacked = id; break }
  }
  if (!revision.scunpacked) throw new PublicError('CATALOG_SOURCE_NOT_READY: scunpacked has no commit for this LIVE build')

  await mkdir(out, { recursive: true })
  const dateien = []
  for (const input of paths) {
    const bytes = git(input.source, 'cat-file', 'blob', `${revision[input.source]}:${input.path}`)
    const place = path.join(out, input.source, input.path)
    await mkdir(path.dirname(place), { recursive: true })
    await writeFile(place, bytes, { flag: 'wx' })
    dateien.push({ pfad: `${input.source}/${input.path}`, sha256: sha256(bytes), size: bytes.length,
      url: `https://raw.githubusercontent.com/${SOURCES[input.source]}/${revision[input.source]}/${input.path}` })
  }
  // The same words the client takes from the commits address of the GitHub API: they are part of the checked result.
  const origin = source => ({
    repo: SOURCES[source], sha: revision[source], commit_message: text(source, 'log', '-1', '--format=%B', revision[source]),
    commit_datum: new Date(Number(text(source, 'log', '-1', '--format=%ct', revision[source])) * 1000).toISOString().replace('.000Z', 'Z'),
    beleg: `https://api.github.com/repos/${SOURCES[source]}/commits/${revision[source]}`,
  })
  const latest = JSON.parse(await readFile(path.join(out, 'scmdb', 'data', 'latest.json'), 'utf8'))
  const repos = { scunpacked: origin('scunpacked'), scmdb: { ...origin('scmdb'), latest_live_version: latest.channels?.live?.version ?? null, latest_generated_at: latest.generated_at ?? null } }
  await writeFile(path.join(out, 'scunpacked', 'MANIFEST.json'), JSON.stringify({ commit: repos.scunpacked.sha, commit_message: repos.scunpacked.commit_message, quelle: repos.scunpacked.beleg }))
  await writeFile(path.join(out, 'EINGANG.json'), JSON.stringify({ schema: 1, ziel_build: version, abgerufen_utc: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), repos, dateien }, null, 1))
  return revision
}

/** Runs the pinned generator on a collected input. It reads no network. */
export async function runGenerator({ tool, pin, work, input = path.join(work, 'input'), output = path.join(work, 'output'),
  python = process.env.VECTOR_PYTHON || (process.platform === 'win32' ? 'python' : 'python3') }) {
  if (!tool) throw new PublicError('CATALOG_GENERATOR_NOT_CONNECTED')
  // Only the pinned files are copied and run; whatever else lies beside them has no effect.
  // The folder below `work` keeps the depth the generator expects.
  const place = path.join(work, 'tool', 'generator', 'current')
  await mkdir(place, { recursive: true })
  for (const [name, expected] of Object.entries(pin.files)) {
    if (path.basename(name) !== name) throw new PublicError('CATALOG_GENERATOR_INPUT_INVALID')
    await copyFile(path.join(tool, name), path.join(place, name)).catch(() => { throw new PublicError('CATALOG_GENERATOR_NOT_CONNECTED') })
    if (sha256(await readFile(path.join(place, name))) !== expected) throw new PublicError('CATALOG_GENERATOR_CHANGED')
  }
  // It gets no environment of this job, so no secret can reach it. Its output may quote data and is not shown.
  const env = { PATH: process.env.PATH, HOME: work, LANG: 'C.UTF-8' }
  // Python on Windows does not start without these.
  if (process.platform === 'win32') for (const name of ['SystemRoot', 'TEMP', 'TMP', 'USERPROFILE']) if (process.env[name]) env[name] = process.env[name]
  const { status } = spawnSync(python, ['-I', '-B', path.join(place, pin.entry), 'build', '--eingang', path.resolve(input), '--ziel', path.resolve(output)],
    { stdio: 'ignore', cwd: work, timeout: 15 * 60_000, env })
  if (status !== 0) throw new PublicError('CATALOG_GENERATOR_FAILED')
}

async function main() {
  const { values: v } = parseArgs({ options: Object.fromEntries(['tool', 'version', 'scmdb', 'scunpacked', 'work'].map(name => [name, { type: 'string' }])) })
  if (!v.version || !v.scmdb || !v.scunpacked || !v.work) throw new PublicError('USAGE: see the head of this file')
  const work = path.resolve(v.work)
  const revision = await collectInput({ scmdb: v.scmdb, scunpacked: v.scunpacked, version: v.version, out: path.join(work, 'input') })
  await runGenerator({ tool: v.tool, pin: await readPin(), work })
  console.log(`The generator has finished. SCMDB_DATA ${revision.scmdb}, scunpacked-data ${revision.scunpacked}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(publicMessage(error))
    process.exitCode = 1
  })
}
