// Builds the one-transaction package of release 01 for Production: the thirteen
// migrations that Production does not have yet, from fixed Git contents. Works
// offline and never contacts a database. The generator, the checks and the
// templates are those of ../phase1-develop; only this list differs. See README.md.
//
//   node database/packages/release-01-production/build.mjs            writes the generated files
//   node database/packages/release-01-production/build.mjs --check    fails if they differ from a new build
//   node database/packages/release-01-production/build.mjs --out DIR  writes them somewhere else

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PROFILE as PHASE1, main } from '../phase1-develop/build.mjs'

export const here = path.dirname(fileURLToPath(import.meta.url))
/** Steps 1 to 7 and 7b to 7g of ../../migrations/PHASE1_ORDER.md, pinned by content. */
const LATER = [
  ['blueprints/005_create_player_generated_handle.sql', '009bee7b052022463e2e11f529049104c336bab967d95e1dd1df9e93df2ead6e'],
  ['blueprints/006_live_catalog_publication_v1.sql', '5160b9d1cfd33a8824a20f9df0ec3a510c5e2ac2a3ee293c311dcf3189ed4748'],
  ['blueprints/007_live_hotfix_sources_v1.sql', '1c4c0b4f235f19988d571480f87cc1c29cdf16c501918cba6c58177182645248'],
  ['blueprints/008_safeupdate_publication_v1.sql', 'ca020de8fa2b9e581f4fefaf25078cb0f843b824a68e5a21c2594e4b649ba89f'],
  ['blueprints/009_blueprint_index_v1.sql', '177329f9b4782cb54ffd5d392de4f9a94ff41615ba308731d83e48b0c0db7a1b'],
  ['blueprints/010_content_session_v1.sql', '6d7911802fff921d210118ee844361adadb09da5642fdf3e56f7c07b83d807fb'],
].map(([name, sha256]) => ({ path: `database/migrations/${name}`, sha256 }))

export const PROFILE = {
  name: 'release-01-production',
  target: 'PRODUCTION',
  title: 'Release 01 for Production: thirteen migrations in ONE transaction.',
  base: '9d53753e560d8f369020905926d4e9115d4a2f5b',
  inputs: [...PHASE1.inputs, ...LATER],
  fixedRows: {
    ...PHASE1.fixedRows,
    'private.scmdb_before_006': 1,
    'private.blueprint_before_007': 3,
    'private.blueprint_before_008': 6,
  },
  // One row for every dataset the target already has.
  uncounted: [...PHASE1.uncounted, 'private.blueprint_catalog_contents'],
  lock: '1447382098, 20261231',
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(PROFILE, here)
