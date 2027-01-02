import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { build, INPUTS, sha256, statements } from '../database/packages/phase1-develop/build.mjs'
import { here, PROFILE } from '../database/packages/release-01-production/build.mjs'

// What the package does in a database: tests/integration/production-package.

const lf = file => readFileSync(path.join(here, file), 'utf8').replaceAll('\r\n', '\n')

test('the committed Production package equals a new build and is one transaction', () => {
  const files = build(PROFILE, here)
  assert.deepEqual(Object.keys(files), ['release-01-production.sql', 'release-01-production-status.sql', 'manifest.json'])
  for (const [name, text] of Object.entries(files)) assert.equal(lf(name), text, `${name}: run build.mjs again`)
  const all = statements(files['release-01-production.sql']).map(s => s.text)
  assert.deepEqual([all[0], all.at(-1), all.filter(s => /^(BEGIN|COMMIT|ROLLBACK)\b/.test(s)).length], ['BEGIN;', 'COMMIT;', 2])
  assert.match(files['release-01-production.sql'], /package_target'\) <> 'PRODUCTION'/)
  assert.doesNotMatch(files['release-01-production.sql'], /<> 'DEVELOP'/)
})

test('it holds the reviewed files of the release in the documented order, and nothing unmerged', () => {
  assert.deepEqual(PROFILE.inputs.slice(0, INPUTS.length), INPUTS)
  const order = readFileSync(path.join(here, '../../migrations/PHASE1_ORDER.md'), 'utf8')
  assert.deepEqual([...order.matchAll(/^\| 7?[1-7b-g] \| `([^`]+)`/gm)].map(m => `database/migrations/${m[1]}`), PROFILE.inputs.map(i => i.path))
  for (const { path: name, sha256: sum } of PROFILE.inputs) assert.equal(sha256(readFileSync(path.join(here, '../../..', name), 'utf8').replaceAll('\r\n', '\n')), sum, name)
  assert.ok(!PROFILE.inputs.some(i => /011|proposals/.test(i.path)))
})

test('the files for the way back after a publication have no transaction of their own and check users alike', () => {
  const files = ['history-keep.sql', 'published-before.sql', 'published-after.sql', 'history-return.sql'].map(lf)
  for (const text of files) {
    assert.ok(!statements(text).some(s => /^(BEGIN|COMMIT|ROLLBACK)\b/.test(s.text)))
    assert.match(text, /clock_timestamp\(\) < current_setting\('vector\.package_pause_until', true\)/)
  }
  const users = text => /-- >>> written by users[\s\S]*-- <<< written by users/.exec(text)[0]
  assert.equal(users(files[0]), users(files[1]))
  // Every new table is named: in the list of the users' tables or in that of the package and the publication.
  const added = JSON.parse(lf('expected-structure.json')).objects.filter(o => o.new && /^relation /.test(o.name) && o.value.startsWith('r ')).map(o => o.name.slice(9))
  for (const name of added) assert.notEqual(users(files[0]).includes(`'${name}'`), files[2].slice(files[2].indexOf('Tables the backup does not have')).includes(`'${name}'`), name)
})
