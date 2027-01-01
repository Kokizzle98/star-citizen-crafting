#!/usr/bin/env node
// A PTU channel that is missing upstream does not hold LIVE (owner decision
// 2026-12-22, DATASET_PIPELINE_V1.md 35.4). SCMDB_DATA drops PTU when a PTU
// version goes live. The mirror then keeps the last known PTU files and their
// entry in latest.json unchanged and names them stale. PTU never becomes LIVE and
// a missing LIVE is not repaired here: the precheck holds it as before.
//
// The same holds while SCMDB has switched PTU off (`ptu_enabled: false` in
// site-settings.json), also when PTU files are still or partly there: a channel
// without a current source is not taken over and cannot hold LIVE. The file is
// only read. Whether its change is acceptable is decided by the precheck.
//
// node retain-ptu.mjs --baseline-ref <ref> --candidate-dir data/scmdb --status-file <file>

import { execFileSync } from 'node:child_process'
import { access, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const MISSING_FILE = /^[A-Za-z0-9_.-]+-ptu\.\d+\.json$/

/**
 * `readBaseline(name)` returns the bytes of a baseline file or null. Writes only
 * into `candidateDir` and returns the PTU state of the resulting mirror.
 */
export async function retainPtu({ candidateDir, readBaseline }) {
  const latestFile = path.join(candidateDir, 'latest.json')
  const latest = JSON.parse(await readFile(latestFile, 'utf8'))
  const disabled = await isDisabled(candidateDir)
  if (latest.channels?.ptu && !disabled) return { state: 'CURRENT', version: latest.channels.ptu.version ?? null }
  const reason = disabled ? 'DISABLED_UPSTREAM' : 'MISSING_UPSTREAM'
  const bytes = await readBaseline('latest.json')
  const known = bytes && JSON.parse(bytes.toString('utf8')).channels?.ptu
  if (!latest.channels || (!known && !disabled)) return { state: 'MISSING', version: null }
  if (!known) {
    // Off upstream and never mirrored: nothing to keep, nothing to take over.
    await dropNewPtuFiles(candidateDir, readBaseline)
    if (latest.channels.ptu) {
      delete latest.channels.ptu
      await writeFile(latestFile, `${JSON.stringify(latest, null, 2)}\n`)
    }
    return { state: 'MISSING', version: null, reason }
  }

  const kept = []
  for (const name of Object.values(known.files ?? {})) {
    if (typeof name !== 'string' || !MISSING_FILE.test(name)) throw new Error('SCMDB_RETAIN_PTU_FILE_NAME_INVALID')
    const content = await readBaseline(name)
    if (!content) throw new Error(`SCMDB_RETAIN_PTU_FILE_MISSING: ${name}`)
    kept.push([path.join(candidateDir, name), content])
  }
  const deltas = path.join(candidateDir, 'deltas-ptu.json')
  if (disabled || await access(deltas).then(() => false, () => true)) {
    const content = await readBaseline('deltas-ptu.json')
    if (content) kept.push([deltas, content])
  }
  if (disabled) await dropNewPtuFiles(candidateDir, readBaseline)
  for (const [file, content] of kept) await writeFile(file, content)
  latest.channels.ptu = known
  await writeFile(latestFile, `${JSON.stringify(latest, null, 2)}\n`)
  return { state: 'STALE', version: known.version ?? null, reason }
}

/** Only an explicit `false` switches off. A broken file is the precheck's case. */
async function isDisabled(candidateDir) {
  try {
    return JSON.parse(await readFile(path.join(candidateDir, 'site-settings.json'), 'utf8'))?.ptu_enabled === false
  } catch { return false }
}

/** PTU files that the mirror does not have yet are not taken over. Files of the baseline are never removed. */
async function dropNewPtuFiles(candidateDir, readBaseline) {
  for (const name of await readdir(candidateDir)) {
    if (MISSING_FILE.test(name) && !await readBaseline(name)) await rm(path.join(candidateDir, name))
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: {
    'baseline-ref': { type: 'string' }, 'candidate-dir': { type: 'string' }, 'status-file': { type: 'string' },
  } })
  const readBaseline = async name => {
    const spec = `${values['baseline-ref']}:data/scmdb/${name}`
    try { execFileSync('git', ['cat-file', '-e', spec], { stdio: 'ignore' }) } catch { return null }
    return execFileSync('git', ['show', spec], { maxBuffer: 1 << 28 })
  }
  const status = await retainPtu({ candidateDir: values['candidate-dir'], readBaseline })
  await writeFile(values['status-file'], `${JSON.stringify(status)}\n`)
  console.log(`PTU: ${status.state}${status.version ? ` (${status.version})` : ''}`)
}
