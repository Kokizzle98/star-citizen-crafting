// Writes database/packages/phase1-develop/expected-structure.json: what the seven
// original files, applied one after another to the synthetic database, add or
// change. Needed only when the inputs or the structure query change; the result
// is reviewed like code. The package itself takes no part in this. With
// `--write release-01-production` the same for the package of that name.

import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { PROFILE as DEVELOP, here, readInputs, readTemplates } from '../../../database/packages/phase1-develop/build.mjs'
import { PROFILE as PRODUCTION, here as production } from '../../../database/packages/release-01-production/build.mjs'
import { prepare, startPostgres17 } from './postgres17.mjs'

const md5 = text => createHash('md5').update(text).digest('hex')

export async function structure(pg, database) {
  const query = `SET search_path = ''; SELECT json_agg(q) FROM (${readTemplates().structure}) q;`
  return new Map(JSON.parse(await pg.must(database, query)).map(r => [r.name, r.value]))
}
/** Everything that is new or has another definition than before; bodies of functions as checksum only. */
export function difference(before, after) {
  return [...after].filter(([name, value]) => before.get(name) !== value)
    .map(([name, value]) => ({ name, new: !before.has(name), md5: md5(value), value: name.startsWith('function ') ? value.split('\n')[0] : value }))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
}
export async function reference(pg, database, profile = DEVELOP) {
  const before = await structure(pg, database)
  for (const { text } of readInputs(profile.base, profile.inputs)) await pg.must(database, text)
  const after = await structure(pg, database)
  return { objects: difference(before, after), removed: [...before.keys()].filter(name => !after.has(name)).sort() }
}

if (process.argv[2] === '--write') {
  const [profile, folder] = process.argv[3] === PRODUCTION.name ? [PRODUCTION, production] : [DEVELOP, here]
  const pg = await startPostgres17()
  try {
    const { objects, removed } = await reference(pg, await prepare(pg, 'reference'), profile)
    writeFileSync(path.join(folder, 'expected-structure.json'), `${JSON.stringify({ objects }, null, 1)}\n`)
    console.log(`${objects.length} objects; removed:\n${removed.join('\n')}`)
  } finally { await pg.stop() }
}
