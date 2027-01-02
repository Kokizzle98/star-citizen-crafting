import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  assemble, body, build, here, INPUTS, readExpected, readInputs, readTemplates, sha256, statements,
} from '../database/packages/phase1-develop/build.mjs'

// The generator of the DEVELOP package. What the package does in a database is
// tested on PostgreSQL 17 in tests/integration/develop-package.

const lf = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
const parts = () => ({ inputs: readInputs(), templates: readTemplates(), expected: readExpected() })
const PACKAGE = lf(path.join(here, 'phase1-develop.sql'))
const top = sql => statements(sql).map(s => s.text)

test('two separate builds are identical, byte for byte, and equal the committed files', () => {
  const [one, two] = [1, 2].map(() => {
    const dir = mkdtempSync(path.join(tmpdir(), 'vector-package-'))
    execFileSync(process.execPath, [path.join(here, 'build.mjs'), '--out', dir], { cwd: tmpdir(), stdio: 'ignore' })
    return Object.fromEntries(readdirSync(dir).sort().map(name => [name, readFileSync(path.join(dir, name))]))
  })
  assert.deepEqual(Object.keys(one), ['manifest.json', 'phase1-develop-status.sql', 'phase1-develop.sql'])
  for (const [name, bytes] of Object.entries(one)) {
    assert.ok(bytes.equals(two[name]), name)
    assert.equal(bytes.toString('utf8'), lf(path.join(here, name)), `${name}: run build.mjs again`)
    assert.ok(!bytes.includes('\r'), name)
  }
})

test('the manifest names base, order, tool and checksums', () => {
  const manifest = JSON.parse(build()['manifest.json'])
  assert.match(manifest.base_commit, /^[0-9a-f]{40}$/)
  assert.deepEqual(manifest.inputs.map(i => [i.step, i.path, i.sha256]), INPUTS.map((i, n) => [n + 1, i.path, i.sha256]))
  for (const [name, { sha256: sum }] of Object.entries(manifest.results)) assert.equal(sha256(lf(path.join(here, name))), sum, name)
  assert.equal(manifest.generator.sha256, sha256(lf(path.join(here, 'build.mjs'))))
  const order = lf(path.join(here, '../../migrations/PHASE1_ORDER.md'))
  assert.deepEqual([...order.matchAll(/^\| [1-7] \| `([^`]+)`/gm)].map(m => `database/migrations/${m[1]}`), INPUTS.map(i => i.path))
})

test('one transaction, every original statement in its order, unchanged', () => {
  const all = top(PACKAGE)
  assert.equal(all[0], 'BEGIN;')
  assert.equal(all.at(-1), 'COMMIT;')
  assert.equal(all.filter(s => /^(BEGIN|START|COMMIT|END|ROLLBACK|ABORT|SAVEPOINT|RELEASE)\b/i.test(s)).length, 2)
  let from = 0
  for (const { path: name, text } of readInputs()) {
    const own = top(text).slice(1, -1)
    const at = all.indexOf(own.find(s => !s.startsWith('SET LOCAL')), from) - own.findIndex(s => !s.startsWith('SET LOCAL'))
    assert.deepEqual(all.slice(at, at + own.length), own, name)
    assert.ok(at > from, name)
    from = at + own.length - 1
    assert.equal(all[from], `NOTIFY pgrst, 'reload schema';`)
  }
})

test('the package holds no time, no switch for faults and nothing private', () => {
  for (const [name, text] of Object.entries(build())) {
    assert.doesNotMatch(text, /\b20\d\d-\d\d-\d\d[T ]\d\d:\d\d/, name)
    assert.doesNotMatch(text, /inject|SYNTHETIC|supabase\.co|postgres(ql)?:\/\/|[A-Z]:\\|\/home\/|\/Users\//i, name)
  }
  assert.doesNotMatch(PACKAGE, /^\\/m, 'no commands that only psql knows')
})

test('stops when an input is not exactly the reviewed one', () => {
  const stops = (change, pattern) => {
    const all = parts()
    change(all)
    assert.throws(() => assemble(all), pattern)
  }
  stops(a => { a.inputs[2].text += '\n' }, /PACKAGE_BUILD_STOPPED: .*004_blueprint_sync_window_v1\.sql has another content/)
  stops(a => { a.inputs[0].text = a.inputs[0].text.replaceAll('\n', '\r\n') }, /does not have LF line ends/)
  stops(a => { [a.inputs[4], a.inputs[5]] = [a.inputs[5], a.inputs[4]] }, /input 5 is .*002_archived/)
  stops(a => { a.inputs.pop() }, /6 inputs instead of 7/)
  stops(a => { a.inputs.push(a.inputs[6]) }, /8 inputs instead of 7/)
  stops(a => { a.inputs[3] = a.inputs[2] }, /input 4 is .*004_blueprint/)
  stops(a => { a.expected.objects.push(a.expected.objects[0]) }, /names an object twice/)
  stops(a => { a.templates.after += '\nCOMMIT;' }, /not one transaction/)
  stops(a => { a.templates.before = `ROLLBACK;\n${a.templates.before}` }, /not one transaction/)
})

test('only one clearly recognised outer transaction is replaced', () => {
  const inner = `CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$\nBEGIN\n  -- COMMIT;\n  PERFORM 1;\nEND;\n$$;`
  const text = `-- BEGIN;\nBEGIN;\n${inner}\nSELECT 'COMMIT;', $a$ROLLBACK;$a$, E'\\';COMMIT;' /* COMMIT; */;\nCOMMIT;\n`
  const result = body(text, 'x')
  assert.ok(result.includes(inner))
  assert.deepEqual(top(result), top(text).slice(1, -1))
  for (const wrong of [
    'SELECT 1;', 'BEGIN;\nSELECT 1;', 'SELECT 1;\nCOMMIT;', 'BEGIN;\nSELECT 1;\nCOMMIT;\nBEGIN;\nSELECT 2;\nCOMMIT;',
    'BEGIN;\nSAVEPOINT a;\nCOMMIT;', 'BEGIN;\nCOMMIT;\nSELECT 1;', 'SELECT 1;\nBEGIN;\nCOMMIT;', 'BEGIN;\nSELECT 1;\nROLLBACK;',
    'BEGIN ISOLATION LEVEL SERIALIZABLE;\nSELECT 1;\nCOMMIT;', 'BEGIN;\nCREATE INDEX CONCURRENTLY i ON t (a);\nCOMMIT;',
    'BEGIN;\nSELECT 1;\nEND;', 'BEGIN;\n\\i other.sql\n;\nCOMMIT;',
  ]) assert.throws(() => body(wrong, 'x'), /unexpected transaction boundary/, wrong)
  for (const open of [`BEGIN; SELECT 'a; COMMIT;`, 'BEGIN; SELECT $$a; COMMIT;', 'BEGIN; /* COMMIT;', 'BEGIN; COMMIT; SELECT 1']) {
    assert.throws(() => body(open, 'x'), /PACKAGE_BUILD_STOPPED/, open)
  }
})
