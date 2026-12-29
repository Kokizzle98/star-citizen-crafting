// Starts a throw-away local copy of the hosted building blocks: PostgreSQL,
// Supabase Auth and PostgREST, behind one address like a Supabase project.
// Nothing here can reach a hosted project; every value is created per run.
//
// Needed programs (paths by environment variable, see README.md):
//   VECTOR_PG_BIN         directory with initdb, pg_ctl and psql, or
//   VECTOR_PG_IMAGE       the Docker image supabase/postgres:17.x (Linux). The sessions of
//                         PostgREST then load safeupdate, as in a hosted project.
//   VECTOR_POSTGREST_BIN  postgrest program
//   VECTOR_AUTH_DIR       directory with the `auth` program and `migrations/`

import { execFile, spawn } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { chmod, chown, mkdtemp, readdir, rm } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { crewContractFixture, migration } from '../../blueprint-db-fixture.mjs'
import { catalogSeed, contentSessionMigration, createPlayerMigration, hotfixMigration, identityContractFixture, indexMigration, openWindow, publicationMigration, safeUpdateMigration, syncMigration, syncSwitchMigration, syncWindowMigration, verificationMigration } from '../../blueprint-sync-fixture.mjs'
import { archivedCrewMigration, crewHostedFixture, crewMigration } from '../../crew-management-fixture.mjs'
import { inventoryHostedFixture, inventoryMigrations } from '../../inventory-local-fixture.mjs'

const run = promisify(execFile)
const required = name => process.env[name] ?? (() => { throw new Error(`${name} is not set, see README.md`) })()

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer().once('error', reject)
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)) })
})

async function waitFor(url, what) {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(url)).status < 500) return } catch { /* not listening yet */ }
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error(`${what} did not start`)
}

const literal = v => v === null || v === undefined ? 'NULL' : `'${String(v).replaceAll("'", "''")}'`
const bind = (text, params = []) => text.replace(/\$(\d+)/g, (_, n) => literal(params[n - 1]))

/**
 * `previous: true` starts before migration 002, to test the switch with `migrate`.
 * `corrected: false` leaves out blueprints/005, the state of DEVELOP after phase 1.
 * `hotfix: false` leaves out blueprints/007, a server that takes finds from LIVE only.
 * `publication: true` adds blueprints/006 and 008, the state of DEVELOP with the automatic publication.
 * `index: true` adds blueprints/009 as well.
 * `content: true` adds blueprints/010 as well.
 */
export async function startStack({
  gatewayPort, siteUrl = 'http://127.0.0.1:3000', seedCatalog = true, previous = false, corrected = true, hotfix = corrected, content = false, index = content, publication = index,
} = {}) {
  const image = process.env.VECTOR_PG_IMAGE
  const pgBin = image ? null : required('VECTOR_PG_BIN')
  const postgrest = required('VECTOR_POSTGREST_BIN')
  const authDir = required('VECTOR_AUTH_DIR')
  const dir = await mkdtemp(path.join(tmpdir(), 'vector-stack-'))
  const [pgPort, authPort, restPort] = [await freePort(), await freePort(), await freePort()]
  const children = []
  const secret = randomBytes(32).toString('hex')

  // PostgreSQL refuses to run as root; then its own system account is used.
  const asRoot = process.getuid?.() === 0
  const container = image && path.basename(dir).toLowerCase()
  const data = image ? '/pg/data' : path.join(dir, 'data')
  const logs = image ? '/pg' : dir
  if (image) {
    // The address is this machine's, so the other programs find it like a local server.
    await run('docker', ['run', '-d', '--rm', '--name', container, '--network', 'host', '--tmpfs', '/pg:uid=100,gid=101,mode=700',
      '--entrypoint', 'sleep', image, 'infinity'], { maxBuffer: 1 << 26 })
  }
  const pg = (program, args) => image ? run('docker', ['exec', '-u', 'postgres', container, program, ...args]) : asRoot
    ? run('runuser', ['-u', 'postgres', '--', path.join(pgBin, program), ...args], { cwd: dir })
    : run(path.join(pgBin, program), args, { cwd: dir })
  if (asRoot && !image) {
    const { stdout } = await run('id', ['-u', 'postgres'])
    await chown(dir, Number(stdout), -1)
  }
  await chmod(dir, 0o755)

  const psqlArgs = (user, db = 'postgres') =>
    ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', String(pgPort), '-U', user, '-d', db]
  const psql = user => image ? spawn('docker', ['exec', '-i', container, 'psql', ...psqlArgs(user)])
    : spawn(path.join(pgBin, 'psql'), psqlArgs(user))
  async function script(user, text) {
    const child = psql(user)
    let out = '', err = ''
    child.stdout.on('data', c => { out += c })
    child.stderr.on('data', c => { err += c })
    child.stdin.end(text)
    const status = await new Promise(resolve => child.on('close', resolve))
    if (status !== 0) throw new Error(err)
    return out
  }

  const stop = async () => {
    gateway?.closeAllConnections()
    gateway?.close()
    for (const child of children) child.kill()
    if (image) await run('docker', ['rm', '-f', container]).catch(() => {})
    else await pg('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']).catch(() => {})
    await rm(dir, { recursive: true, force: true })
  }
  let gateway

  try {
    await pg('initdb', ['-D', data, '-U', 'supabase_admin', '-A', 'trust', '-E', 'UTF8', '--locale', 'C', '--no-sync'])
    await pg('pg_ctl', ['-D', data, '-w', '-l', path.join(logs, 'pg.log'), '-o',
      `-p ${pgPort} -c listen_addresses=127.0.0.1 -c unix_socket_directories=${logs} -c fsync=off`, 'start'])

    // The same role split as in a hosted project: migrations run as `postgres`,
    // which is no superuser and does not own the auth schema.
    await script('supabase_admin', `
      CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
      CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE BYPASSRLS;
      CREATE ROLE authenticator LOGIN NOINHERIT; GRANT anon, authenticated, service_role TO authenticator;
      CREATE ROLE supabase_auth_admin LOGIN NOINHERIT CREATEROLE;
      ALTER ROLE supabase_auth_admin SET search_path = auth;
      CREATE SCHEMA auth AUTHORIZATION supabase_auth_admin;
      GRANT USAGE ON SCHEMA auth TO postgres, anon, authenticated, service_role;
      GRANT CREATE ON DATABASE postgres TO postgres, supabase_auth_admin;
      ALTER SCHEMA public OWNER TO postgres;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      ${image ? 'ALTER ROLE authenticator SET session_preload_libraries = safeupdate;' : ''}`)

    const authEnv = {
      PATH: process.env.PATH,
      GOTRUE_DB_DRIVER: 'postgres', DB_NAMESPACE: 'auth', GOTRUE_DB_MIGRATIONS_PATH: path.join(authDir, 'migrations'),
      DATABASE_URL: `postgres://supabase_auth_admin@127.0.0.1:${pgPort}/postgres?sslmode=disable`,
      GOTRUE_API_HOST: '127.0.0.1', PORT: String(authPort), API_EXTERNAL_URL: `http://127.0.0.1:${authPort}`,
      GOTRUE_SITE_URL: siteUrl, GOTRUE_LOG_LEVEL: 'error',
      GOTRUE_JWT_SECRET: secret, GOTRUE_JWT_EXP: '3600', GOTRUE_JWT_AUD: 'authenticated',
      GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated', GOTRUE_JWT_ADMIN_ROLES: 'service_role',
      GOTRUE_EXTERNAL_EMAIL_ENABLED: 'true', GOTRUE_MAILER_AUTOCONFIRM: 'true', GOTRUE_DISABLE_SIGNUP: 'true',
      GOTRUE_OAUTH_SERVER_ENABLED: 'true', GOTRUE_OAUTH_SERVER_ALLOW_DYNAMIC_REGISTRATION: 'false',
      GOTRUE_OAUTH_SERVER_AUTHORIZATION_PATH: '/oauth/consent',
    }
    await run(path.join(authDir, 'auth'), ['migrate'], { cwd: authDir, env: authEnv, maxBuffer: 1 << 26 })
    await script('supabase_auth_admin', 'GRANT REFERENCES ON auth.users TO postgres; GRANT DELETE ON auth.sessions TO postgres;')
    await script('postgres', crewContractFixture)
    await script('postgres', migration)
    await script('postgres', identityContractFixture)
    if (!previous) {
      await script('postgres', syncMigration)
      await script('postgres', syncSwitchMigration)
      await script('postgres', syncWindowMigration)
      await script('postgres', verificationMigration)
      await script('postgres', crewHostedFixture)
      await script('postgres', crewMigration)
      await script('postgres', archivedCrewMigration)
      await script('postgres', inventoryHostedFixture)
      for (const migration of inventoryMigrations) await script('postgres', migration)
      if (corrected) await script('postgres', createPlayerMigration)
      if (hotfix) await script('postgres', hotfixMigration)
      if (publication) await script('postgres', publicationMigration + safeUpdateMigration)
      if (index) await script('postgres', indexMigration)
      if (content) await script('postgres', contentSessionMigration)
    }
    if (seedCatalog) await script('postgres', previous ? catalogSeed : `${catalogSeed}${openWindow};`)

    const start = (program, args, env, cwd) => {
      const child = spawn(program, args, { env, cwd, stdio: ['ignore', 'ignore', process.env.VECTOR_STACK_LOG ? 'inherit' : 'ignore'] })
      children.push(child)
    }
    start(path.join(authDir, 'auth'), ['serve'], authEnv, authDir)
    // The row limit is the default of a hosted project; longer lists are cut without an error.
    start(postgrest, [], {
      PATH: process.env.PATH, PGRST_DB_URI: `postgres://authenticator@127.0.0.1:${pgPort}/postgres`,
      PGRST_DB_SCHEMAS: 'public', PGRST_DB_MAX_ROWS: '1000', PGRST_DB_ANON_ROLE: 'anon', PGRST_JWT_SECRET: secret, PGRST_JWT_AUD: '',
      PGRST_SERVER_HOST: '127.0.0.1', PGRST_SERVER_PORT: String(restPort), PGRST_LOG_LEVEL: 'crit',
    })
    await Promise.all([waitFor(`http://127.0.0.1:${authPort}/health`, 'Supabase Auth'), waitFor(`http://127.0.0.1:${restPort}/`, 'PostgREST')])

    // One address for both services. `dropNext` lets the server finish the next
    // matching request and then cuts the connection: a lost response. `refuse`
    // answers every matching request with status 500 instead of the service.
    const control = { dropNext: null, refuse: null }
    gateway = http.createServer((req, res) => {
      const [, service, rest] = /^\/(auth|rest)\/v1(\/.*)$/.exec(req.url) ?? []
      if (!service) { res.writeHead(404).end(); return }
      const cors = {
        'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization',
        'access-control-allow-methods': '*',
      }
      if (req.method === 'OPTIONS') { res.writeHead(204, cors).end(); return }
      if (control.refuse && rest.includes(control.refuse)) {
        res.writeHead(500, { ...cors, 'content-type': 'application/json' }).end('{"code":"unexpected_failure","message":"synthetic"}')
        return
      }
      const drop = control.dropNext && rest.includes(control.dropNext)
      if (drop) control.dropNext = null
      const upstream = http.request({
        host: '127.0.0.1', port: service === 'auth' ? authPort : restPort, path: rest, method: req.method, headers: req.headers,
      }, answer => {
        if (drop) { answer.resume().on('end', () => req.socket.destroy()); return }
        res.writeHead(answer.statusCode, { ...answer.headers, ...cors })
        answer.pipe(res)
      })
      upstream.on('error', () => res.destroy())
      req.pipe(upstream)
    })
    await new Promise(resolve => gateway.listen(gatewayPort ?? 0, '127.0.0.1', resolve))

    const part = value => Buffer.from(JSON.stringify(value)).toString('base64url')
    const sign = claims => {
      const head = `${part({ alg: 'HS256', typ: 'JWT' })}.${part(claims)}`
      return `${head}.${createHmac('sha256', secret).update(head).digest('base64url')}`
    }
    const key = role => sign({ role, iss: 'local', exp: Math.floor(Date.now() / 1000) + 86_400 })

    return {
      url: `http://127.0.0.1:${gateway.address().port}`,
      anonKey: key('anon'),
      serviceKey: key('service_role'),
      /** A token with a valid signature and any content, for what Supabase Auth would never issue. */
      sign,
      control,
      /** Whether the sessions of PostgREST refuse UPDATE and DELETE without WHERE. */
      safeUpdate: Boolean(image),
      stop,
      authMigrations: (await readdir(path.join(authDir, 'migrations'))).length,
      /** Runs a migration file as the role that runs migrations in a hosted project. */
      migrate: text => script('postgres', text),
      /** The same with safeupdate loaded into the session, for what is not called through PostgREST. */
      guarded: text => script('supabase_admin', `LOAD 'safeupdate'; SET ROLE postgres;\n${text}`),
      /** Administrative SQL, as the superuser, for preparing and inspecting. */
      async sql(text, params) {
        const statement = bind(text, params)
        const rows = /^\s*SELECT|\bRETURNING\b/i.test(statement)
        const out = await script('supabase_admin', rows
          ? `WITH q AS (${statement}) SELECT coalesce(json_agg(q), '[]') FROM q;` : `${statement};`)
        return rows ? JSON.parse(out) : []
      },
      /** An open transaction that holds its locks until `end` is called. */
      async transaction(text, params) {
        const child = psql('supabase_admin')
        const reached = new Promise((resolve, reject) => {
          child.stdout.on('data', c => { if (String(c).includes('READY')) resolve() })
          child.stderr.on('data', c => reject(new Error(String(c))))
        })
        child.stdin.write(`BEGIN;\n${bind(text, params)};\n\\echo READY\n`)
        await reached
        return { end: how => new Promise(resolve => { child.on('close', resolve); child.stdin.end(`${how};\n`) }) }
      },
    }
  } catch (error) {
    await stop()
    throw error
  }
}
