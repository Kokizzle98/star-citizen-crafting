// An isolated PostgreSQL 17 for the tests of the DEVELOP package: one throw-away
// container without network, with synthetic data only. The image brings the role
// split of a hosted project: `postgres` runs migrations and is no superuser.
// Every case gets its own copy of the prepared database.

import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import { crewContractFixture, migration, uuid } from '../../blueprint-db-fixture.mjs'
import { catalogSeed, identityContractFixture } from '../../blueprint-sync-fixture.mjs'
import { crewHostedFixture } from '../../crew-management-fixture.mjs'
import { inventoryHostedFixture, inventoryMigrations } from '../../inventory-local-fixture.mjs'

const run = promisify(execFile)
export const IMAGE = process.env.VECTOR_PG17_IMAGE ?? 'supabase/postgres:17.11.0.003'
export const OWNERSHIP_ROWS = 16
export const LOTS = 11

// The columns of Supabase Auth the migrations read, owned by its own role.
const authFixture = `
  ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS banned_until timestamptz;
  CREATE TABLE IF NOT EXISTS auth.sessions (
    id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    created_at timestamptz, updated_at timestamptz, refreshed_at timestamp, not_after timestamptz, oauth_client_id uuid
  );
`
// Details in which a hosted table may differ from the fixture. The package has to keep them.
const variation = `
  ALTER TABLE public.inventory ADD COLUMN note text;
  DROP POLICY inventory_own ON public.inventory;
  CREATE POLICY synthetic_read ON public.inventory FOR SELECT TO authenticated USING (user_id = auth.uid());
  CREATE POLICY synthetic_delete ON public.inventory FOR DELETE TO authenticated USING (user_id = auth.uid());
  REVOKE INSERT, UPDATE ON public.inventory FROM authenticated;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated, service_role;
`
const accounts = [1, 2, 3, 4, 5, 6]
const list = (n, row) => Array.from({ length: n }, (_, i) => row(i)).join(',\n')
const seed = `
  INSERT INTO public.profiles (id, nickname) VALUES ${list(6, i => `('${uuid(i + 1)}', 'pilot_${i + 1}')`)};
  INSERT INTO public.groups (id, name, created_by_user_id, archived_at) VALUES
    ('${uuid(101)}', 'Synthetic One', '${uuid(1)}', NULL), ('${uuid(102)}', 'Synthetic Two', '${uuid(2)}', NULL),
    ('${uuid(103)}', 'Synthetic Old', '${uuid(3)}', now());
  INSERT INTO public.group_members (group_id, user_id, role) VALUES
    ('${uuid(101)}', '${uuid(1)}', 'OWNER'), ('${uuid(101)}', '${uuid(2)}', 'MEMBER'), ('${uuid(101)}', '${uuid(3)}', 'ADMIN'),
    ('${uuid(102)}', '${uuid(2)}', 'OWNER'), ('${uuid(103)}', '${uuid(3)}', 'OWNER'), ('${uuid(103)}', '${uuid(4)}', 'MEMBER');
  INSERT INTO public.user_settings (user_id, active_group_id) VALUES ('${uuid(1)}', '${uuid(101)}'), ('${uuid(2)}', '${uuid(102)}');
  INSERT INTO public.group_invites (group_id, invited_user_id, invited_by_user_id) VALUES ('${uuid(101)}', '${uuid(5)}', '${uuid(1)}');
  INSERT INTO public.crew_audit_log (group_id, actor_user_id, action) VALUES ('${uuid(101)}', '${uuid(1)}', 'CREW_CREATED');
  INSERT INTO public.game_accounts (user_id, game_code, handle, normalized_handle, verification_status, is_primary, verified_at)
    VALUES ${list(4, i => `('${uuid(i + 1)}', 'STAR_CITIZEN', 'Synthetic-${i + 1}', 'synthetic-${i + 1}',
      '${i ? 'UNVERIFIED' : 'VERIFIED'}', true, ${i ? 'NULL' : 'now()'})`)};
  ${catalogSeed}
  INSERT INTO public.user_blueprint_ownership (user_id, blueprint_id, provenance)
    SELECT u.id, b.id, 'MANUAL' FROM public.profiles u CROSS JOIN public.blueprints b ORDER BY u.id, b.id LIMIT ${OWNERSHIP_ROWS};
  INSERT INTO public.inventory (user_id, player_name, material, amount, amount_micro_scu, input_unit, quality, location_id)
    SELECT ('00000000-0000-4000-8000-' || lpad((n % 4 + 1)::text, 12, '0'))::uuid, 'pilot_' || (n % 4 + 1), 'Agricium',
      n, n * 1000000, 'SCU', n, (SELECT id FROM public.inventory_locations WHERE NOT is_system LIMIT 1)
    FROM generate_series(1, ${LOTS}) n;
`

export async function startPostgres17() {
  const name = `vector-package-${randomBytes(4).toString('hex')}`
  await run('docker', ['run', '-d', '--rm', '--name', name, '--network', 'none', '--tmpfs', '/var/lib/postgresql/data',
    '-e', `POSTGRES_PASSWORD=${randomBytes(12).toString('hex')}`, IMAGE], { maxBuffer: 1 << 26 })
  const pg = {
    name,
    /** Runs psql as the instructions describe it; never throws. */
    psql(database, text, { user = 'postgres', args = [] } = {}) {
      return new Promise(resolve => {
        const child = spawn('docker', ['exec', '-i', name, 'psql', '-h', '127.0.0.1', '-U', user, '-d', database,
          '-XqAt', '-v', 'ON_ERROR_STOP=1', ...args])
        let out = '', err = ''
        child.stdout.on('data', c => { out += c })
        child.stderr.on('data', c => { err += c })
        child.stdin.on('error', () => {}) // psql ended early; its status says why
        child.on('close', status => resolve({ status, out, err }))
        child.stdin.end(text)
      })
    },
    async must(database, text, options) {
      const { status, out, err } = await pg.psql(database, text, options)
      if (status !== 0) throw new Error(err)
      return out.trim()
    },
    /** A session that stays open: `send` text, `until` something is printed, `end` with a last statement. */
    session(database, { user = 'postgres', app = 'held' } = {}) {
      const child = spawn('docker', ['exec', '-i', '-e', `PGAPPNAME=${app}`, name, 'psql', '-h', '127.0.0.1', '-U', user,
        '-d', database, '-XqAt', '-v', 'ON_ERROR_STOP=1'])
      let out = '', err = ''
      child.stdout.on('data', c => { out += c })
      child.stderr.on('data', c => { err += c })
      child.stdin.on('error', () => {})
      const closed = new Promise(resolve => child.on('close', status => resolve({ status, out, err })))
      return {
        send: text => child.stdin.write(text),
        async until(text) {
          for (const end = performance.now() + 30_000; !out.includes(text);) {
            if (child.exitCode !== null || performance.now() > end) throw new Error(err || `session did not reach ${text}`)
            await new Promise(r => setTimeout(r, 20))
          }
        },
        end: text => { child.stdin.end(text); return closed },
        closed,
      }
    },
    exec: (...args) => run('docker', ['exec', name, ...args], { maxBuffer: 1 << 28 }),
    write: (file, text) => new Promise((resolve, reject) => {
      const child = spawn('docker', ['exec', '-i', name, 'sh', '-c', `cat > '${file}'`])
      child.on('close', status => (status === 0 ? resolve() : reject(new Error(`${file} not written`))))
      child.stdin.end(text)
    }),
    /** Definitions, rights and rows as pg_dump writes them, read by a new session. */
    async dump(database) {
      const { stdout } = await pg.exec('pg_dump', '-h', '127.0.0.1', '-U', 'supabase_admin', '-d', database,
        '-n', 'public', '-n', 'private', '-n', 'auth')
      return stdout.split('\n').filter(line => !/^\\(un)?restrict /.test(line)).join('\n')
    },
    copies: 0,
    async copy(from) {
      const database = `case_${++pg.copies}`
      await pg.must('template1', `CREATE DATABASE ${database} TEMPLATE ${from} OWNER postgres;`, { user: 'supabase_admin' })
      return database
    },
    stop: () => run('docker', ['rm', '-f', name]).catch(() => {}),
  }
  try {
    // The image starts the server once for its own setup and then again.
    for (let i = 0; ; i++) {
      const { stdout, stderr } = await run('docker', ['logs', name], { maxBuffer: 1 << 26 })
      if ((stdout + stderr).split('ready to accept connections').length > 2
        && (await pg.psql('postgres', 'SELECT 1;')).status === 0) break
      if (i > 240) throw new Error('PostgreSQL did not start')
      await new Promise(r => setTimeout(r, 250))
    }
    // Background workers of the image stay connected to `postgres`, so the
    // copies are made from a copy of it, taken in a moment without them.
    for (let i = 0; ; i++) {
      const { status, err } = await pg.psql('template1', `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'postgres';
        CREATE DATABASE untouched TEMPLATE postgres OWNER postgres;`, { user: 'supabase_admin' })
      if (status === 0) break
      if (i > 40) throw new Error(err)
      await new Promise(r => setTimeout(r, 100))
    }
    return pg
  } catch (error) {
    await pg.stop()
    throw error
  }
}

/**
 * The database before phase 1. `rights`: the project's default privileges, which
 * must not decide the result: 'wide' gives everything to every application role.
 */
export async function prepare(pg, name, { rights = 'wide', varied = false } = {}) {
  await pg.must('template1', `CREATE DATABASE ${name} TEMPLATE untouched OWNER postgres;`, { user: 'supabase_admin' })
  await pg.must(name, authFixture, { user: 'supabase_auth_admin' })
  await pg.must(name, `INSERT INTO auth.users (id) VALUES ${accounts.map(n => `('${uuid(n)}')`).join(', ')};`, { user: 'supabase_auth_admin' })
  const steps = [crewContractFixture, migration, identityContractFixture, crewHostedFixture, inventoryHostedFixture,
    ...inventoryMigrations.slice(0, 4), ...(varied ? [variation] : []), seed]
  if (rights === 'none') {
    steps.splice(1, 0, `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated, service_role;`)
  }
  for (const step of steps) await pg.must(name, step)
  return name
}
