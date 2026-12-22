// K1 WP-D payload driver. Started by scripts/k1-manifest-check.mjs ONLY inside a Node permission sandbox
// (read access to one private snapshot directory, no write, no child process, no worker, empty environment,
// fetch disabled). It imports the runner from that snapshot, rebuilds the pinned LIVE payload and prints
// facts about it as JSON. It never connects to a database and never reads the environment.
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [root, runnerPath] = process.argv.slice(2)
const runner = await import(pathToFileURL(join(root, runnerPath)).href)
const built = await runner.buildPinnedLivePayload({ root: pathToFileURL(`${resolve(root)}/`) })
const payload = built.payload
const keys = new Set()
const walk = value => {
  if (Array.isArray(value)) value.forEach(walk)
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { keys.add(k); walk(v) }
}
walk(payload)
process.stdout.write(JSON.stringify({
  sha256: runner.serializeSyncPayload(payload).sha256,
  version: built.pin?.version,
  channel: payload.p_channel,
  catalogFile: payload.p_catalog_source_file,
  rewardFile: payload.p_reward_source_file,
  counts: {
    blueprint_total: payload.p_blueprint_total,
    blueprint_valid: payload.p_blueprint_valid,
    blueprint_review_required: payload.p_blueprint_review_required,
    reward_total: payload.p_reward_total,
    duplicate_source_rows: payload.p_duplicate_source_rows,
  },
  keyNames: [...keys],
}))
