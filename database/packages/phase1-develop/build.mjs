// Builds the one-transaction package of phase 1 for DEVELOP from fixed Git
// contents. Works offline and never contacts a database. See README.md.
//
//   node database/packages/phase1-develop/build.mjs            writes the generated files
//   node database/packages/phase1-develop/build.mjs --check    fails if they differ from a new build
//   node database/packages/phase1-develop/build.mjs --out DIR  writes them somewhere else

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const VERSION = '1.1.0'
export const BASE = '65bad4a1916bc0a0f94a682e61d530c936e62b58'
/** The forward list of ../../migrations/PHASE1_ORDER.md, pinned by content. */
export const INPUTS = [
  ['blueprints/002_player_blueprint_sync_v1.sql', '03a59e72617e2441efec88aba15bc444af4c9b18632957d4b5d66b9e9542a8d1'],
  ['blueprints/003_blueprint_sync_switch_v1.sql', '8f2044ebe84e2217420b48aa9dc4a15bc484300aa0ca7ee68269ae881532b1b7'],
  ['blueprints/004_blueprint_sync_window_v1.sql', '1a5d087cedf1c52458ef099525883d3f8cc56add28b730b9405fc903b4f1cb15'],
  ['identity/001_rsi_profile_verification.sql', '6813d3ff2bd4416ebd18235d684c87fc1d188515a65892d0eb4ee594662ba8ab'],
  ['crews/001_crew_management_v1.sql', 'fad20d6ed16be1fe1cc36e121c9f9752b298bcda49a5633c7ef32742967df1f8'],
  ['crews/002_archived_crew_leave_v1.sql', 'd4ec1c520b0322aadd52b7dd5bbbccfbb7a0e114401f3cf8e339952f949ea29c'],
  ['inventory/005_player_lots_and_private.sql', '18fe343e260f97b61f0a6f237371ee3b64647c414ce3059e258fea64323b9393'],
].map(([name, sha256]) => ({ path: `database/migrations/${name}`, sha256 }))

const TEMPLATES = ['before', 'after', 'status', 'structure', 'rows', 'settings-on', 'settings-off']
const FIXED_ROWS = {
  'private.blueprint_before_004': 3,
  'private.blueprint_release_counter': 1,
  'private.player_verification_settings': 1,
}
// Its number of rows depends on the rights and policies the target had before.
const UNCOUNTED = 'private.inventory_before_005'
/** What the seven files take away: previous direct rights, policies and one constraint. */
const REMOVED = '^(' + [
  String.raw`policy public\.inventory .*`,
  String.raw`grant (table|column) public\.(inventory|user_blueprint_ownership)(\..*)? to (anon|authenticated|PUBLIC)`,
  String.raw`grant function public\.(add|update)_or_merge_inventory_lot\(.*\) to (anon|authenticated|service_role|PUBLIC)`,
  String.raw`grant function public\.get_active_group_inventory\(\) to (anon|service_role|PUBLIC)`,
  String.raw`(constraint|index) public\.inventory inventory_lot_identity_v1_key`,
].join('|') + ')$'
// Follows the target's default privileges, because identity/001 states no rights
// for this sequence. As a group: none of the three or all three in the known
// form. The binding says which of the two holds for the target.
const OPTIONAL = /^grant sequence public\.player_verification_events_id_seq to (anon|authenticated|service_role)$/
// Stands for the build number until the text it is computed from is complete.
const PENDING = '(build)'

/** What another package of the same kind changes (../release-01-production). Everything else is shared. */
export const PROFILE = {
  name: 'phase1-develop',
  target: 'DEVELOP',
  title: 'Phase 1 for DEVELOP: seven migrations in ONE transaction.',
  base: BASE,
  inputs: INPUTS,
  fixedRows: FIXED_ROWS,
  uncounted: [UNCOUNTED],
  lock: '1447382098, 20261222',
}

export const here = path.dirname(fileURLToPath(import.meta.url))
export const sha256 = text => createHash('sha256').update(text).digest('hex')
const literal = value => `'${value.replaceAll("'", "''")}'`
const stop = message => { throw new Error(`PACKAGE_BUILD_STOPPED: ${message}`) }

/** Top-level SQL statements with their position. Knows comments, quotes and dollar quotes. */
export function statements(sql) {
  const token = /--[^\n]*|\/\*|'|"|\$(?:[A-Za-z_]\w*)?\$|;|[^\s]/g
  const found = []
  let start = -1
  let match
  while ((match = token.exec(sql))) {
    const [text] = match
    if (text.startsWith('--')) continue
    if (text === '/*') {
      let depth = 1
      const part = /\/\*|\*\//g
      part.lastIndex = token.lastIndex
      while (depth > 0) {
        const next = part.exec(sql) ?? stop('unclosed comment')
        depth += next[0] === '/*' ? 1 : -1
      }
      token.lastIndex = part.lastIndex
      continue
    }
    if (start < 0 && text !== ';') start = match.index
    if (text === "'" || text === '"') {
      const escapes = text === "'" && /(^|[^\w$])e$/i.test(sql.slice(Math.max(0, match.index - 2), match.index))
      let at = token.lastIndex
      for (;; at++) {
        if (at >= sql.length) stop('unclosed quote')
        if (escapes && sql[at] === '\\') at++
        else if (sql[at] === text && sql[at + 1] === text) at++
        else if (sql[at] === text) break
      }
      token.lastIndex = at + 1
    } else if (text.length > 1 && text.startsWith('$')) {
      // "a$b$c" is a name, not the beginning of a dollar quote.
      if (/[\w$]/.test(sql[match.index - 1] ?? '')) continue
      const end = sql.indexOf(text, token.lastIndex)
      if (end < 0) stop('unclosed dollar quote')
      token.lastIndex = end + text.length
    } else if (text === ';' && start >= 0) {
      found.push({ start, end: token.lastIndex, text: sql.slice(start, token.lastIndex) })
      start = -1
    }
  }
  if (start >= 0) stop('text after the last statement')
  return found
}

const CONTROL = /^(BEGIN|START|COMMIT|END|ROLLBACK|ABORT|SAVEPOINT|RELEASE|PREPARE|SET\s+(SESSION|TRANSACTION|CONSTRAINTS)|RESET|DISCARD|COPY|VACUUM|\\)|\bCONCURRENTLY\b/i
const isControl = statement => CONTROL.test(statement.text)

/** The content of one migration between its own BEGIN and COMMIT, otherwise unchanged. */
export function body(sql, name) {
  const all = statements(sql)
  const control = all.filter(isControl)
  if (control.length !== 2 || control[0] !== all[0] || control[1] !== all.at(-1)
    || control[0].text !== 'BEGIN;' || control[1].text !== 'COMMIT;') stop(`unexpected transaction boundary in ${name}`)
  const [first, last] = control
  return `${sql.slice(0, first.start)}-- (BEGIN of this file: see the one BEGIN of the package)${sql.slice(first.end, last.start)}`
    + `-- (COMMIT of this file: see the one COMMIT of the package)${sql.slice(last.end)}`
}

const checkInputs = (inputs, reviewed) => {
  if (inputs.length !== reviewed.length) stop(`${inputs.length} inputs instead of ${reviewed.length}`)
  inputs.forEach((input, i) => {
    if (input.path !== reviewed[i].path) stop(`input ${i + 1} is ${input.path} instead of ${reviewed[i].path}`)
    if (input.text.includes('\r')) stop(`${input.path} does not have LF line ends`)
    if (sha256(input.text) !== reviewed[i].sha256) stop(`${input.path} has another content than reviewed`)
  })
}

/** Pure function: the same inputs, templates and expected structure give the same bytes. */
export function assemble({ inputs, templates, expected, profile = PROFILE }) {
  checkInputs(inputs, profile.inputs)
  const names = expected.objects.map(o => o.name)
  if (new Set(names).size !== names.length) stop('expected-structure.json names an object twice')

  const added = kind => expected.objects.filter(o => o.new && o.name.startsWith(`${kind} `)).map(o => o.name.slice(kind.length + 1))
  const tables = expected.objects.filter(o => o.new && /^relation /.test(o.name) && o.value.startsWith('r ')).map(o => o.name.slice(9))
  const columns = added('column').map(name => /^(.*)\.([^.]+)$/.exec(name).slice(1)).filter(([table]) => !tables.includes(table))
  const list = items => items.join(',\n')
  const hash = (alias, where = '') => `md5(coalesce(string_agg(${alias}, '|' ORDER BY s.name COLLATE "C")${where}, ''))`
  // One rule for the package and the status file.
  const group = (source, found) => {
    const count = `(SELECT count(*) FROM ${source} o JOIN ${found} f USING (name) WHERE o.is_optional AND f.fingerprint = o.fingerprint)`
    const total = `(SELECT count(*) FROM ${source} o WHERE o.is_optional)`
    return {
      'group-found': count,
      'group-total': total,
      'group-as-bound': `coalesce(${count} = CASE current_setting('vector.package_sequence_rights', true)
      WHEN 'NONE' THEN 0 WHEN 'ALL' THEN ${total} END, false)`,
    }
  }
  const fill = (name, source, found) => templates[name].replace(/\/\*@([a-z-]+)@\*\//g, (_, key) => ({
    build: PENDING,
    lock: profile.lock,
    target: profile.target,
    expected: list(expected.objects.map(o => `  (${literal(o.name)}, '${o.md5}', ${o.new && !OPTIONAL.test(o.name)}, ${OPTIONAL.test(o.name)})`)),
    'new-columns': list([...columns.map(([t, c]) => `      (${literal(t)}, ${literal(c)})`), `      ('', '')`]).trimStart(),
    'new-tables': list(tables.map(t => `        ${literal(t)}`)).trimStart(),
    'new-table-rows': list(tables.filter(t => !profile.uncounted.includes(t)).map(t => `    (${literal(t)}, ${profile.fixedRows[t] ?? 0}::bigint)`)).trimStart(),
    removed: literal(REMOVED),
    ...group(source, found),
    'full-hash': hash("s.name || ' ' || s.fingerprint"),
    'rest-hash': hash("s.name || ' ' || s.fingerprint", ` FILTER (WHERE s.name !~ ${literal(REMOVED)}
      AND NOT EXISTS (SELECT 1 FROM ${source} e WHERE e.name = s.name))`),
    'rows-hash': `md5(string_agg(r.name || ' ' || r.n || ' ' || r.fingerprint, '|' ORDER BY r.name COLLATE "C"))`,
    ...(name === 'before' || name === 'after' || name === 'status' ? {
      structure: templates.structure.trimEnd(), rows: fill('rows'), 'settings-on': templates['settings-on'].trimEnd(),
      'settings-off': templates['settings-off'].trimEnd(),
    } : {}),
  })[key] ?? stop(`unknown placeholder ${key} in ${name}`)).trimEnd()

  const line = '-- ' + '='.repeat(75)
  const title = text => `${line}\n-- ${text}\n${line}\n`
  const header = what => `-- GENERATED by database/packages/${profile.name}/build.mjs ${VERSION}. Do not edit.\n`
    + `-- Build ${PENDING}. ${what}\n-- Checksums: manifest.json. How to use it: README.md in the same folder.\n\n`
  const sql = header(`${profile.title}\n`
    + '-- Not a migration of its own. Only for the target named in the private binding file.')
    + `BEGIN;\n${title('Before: target, rights and starting state')}${fill('before', 'pg_temp.package_expected')}\n\n`
    + inputs.map((input, i) => `${title(`Step ${i + 1} of ${inputs.length}: ${input.path}\n-- SHA-256 ${profile.inputs[i].sha256}`)}`
      + `${body(input.text, input.path).trimEnd()}\n-- <<< end of step ${i + 1}\n\n`).join('')
    + `${title('After: everything is checked before the one COMMIT')}${fill('after', 'pg_temp.package_expected', 'pg_temp.package_after')}\n\nCOMMIT;\n`
  const status = header('Reads only: tells the previous from the new state.') + `${fill('status', 'expected', 'structure')}\n`

  const boundaries = statements(sql).filter(isControl)
  if (boundaries.length !== 2 || boundaries[0].text !== 'BEGIN;' || boundaries[1].text !== 'COMMIT;'
    || statements(sql)[0].text !== 'BEGIN;' || statements(sql).at(-1).text !== 'COMMIT;') stop('the package is not one transaction')
  const build = sha256(sql + status).slice(0, 16)
  return { build, files: {
    [`${profile.name}.sql`]: sql.replaceAll(PENDING, build), [`${profile.name}-status.sql`]: status.replaceAll(PENDING, build),
  } }
}

const lf = (file, folder = here) => readFileSync(path.join(folder, file), 'utf8').replaceAll('\r\n', '\n')
export const readTemplates = () => Object.fromEntries(TEMPLATES.map(name => [name, lf(`templates/${name}.sql`)]))
export const readExpected = (folder = here) => JSON.parse(lf('expected-structure.json', folder))

/** Git's own bytes: LF on every system, whatever the working tree has. */
export function readInputs(base = BASE, reviewed = INPUTS) {
  const git = (...args) => execFileSync('git', ['-C', here, ...args], { maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] })
  // A shallow clone may lack the base commit. The pinned checksum decides either way.
  let from = base
  try { git('cat-file', '-e', `${base}^{commit}`) } catch { from = 'HEAD' }
  return reviewed.map(input => ({ path: input.path, text: git('cat-file', 'blob', `${from}:${input.path}`).toString('utf8') }))
}

export function build(profile = PROFILE, folder = here) {
  const inputs = readInputs(profile.base, profile.inputs)
  const templates = readTemplates()
  const expected = readExpected(folder)
  const result = assemble({ inputs, templates, expected, profile })
  const manifest = {
    package: profile.name,
    build: result.build,
    base_commit: profile.base,
    generator: { file: 'build.mjs', version: VERSION, sha256: sha256(lf('build.mjs')), ...(folder === here ? {} : { profile_sha256: sha256(lf('build.mjs', folder)) }) },
    command: `node database/packages/${profile.name}/build.mjs`,
    postgresql_major: 17,
    inputs: profile.inputs.map((input, i) => ({ step: i + 1, ...input })),
    templates: Object.fromEntries(TEMPLATES.map(name => [`templates/${name}.sql`, sha256(templates[name])])),
    expected_structure: { file: 'expected-structure.json', objects: expected.objects.length, sha256: sha256(lf('expected-structure.json', folder)) },
    results: Object.fromEntries(Object.entries(result.files).map(([name, text]) => [name, { bytes: Buffer.byteLength(text), sha256: sha256(text) }])),
  }
  return { ...result.files, 'manifest.json': `${JSON.stringify(manifest, null, 2)}\n` }
}

export function main(profile = PROFILE, folder = here) {
  const [option, value] = process.argv.slice(2)
  if (option !== undefined && option !== '--check' && !(option === '--out' && value)) stop(`unknown option ${option}`)
  const files = build(profile, folder)
  if (option === '--check') {
    for (const [name, text] of Object.entries(files)) if (lf(name, folder) !== text) stop(`${name} differs from a new build`)
    console.log('The committed package equals a new build.')
  } else {
    const target = option === '--out' ? path.resolve(value) : folder
    mkdirSync(target, { recursive: true })
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(target, name), text)
    for (const [name, text] of Object.entries(files)) console.log(`${sha256(text)}  ${name}`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
