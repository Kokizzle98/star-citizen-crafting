#!/usr/bin/env node
// A PTU channel that is missing upstream does not hold LIVE (owner decision
// 2026-12-22, DATASET_PIPELINE_V1.md 35.4). SCMDB_DATA drops PTU when a PTU
// version goes live. The mirror then keeps the last known PTU files and their
// entry in latest.json unchanged and names them stale. PTU never becomes LIVE and
// a missing LIVE is not repaired here: the precheck holds it as before.
//
// node retain-ptu.mjs --baseline-ref <ref> --candidate-dir data/scmdb --status-file <file>

import { execFileSync } from 'node:child_process'
import { access, readFile, writeFile } from 'node:fs/promises'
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
  if (latest.channels?.ptu) return { state: 'CURRENT', version: latest.channels.ptu.version ?? null }
  const bytes = await readBaseline('latest.json')
  const known = bytes && JSON.parse(bytes.toString('utf8')).channels?.ptu
  if (!known || !latest.channels) return { state: 'MISSING', version: null }

  const kept = []
  for (const name of Object.values(known.files ?? {})) {
    if (typeof name !== 'string' || !MISSING_FILE.test(name)) throw new Error('SCMDB_RETAIN_PTU_FILE_NAME_INVALID')
    const content = await readBaseline(name)
    if (!content) throw new Error(`SCMDB_RETAIN_PTU_FILE_MISSING: ${name}`)
    kept.push([path.join(candidateDir, name), content])
  }
  const deltas = path.join(candidateDir, 'deltas-ptu.json')
  if (await access(deltas).then(() => false, () => true)) {
    const content = await readBaseline('deltas-ptu.json')
    if (content) kept.push([deltas, content])
  }
  for (const [file, content] of kept) await writeFile(file, content)
  latest.channels.ptu = known
  await writeFile(latestFile, `${JSON.stringify(latest, null, 2)}\n`)
  return { state: 'STALE', version: known.version ?? null, reason: 'MISSING_UPSTREAM' }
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
