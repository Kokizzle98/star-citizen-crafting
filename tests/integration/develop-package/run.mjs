// The DEVELOP package on a real PostgreSQL 17, with synthetic data only: success,
// every kind of stop, and a lost connection. Start: see README.md.
//
// Faults are put into a copy of the SQL text here. The delivered file has no
// switch for them. After each stop a new session compares definitions, rights
// and rows with pg_dump, independent of the checks inside the package.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { here, readExpected, readInputs } from '../../../database/packages/phase1-develop/build.mjs'
import { uuid } from '../../blueprint-db-fixture.mjs'
import { createPlayerCheck, createPlayerMigration, createPlayerRollback, uuid7 } from '../../blueprint-sync-fixture.mjs'
import { reference } from './capture-expected.mjs'
import { LOTS, OWNERSHIP_ROWS, prepare, startPostgres17 } from './postgres17.mjs'

const read = name => readFileSync(path.join(here, name), 'utf8').replaceAll('\r\n', '\n')
const PACKAGE = read('phase1-develop.sql')
const STATUS = read('phase1-develop-status.sql')
const STEPS = readInputs().length
const SEQUENCE = 'public.player_verification_events_id_seq'
const ROLES = ['anon', 'authenticated', 'service_role']

let pg, start

before(async () => {
  pg = await startPostgres17()
  start = await prepare(pg, 'varied', { varied: true })
})
after(() => pg?.stop())

/** What the operator does: read the state, then add the confirmations by hand. */
async function bind(database, changes = {}) {
  const read = await pg.must(database, STATUS)
  assert.match(read, /^-- state: UNBOUND OLD$/m)
  const values = { target: 'DEVELOP', write_pause: 'CONFIRMED', ownership_rows: OWNERSHIP_ROWS, lots: LOTS, sequence_rights: 'NONE', ...changes }
  return `${read}\n${Object.entries(values).map(([k, v]) => `SET vector.package_${k} = '${v}';`).join('\n')}\n`
}
async function fresh(changes) {
  const database = await pg.copy(start)
  return { database, binding: await bind(database, changes), dump: await pg.dump(database) }
}
async function state(database, binding) {
  const { status, out, err } = await pg.psql(database, `${binding}${STATUS}`)
  if (/VECTOR_PACKAGE_STATUS: RUNNING/.test(err)) return 'RUNNING'
  assert.equal(status, 0, err)
  return /^-- state: (.*)$/m.exec(out)[1]
}
/** `text` once more, with `extra` in front of the only place where `marker` stands. */
function inject(marker, extra, text = PACKAGE) {
  const parts = text.split(marker)
  assert.equal(parts.length, 2, `${marker} has to occur once`)
  return `${parts[0]}${extra}\n${marker}${parts[1]}`
}
const AFTER = '-- After: everything is checked before the one COMMIT'
/** Everything except the COMMIT; the transaction stays open. */
const UNFINISHED = PACKAGE.replace(/COMMIT;\n$/, `SELECT 'HELD';\n`)
const endOf = step => `-- <<< end of step ${step}\n`

async function stops({ database, binding, dump }, text, pattern, { options, sameBinding = true } = {}) {
  const { status, err } = await pg.psql(database, `${binding}${text}`, options)
  assert.notEqual(status, 0, 'the run has to end with an error')
  assert.match(err, pattern)
  assert.equal(await pg.dump(database), dump, 'definitions, rights and rows are as before')
  if (sameBinding) assert.equal(await state(database, binding), 'OLD')
}
const applied = async ({ database, binding }) => {
  const { status, err } = await pg.psql(database, `${binding}${PACKAGE}`)
  assert.equal(status, 0, err)
  assert.equal(await state(database, binding), 'NEW')
}

test('success', async t => {
  await t.test('the package leaves exactly what the seven files leave one after another', async () => {
    for (const [name, options] of [['wide_rights', { rights: 'wide' }], ['no_rights', { rights: 'none' }], ['other_details', { varied: true }]]) {
      const from = await prepare(pg, name, options)
      const single = await pg.copy(from)
      const { objects } = await reference(pg, single)
      const known = new Map(readExpected().objects.map(o => [o.name, o]))
      for (const object of objects) assert.deepEqual(object, known.get(object.name), object.name)
      const absent = [...known.keys()].filter(k => !objects.some(o => o.name === k))
      const profile = name === 'wide_rights' ? 'ALL' : 'NONE'
      assert.deepEqual(absent.sort(), profile === 'ALL' ? [] : ROLES.map(role => `grant sequence ${SEQUENCE} to ${role}`))

      const database = await pg.copy(from)
      await applied({ database, binding: await bind(database, { sequence_rights: profile }) })
      assert.equal(await pg.dump(database), await pg.dump(single), name)
    }
  })

  await t.test('started with files, as the instructions say', async () => {
    const run = await fresh()
    const { stdout } = await pg.exec('mktemp', '-d')
    const files = { 'binding.sql': run.binding, 'phase1-develop.sql': PACKAGE, 'phase1-develop-status.sql': STATUS }
    for (const [name, text] of Object.entries(files)) await pg.write(`${stdout.trim()}/${name}`, text)
    const psql = (...names) => pg.exec('psql', '-h', '127.0.0.1', '-U', 'postgres', '-d', run.database, '-X', '-q', '-A', '-t',
      '-v', 'ON_ERROR_STOP=1', ...names.flatMap(name => ['-f', `${stdout.trim()}/${name}`]))
    await assert.rejects(psql('missing.sql', 'phase1-develop.sql'), /missing\.sql: No such file/)
    assert.equal(await pg.dump(run.database), run.dump)
    await psql('binding.sql', 'phase1-develop.sql')
    assert.match((await psql('binding.sql', 'phase1-develop-status.sql')).stdout, /^-- state: NEW$/m)
  })

  await t.test('blueprints/005 on top: players can be created; the way back restores the state of the package', async () => {
    const run = await fresh()
    await applied(run)
    const after = await pg.dump(run.database)
    const player = handle => `BEGIN; SELECT set_config('request.jwt.claims', '${JSON.stringify({ sub: uuid(5), session_id: uuid(900) })}', true);
      SELECT set_config('request.jwt.claim.sub', '${uuid(5)}', true); -- where auth.uid() of the image looks
      SET LOCAL ROLE authenticated; SELECT public.create_player_v1('1', to_jsonb('${uuid7()}'::text), to_jsonb('${handle}'::text)); COMMIT;`
    await pg.must(run.database, `INSERT INTO auth.sessions (id, user_id, created_at, updated_at)
      VALUES ('${uuid(900)}', '${uuid(5)}', now(), now());`, { user: 'supabase_auth_admin' })
    const checked = async () => (await pg.must(run.database, createPlayerCheck)).split('|')[0]
    assert.equal(await checked(), 'BEFORE_005')
    assert.match((await pg.psql(run.database, player('Synth-New'))).err, /cannot insert a non-DEFAULT value into column "normalized_handle"/)
    await pg.must(run.database, createPlayerMigration)
    assert.equal(await checked(), 'AFTER_005')
    await pg.must(run.database, createPlayerRollback)
    assert.equal(await checked(), 'BEFORE_005')
    await pg.must(run.database, `DELETE FROM auth.sessions;`, { user: 'supabase_auth_admin' })
    assert.equal(await pg.dump(run.database), after, 'exactly the state of the package')
    await pg.must(run.database, createPlayerMigration)
    await pg.must(run.database, `INSERT INTO auth.sessions (id, user_id, created_at, updated_at)
      VALUES ('${uuid(900)}', '${uuid(5)}', now(), now());`, { user: 'supabase_auth_admin' })
    await pg.must(run.database, player('  Synth-NEW '))
    assert.equal(await pg.must(run.database, `SELECT handle, normalized_handle FROM public.game_accounts WHERE user_id = '${uuid(5)}';`), 'Synth-NEW|synth-new')
    assert.match((await pg.psql(run.database, player('synth-new'))).err, /PLAYER_ALREADY_LINKED/)
  })

  await t.test('duration and locks', async t => {
    const { database, binding } = await fresh()
    const probe = name => `SELECT '${name}', clock_timestamp(), coalesce((SELECT string_agg(c.relname, ' ' ORDER BY c.relname)
      FROM pg_locks l JOIN pg_class c ON c.oid = l.relation JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE l.pid = pg_backend_pid() AND l.mode = 'AccessExclusiveLock' AND c.relkind = 'r'
        AND NOT EXISTS (SELECT 1 FROM pg_temp.package_expected e WHERE e.is_new AND e.name = format('relation %I.%I', n.nspname, c.relname))
        AND n.nspname IN ('public', 'private', 'auth')), '-');`
    let text = inject(`-- ${'='.repeat(75)}\n-- Step 1 of`, probe('before the steps'))
    for (let step = 1; step <= STEPS; step++) text = inject(endOf(step), probe(`step ${step}`), text)
    text = text.replace(/COMMIT;\n$/, `${probe('final checks')}\nCOMMIT;\nSELECT 'commit', clock_timestamp(), '-';\n`)
      .replace('BEGIN;\n', `SELECT 'start', clock_timestamp(), '-';\nBEGIN;\n`)
    const lines = (await pg.must(database, `${binding}${text}`)).split('\n').map(line => line.split('|'))
    assert.equal(lines.length, STEPS + 4)
    const at = line => Date.parse(line[1].replace(' ', 'T').replace(/(\.\d{3})\d*/, '$1').replace(/([+-]\d\d)$/, '$1:00'))
    lines.slice(1).forEach((line, i) => t.diagnostic(`${line[0]}: ${at(line) - at(lines[i])} ms, tables closed for reading: ${line[2]}`))
    t.diagnostic(`whole transaction: ${at(lines.at(-1)) - at(lines[0])} ms`)
    assert.ok(at(lines.at(-1)) - at(lines[0]) < 60_000)
  })

  await t.test('a second start changes nothing', async () => {
    const run = await fresh()
    await applied(run)
    const dump = await pg.dump(run.database)
    await stops({ ...run, dump }, PACKAGE, /VECTOR_PACKAGE_REFUSED: ALREADY_APPLIED/, { sameBinding: false })
    assert.equal(await state(run.database, run.binding), 'NEW')
  })
})

test('an error after each step takes everything back', async t => {
  for (let step = 1; step <= STEPS; step++) {
    await t.test(`step ${step}`, async () => stops(await fresh(),
      inject(endOf(step), `DO $$ BEGIN RAISE EXCEPTION 'SYNTHETIC_ERROR_${step}'; END $$;`), new RegExp(`SYNTHETIC_ERROR_${step}`)))
  }
  await t.test('also when the client does not stop at the error', async () => {
    const run = await fresh()
    const text = `\\set ON_ERROR_STOP 0\n${inject(endOf(4), 'SELECT 1/0;')}`
    const { err } = await pg.psql(run.database, `${run.binding}${text}`)
    assert.match(err, /division by zero[\s\S]*current transaction is aborted/)
    assert.equal(await pg.dump(run.database), run.dump)
    assert.equal(await state(run.database, run.binding), 'OLD')
  })
  await t.test('and the same start works afterwards', async () => {
    const run = await fresh()
    await stops(run, inject(endOf(7), 'SELECT 1/0;'), /division by zero/)
    await applied(run)
  })
})

test('a violated final condition takes everything back', async t => {
  const cases = {
    'previous ownership row removed': [`ALTER TABLE public.user_blueprint_ownership DISABLE TRIGGER USER;
      DELETE FROM public.user_blueprint_ownership WHERE user_id = '${uuid(1)}';
      ALTER TABLE public.user_blueprint_ownership ENABLE TRIGGER USER;`, /ROWS_CHANGED \{public\.user_blueprint_ownership\}/],
    'previous lot changed': ['UPDATE public.inventory SET amount = amount + 1 WHERE id = 1;', /ROWS_CHANGED \{public\.inventory\}/],
    'crew membership removed': [`DELETE FROM public.group_members WHERE user_id = '${uuid(4)}';`, /ROWS_CHANGED \{public\.group_members\}/],
    'nickname changed': [`UPDATE public.profiles SET nickname = 'other_name' WHERE id = '${uuid(1)}';`, /ROWS_CHANGED \{public\.profiles\}/],
    'lot assigned and shared': [`UPDATE public.inventory i SET is_private = false, game_account_id =
      (SELECT id FROM public.game_accounts ga WHERE ga.user_id = i.user_id);`, /LOT_SHARED_OR_ASSIGNED/],
    'player membership derived': [`INSERT INTO public.player_group_memberships (group_id, user_id, game_account_id, joined_at)
      SELECT '${uuid(101)}', user_id, id, now() FROM public.game_accounts WHERE user_id = '${uuid(1)}';`, /NOT_EMPTY public\.player_group_memberships/],
    'desktop client registered': ['INSERT INTO private.blueprint_desktop_client (client_id) VALUES (gen_random_uuid());', /NOT_EMPTY private\.blueprint_desktop_client/],
    'release opened': [`SELECT private.blueprint_window_open((SELECT version FROM public.scmdb_blueprint_datasets WHERE status = 'ACTIVE'),
      now() + interval '1 day', 'synthetic');`, /NOT_EMPTY private\.blueprint_release_windows/],
    'RSI check enabled': ['UPDATE private.player_verification_settings SET enabled_since = now();', /RSI_CHECK_ENABLED/],
    'table readable': ['GRANT SELECT ON public.inventory TO authenticated;', /STRUCTURE_NOT_AS_REVIEWED|UNEXPECTED_CHANGE|STILL_THERE/],
    'one column readable': ['GRANT SELECT (material) ON public.inventory TO anon;', /STILL_THERE|UNEXPECTED_CHANGE/],
    'RLS off on a new table': ['ALTER TABLE public.player_blueprint_states DISABLE ROW LEVEL SECURITY;', /STRUCTURE_NOT_AS_REVIEWED/],
    'constraint missing': ['ALTER TABLE public.inventory DROP CONSTRAINT inventory_unassigned_is_private;', /STRUCTURE_NOT_AS_REVIEWED/],
    'previous index missing': ['DROP INDEX public.group_members_user_idx;', /UNEXPECTED_REMOVAL/],
    'extra table': ['CREATE TABLE public.surprise (id integer);', /UNEXPECTED_CHANGE/],
    'previous function open': [`CREATE OR REPLACE FUNCTION public.mark_blueprint_owned(p_blueprint_id uuid) RETURNS void
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ BEGIN END $$;`, /STRUCTURE_NOT_AS_REVIEWED/],
    'desktop check replaced': [`DO $$ BEGIN EXECUTE replace(pg_get_functiondef('public.prepare_blueprint_sync_v1(jsonb)'::regprocedure),
      'private.blueprint_desktop_actor()', 'private.blueprint_actor(false)'); END $$;`, /STRUCTURE_NOT_AS_REVIEWED/],
  }
  for (const [name, [change, pattern]] of Object.entries(cases)) {
    await t.test(name, async () => stops(await fresh(), inject(`-- ${'='.repeat(75)}\n${AFTER}`, change), pattern))
  }
  // The direct questions of part 3 have to hold on their own, without part 1.
  const direct = {
    'one column readable': /DIRECT_ACCESS/, 'table readable': /DIRECT_ACCESS/, 'RLS off on a new table': /RLS_OFF/,
    'previous function open': /PREVIOUS_FUNCTION_OPEN/, 'desktop check replaced': /WATCHER_CHECK_MISSING/,
  }
  const [head, tail] = PACKAGE.split(AFTER)
  const part = title => tail.indexOf(title)
  const withoutComparison = `${head}${AFTER}${tail.slice(0, part('-- 1. Structure:'))}\n${tail.slice(part('-- 2. Rows:'))}`
  for (const [name, pattern] of Object.entries(direct)) {
    await t.test(`${name}, asked directly`, async () =>
      stops(await fresh(), inject(`-- ${'='.repeat(75)}\n${AFTER}`, cases[name][0], withoutComparison), pattern))
  }
})

test('rights on the sequence of the verification events: none or all three, as confirmed', async t => {
  // Bit n stands for role n: 0 is none of the rights, 7 is all three.
  const subsets = Array.from({ length: 8 }, (_, bits) => ROLES.filter((_, n) => bits & (1 << n)))
  const name = roles => roles.join(' and ') || 'nobody'
  const other = profile => (profile === 'ALL' ? 'NONE' : 'ALL')
  /** The delivered package meets a target whose default privileges give these roles the rights. */
  const target = async (roles, profile) => {
    const database = await pg.copy(start)
    if (roles.length) await pg.must(database, `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO ${roles.join(', ')};`)
    return { database, binding: await bind(database, { sequence_rights: profile }), dump: await pg.dump(database) }
  }
  const refused = (roles, profile) => t.test(`${name(roles)}, confirmed ${profile}: refused, everything as before`, async () =>
    stops(await target(roles, profile), PACKAGE, new RegExp(`VECTOR_PACKAGE_FAILED: SEQUENCE_RIGHTS ${roles.length} of 3, confirmed ${profile}`)))

  for (const roles of subsets) {
    if (roles.length > 0 && roles.length < 3) for (const profile of ['NONE', 'ALL']) await refused(roles, profile)
  }
  for (const [roles, profile] of [[subsets[0], 'NONE'], [subsets[7], 'ALL']]) {
    await refused(roles, other(profile))
    const run = await target(roles, profile)
    await t.test(`${name(roles)}, confirmed ${profile}: applied`, () => applied(run))
    const now = async binding => state(run.database, binding)
    const reset = `REVOKE ALL ON SEQUENCE ${SEQUENCE} FROM ${ROLES.join(', ')};`
    const allow = to => (to.length ? `GRANT ALL ON SEQUENCE ${SEQUENCE} TO ${to.join(', ')};` : '')
    await t.test(`after ${profile}: every later change of these rights is unclear`, async () => {
      for (const later of subsets) {
        await pg.must(run.database, reset + allow(later))
        const whole = later.length === 0 || later.length === 3
        assert.equal(await now(run.binding), later.length === roles.length ? 'NEW' : 'UNCLEAR', name(later))
        assert.equal(await now(''), `UNBOUND ${whole ? 'NEW' : 'UNCLEAR'}`, name(later))
      }
      for (const form of ['GRANT USAGE', 'GRANT ALL']) {
        const option = form === 'GRANT ALL' ? ' WITH GRANT OPTION' : ''
        await pg.must(run.database, `${reset}${ROLES.map(role => `${form} ON SEQUENCE ${SEQUENCE} TO ${role}${option};`).join('')}`)
        assert.equal(await now(run.binding), 'UNCLEAR', `all three with ${form}${option}`)
        assert.equal(await now(''), 'UNBOUND UNCLEAR')
      }
      await pg.must(run.database, `${reset}${allow(roles)}GRANT ALL ON SEQUENCE ${SEQUENCE} TO PUBLIC;`)
      assert.equal(await now(run.binding), 'UNCLEAR', 'PUBLIC is none of the three')
    })
  }
  await t.test('an earlier binding without this confirmation never says NEW', async () => {
    const run = await fresh()
    await applied(run)
    assert.equal(await state(run.database, `${run.binding}RESET vector.package_sequence_rights;\n`), 'UNCLEAR')
  })
  await t.test('all three in another form: refused', async () => stops(await fresh({ sequence_rights: 'ALL' }),
    inject(endOf(4), `GRANT USAGE ON SEQUENCE ${SEQUENCE} TO ${ROLES.join(', ')};`), /STRUCTURE_NOT_AS_REVIEWED/))
})

test('refused before the first step', async t => {
  const refused = code => new RegExp(`VECTOR_PACKAGE_REFUSED: ${code}`)
  for (const name of ['build', 'target', 'write_pause', 'role', 'database', 'system', 'structure', 'rest', 'rows', 'ownership_rows', 'lots', 'sequence_rights']) {
    await t.test(`no ${name}`, async () => {
      const run = await fresh()
      await stops({ ...run, binding: `${run.binding}RESET vector.package_${name};\n` }, PACKAGE, refused(`BINDING_MISSING \\{${name}\\}`), { sameBinding: false })
    })
  }
  await t.test('no binding at all', async () =>
    stops({ ...await fresh(), binding: '' }, PACKAGE, refused('BINDING_MISSING'), { sameBinding: false }))
  const wrong = {
    build: ['0000000000000000', 'BINDING_OF_ANOTHER_BUILD'], target: ['PRODUCTION', 'TARGET_NOT_CONFIRMED'],
    write_pause: ['PLANNED', 'WRITE_PAUSE_NOT_CONFIRMED'], database: ['another', 'WRONG_TARGET'], system: ['1', 'WRONG_TARGET'],
    role: ['supabase_admin', 'WRONG_ROLE'], structure: ['0', 'STRUCTURE_CHANGED'], rest: ['0', 'STRUCTURE_CHANGED'],
    rows: ['0', 'ROWS_CHANGED'], ownership_rows: [OWNERSHIP_ROWS + 1, 'UNEXPECTED_COUNTS'], lots: [LOTS - 1, 'UNEXPECTED_COUNTS'],
    sequence_rights: ['SOME', 'SEQUENCE_RIGHTS_NOT_CONFIRMED'],
  }
  for (const [name, [value, code]] of Object.entries(wrong)) {
    await t.test(`another ${name}`, async () => stops(await fresh({ [name]: value }), PACKAGE, refused(code), { sameBinding: false }))
  }
  await t.test('the binding of another database', async () => {
    const [one, two] = [await fresh(), await fresh()]
    await stops({ ...two, binding: one.binding }, PACKAGE, refused('WRONG_TARGET'), { sameBinding: false })
  })
  await t.test('signed in with another role', async () =>
    stops(await fresh(), PACKAGE, refused('WRONG_ROLE'), { options: { user: 'supabase_admin' } }))
  await t.test('role only assumed', async () => stops(await fresh(), `SET ROLE postgres;\n${PACKAGE}`,
    refused('WRONG_ROLE'), { options: { user: 'supabase_admin' } }))
  await t.test('inside a transaction that already wrote', async () => stops(await fresh(),
    `BEGIN; UPDATE public.profiles SET updated_at = now();\n${PACKAGE}`, refused('TRANSACTION_NOT_FRESH')))

  const changed = async (sql, code, options) => {
    const run = await fresh()
    await pg.must(run.database, sql, options)
    await stops({ ...run, dump: await pg.dump(run.database) }, PACKAGE, refused(code), { sameBinding: false })
    return run
  }
  await t.test('right missing', () => changed('REVOKE DELETE ON auth.sessions FROM postgres;', 'RIGHTS_MISSING .*DELETE on auth.sessions', { user: 'supabase_auth_admin' }))
  await t.test('table of another owner', () => changed('ALTER TABLE public.inventory OWNER TO supabase_admin;', 'RIGHTS_MISSING .*ownership of (public\\.)?inventory', { user: 'supabase_admin' }))
  await t.test('row written after the binding', () => changed(`UPDATE public.profiles SET nickname = 'later' WHERE id = '${uuid(6)}';`, 'ROWS_CHANGED'))
  await t.test('account created after the binding', () => changed(`INSERT INTO auth.users (id) VALUES ('${uuid(7)}');`, 'ROWS_CHANGED', { user: 'supabase_auth_admin' }))
  await t.test('structure changed after the binding', () => changed('CREATE INDEX later ON public.groups (name);', 'STRUCTURE_CHANGED'))
  for (let step = 1; step < STEPS; step++) {
    await t.test(`partial state: ${step} of ${STEPS} files applied`, async () => {
      const run = await changed(readInputs().slice(0, step).map(i => i.text).join('\n'), 'PARTIAL_STATE')
      assert.equal(await state(run.database, run.binding), 'UNCLEAR')
      assert.match(await pg.must(run.database, STATUS), /^-- state: UNBOUND UNCLEAR$/m)
    })
  }
  await t.test('partial state: only the last file missing something', async () => {
    const run = await fresh()
    await applied(run)
    await pg.must(run.database, 'DROP FUNCTION public.get_inventory_materials_v1(jsonb);')
    await stops({ ...run, dump: await pg.dump(run.database) }, PACKAGE, refused('PARTIAL_STATE'), { sameBinding: false })
    assert.equal(await state(run.database, run.binding), 'UNCLEAR')
  })
})

test('locks of others', async t => {
  const conflict = (hold, name) => t.test(name, async () => {
    const run = await fresh()
    const other = pg.session(run.database)
    other.send(`BEGIN; ${hold}; SELECT 'HELD';\n`)
    await other.until('HELD')
    const begun = performance.now()
    await stops(run, PACKAGE, /canceling statement due to lock timeout/)
    assert.ok(performance.now() - begun < 30_000, 'waits 3 seconds, not longer')
    await other.end('ROLLBACK;\n')
    await applied(run)
  })
  await conflict(`UPDATE public.profiles SET updated_at = now()`, 'an open write')
  await conflict('SELECT count(*) FROM public.inventory', 'an open read of a table that changes')
  await t.test('two starts at the same time', async () => {
    const run = await fresh()
    const first = pg.session(run.database)
    first.send(`${run.binding}${UNFINISHED}`)
    await first.until('HELD')
    assert.equal(await state(run.database, run.binding), 'RUNNING')
    const second = await pg.psql(run.database, `${run.binding}${PACKAGE}`)
    assert.match(second.err, /VECTOR_PACKAGE_REFUSED: ALREADY_RUNNING/)
    assert.equal((await first.end('COMMIT;\n')).status, 0)
    assert.equal(await state(run.database, run.binding), 'NEW')
  })
  await t.test('a stalled client ends the transaction by itself', async () => {
    const run = await fresh()
    const stalled = pg.session(run.database)
    stalled.send(`${run.binding}${UNFINISHED.replace(/SELECT 'HELD';\n$/, "SET LOCAL idle_in_transaction_session_timeout = '1s';\n$&")}`)
    await stalled.until('HELD')
    await new Promise(r => setTimeout(r, 1500))
    assert.notEqual((await stalled.end('COMMIT;\n')).status, 0)
    assert.equal(await pg.dump(run.database), run.dump)
    assert.equal(await state(run.database, run.binding), 'OLD')
  })
})

test('lost connection: only reading decides', async t => {
  const admin = sql => pg.must('template1', sql, { user: 'supabase_admin' })
  /** Waits until this many server sessions of the client fulfil the condition, well below the time limits of the package. */
  const sessions = async (app, count, condition = 'true') => {
    for (const end = performance.now() + 20_000; performance.now() < end;) {
      if (await admin(`SELECT count(*) FROM pg_stat_activity WHERE application_name = '${app}' AND ${condition};`) === String(count)) return
      await new Promise(r => setTimeout(r, 50))
    }
    assert.fail(`sessions of ${app}: not ${count} with ${condition}`)
  }
  const kill = async app => {
    const { stdout } = await pg.exec('sh', '-c', `for p in /proc/[0-9]*; do
      if grep -q 'PGAPPNAME=${app}' $p/environ 2>/dev/null; then kill -9 "\${p#/proc/}" && echo killed; fi; done; true`)
    assert.equal(stdout.trim(), 'killed')
  }

  await t.test('before COMMIT: previous state', async () => {
    const run = await fresh()
    const session = pg.session(run.database, { app: 'lost_before' })
    session.send(`${run.binding}${UNFINISHED}`)
    await session.until('HELD')
    assert.equal(await state(run.database, run.binding), 'RUNNING')
    await kill('lost_before')
    await sessions('lost_before', 0)
    assert.equal(await state(run.database, run.binding), 'OLD')
    assert.equal(await pg.dump(run.database), run.dump)
  })
  await t.test('during COMMIT, without an answer: running first, then the new state', async () => {
    const run = await fresh()
    const session = pg.session(run.database, { app: 'lost_during' })
    session.send(`${run.binding}${UNFINISHED}`)
    await session.until('HELD')
    // The server writes the COMMIT and then waits for a replica that does not
    // exist, so the client is cut off exactly in between.
    await admin(`ALTER SYSTEM SET synchronous_standby_names = 'nobody';`)
    await admin('SELECT pg_reload_conf();')
    try {
      await new Promise(r => setTimeout(r, 500))
      session.send('COMMIT;\n')
      await sessions('lost_during', 1, `wait_event = 'SyncRep'`)
      await kill('lost_during')
      assert.notEqual((await session.closed).status, 0)
      assert.equal(await state(run.database, run.binding), 'RUNNING')
    } finally {
      await admin('ALTER SYSTEM RESET synchronous_standby_names;')
      await admin('SELECT pg_reload_conf();')
    }
    await sessions('lost_during', 0)
    assert.equal(await state(run.database, run.binding), 'NEW')
    const { err } = await pg.psql(run.database, `${run.binding}${PACKAGE}`)
    assert.match(err, /ALREADY_APPLIED/)
  })
  await t.test('a new state in which something was written is unclear', async () => {
    const run = await fresh()
    await applied(run)
    await pg.must(run.database, `UPDATE public.profiles SET nickname = 'later' WHERE id = '${uuid(6)}';`)
    assert.equal(await state(run.database, run.binding), 'UNCLEAR')
  })
  await t.test('the status file cannot write', async () => {
    const { database } = await fresh()
    const text = STATUS.replace('WITH expected AS', 'UPDATE public.profiles SET updated_at = now();\nWITH expected AS')
    assert.match((await pg.psql(database, text)).err, /read-only transaction/)
  })
})
