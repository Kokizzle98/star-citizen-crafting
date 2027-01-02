import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'
import { loadLibModule } from './fabricator-fixture.mjs'

// APP_ORIGIN and the optional routes: nobody is sent to localhost by the public
// site, and what is switched off needs neither a service key nor a database.

const { appOrigin, seeOther } = await loadLibModule('lib/auth/origin')
const read = file => readFile(new URL(`../${file}`, import.meta.url), 'utf8')
const PUBLIC = 'https://vectorverse.app'

test('only a plain address of this deployment counts', () => {
  assert.equal(appOrigin({ APP_ORIGIN: PUBLIC, VERCEL_ENV: 'production' }), PUBLIC)
  assert.equal(appOrigin({ APP_ORIGIN: `${PUBLIC}/`, VERCEL_ENV: 'production' }), PUBLIC)
  assert.equal(appOrigin({ APP_ORIGIN: 'http://localhost:3000' }), 'http://localhost:3000')
  assert.equal(appOrigin({ APP_ORIGIN: 'http://127.0.0.1:3999' }), 'http://127.0.0.1:3999')
  for (const value of [undefined, '', ' ', 'vectorverse.app', 'http://vectorverse.app', `${PUBLIC}/vector`, `${PUBLIC}?a=1`,
    'https://user:x@vectorverse.app', 'javascript:alert(1)', 'ftp://vectorverse.app']) {
    assert.equal(appOrigin({ APP_ORIGIN: value }), null, String(value))
  }
  for (const value of ['http://localhost:3000', 'https://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000']) {
    assert.equal(appOrigin({ APP_ORIGIN: value, VERCEL_ENV: 'production' }), null, `${value} in Production`)
  }
})

test('without an address the browser stays on the host it asked', () => {
  assert.equal(seeOther('/login', PUBLIC).headers.get('location'), `${PUBLIC}/login`)
  const relative = seeOther('/auth/error?reason=x', null)
  assert.deepEqual([relative.status, relative.headers.get('location')], [303, '/auth/error?reason=x'])
})

/** The route with its real origin and redirect rules; everything with a side effect is counted. */
async function loadRoute(file, { enabled = false, origin, adminKey = true, user = null } = {}) {
  const calls = []
  const source = ts.transpileModule((await read(file)).replace(/^import\s[\s\S]*?['"][^'"\n]+['"];?[ \t]*$/gm, ''), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const providers = { 'custom:citizen-id': { vectorCode: 'CITIZEN_ID', enabled } }
  const address = appOrigin({ APP_ORIGIN: origin, VERCEL_ENV: 'production' })
  const { safeRelativePath } = await loadLibModule('lib/auth/redirect')
  const scope = {
    exports: {}, AUTH_PROVIDERS: providers, getAuthProvider: id => providers[id], safeRelativePath,
    appOrigin: () => address, seeOther: path => seeOther(path, address), randomUUID: () => 'synthetic',
    NextResponse: { json: (body, init) => Response.json(body, init) },
    createSupabaseServerClient: () => ({ auth: { getUser: async () => ({ data: { user } }) } }),
    createSupabaseAdminClient: () => {
      calls.push('admin')
      if (!adminKey) throw new Error('SUPABASE_SERVER_ENV_MISSING')
      return { from: () => { calls.push('database'); throw new Error('not expected') } }
    },
  }
  new Function(...Object.keys(scope), source)(...Object.values(scope))
  return { route: scope.exports, calls }
}
const get = (query, cookie) => ({ nextUrl: new URL(`https://any.invalid/auth/callback${query}`), cookies: { get: () => cookie && { value: cookie } } })
const post = body => ({ json: async () => body })

test('/auth/callback while every provider is off: ended before anything is read', async () => {
  for (const origin of [PUBLIC, undefined, 'http://localhost:3000', 'broken']) {
    const { route, calls } = await loadRoute('app/auth/callback/route.ts', { origin, adminKey: false })
    for (const query of ['', '?code=x', '?code=x&flow=f', '?error=access_denied']) {
      const response = await route.GET(get(query, 'f'))
      assert.equal(response.status, 303)
      assert.equal(response.headers.get('location'), `${origin === PUBLIC ? PUBLIC : ''}/auth/error?reason=provider_disabled`)
    }
    assert.deepEqual(calls, [])
  }
})

test('/auth/callback switched on without the service key: an answer, no crash', async () => {
  const { route } = await loadRoute('app/auth/callback/route.ts', { enabled: true, origin: undefined, adminKey: false })
  assert.equal((await route.GET(get('?code=x&flow=f', 'f'))).headers.get('location'), '/auth/error?reason=not_configured&cid=f')
  assert.equal((await route.GET(get('?code=x&flow=f', 'other'))).headers.get('location'), '/auth/error?reason=flow_mismatch')
})

test('/api/auth/link/start: refused while off, and nothing is written without an address or key', async () => {
  const user = { id: 'u', identities: [] }
  const ask = async (options, body = { provider: 'custom:citizen-id' }) => {
    const { route, calls } = await loadRoute('app/api/auth/link/start/route.ts', options)
    const response = await route.POST(post(body))
    return [response.status, (await response.json()).error, calls]
  }
  assert.deepEqual(await ask({}), [401, 'AUTH_REQUIRED', []])
  assert.deepEqual(await ask({ user }), [503, 'PROVIDER_DISABLED', []])
  assert.deepEqual(await ask({ user, enabled: true }, null), [503, 'PROVIDER_DISABLED', []])
  assert.deepEqual(await ask({ user, enabled: true }), [503, 'APP_ORIGIN_MISSING', []])
  assert.deepEqual(await ask({ user, enabled: true, origin: 'http://localhost:3000' }), [503, 'APP_ORIGIN_MISSING', []])
  assert.deepEqual(await ask({ user, enabled: true, origin: PUBLIC, adminKey: false }), [503, 'NOT_CONFIGURED', ['admin']])
})

test('the page /auth/callback leads to exists and repeats nothing from the address', async () => {
  assert.doesNotMatch(await read('app/auth/error/page.tsx'), /searchParams|createSupabase/)
})

test('the desktop sign-in never touches the service key', async () => {
  for (const file of ['app/oauth/consent/page.tsx', 'app/oauth/consent/actions.ts', 'app/login/page.tsx', 'components/auth/LoginForm.tsx',
    'middleware.ts', 'lib/supabase/server.ts', 'lib/supabase/client.ts', 'lib/desktop/desktop-consent.ts']) {
    assert.doesNotMatch(await read(file), /createSupabaseAdminClient|supabase\/admin|SUPABASE_SECRET_KEY|service_role/, file)
  }
})
