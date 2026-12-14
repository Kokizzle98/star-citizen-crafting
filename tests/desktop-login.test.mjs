// Device login parameters and callback URL of Vector Desktop (ASSET_FREIGABE v1).
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

const root = new URL('../', import.meta.url)
const load = async path => {
  const src = await readFile(new URL(path, root), 'utf8')
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
  return import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)
}
const lib = await load('lib/desktop/desktop-login.ts')

const STATE = 'A'.repeat(42) + '_'
const CODE = 'b'.repeat(42) + '-'
const ok = { state: STATE, port: '8942', geraet: 'Gaming-PC' }

test('valid parameters parse', () => {
  assert.deepEqual(lib.parseDesktopLoginParams(ok), { state: STATE, port: 8942, geraet: 'Gaming-PC' })
  assert.equal(lib.parseDesktopLoginParams({ ...ok, port: '8949' }).port, 8949)
})

test('ports outside 8942..8949 and bad states are refused', () => {
  for (const port of ['8941', '8950', '80', '08942', '8942.0', ' 8942', '', undefined, ['8942']]) {
    assert.equal(lib.parseDesktopLoginParams({ ...ok, port }), null, String(port))
  }
  for (const state of ['short', STATE + 'x', 'A'.repeat(42) + '=', 'A'.repeat(42) + '/', ['x']]) {
    assert.equal(lib.parseDesktopLoginParams({ ...ok, state }), null, String(state))
  }
  assert.equal(lib.parseDesktopLoginParams({ ...ok, geraet: '' }), null)
  assert.equal(lib.parseDesktopLoginParams({ ...ok, geraet: 'x'.repeat(61) }), null)
  assert.equal(lib.parseDesktopLoginParams({ ...ok, geraet: 'PC\n2' }).geraet, 'PC2')
})

test('the callback always targets 127.0.0.1/auth/callback', () => {
  const params = lib.parseDesktopLoginParams(ok)
  const url = new URL(lib.buildDesktopCallbackUrl(params, CODE))
  assert.equal(url.protocol, 'http:')
  assert.equal(url.hostname, '127.0.0.1')
  assert.equal(url.port, '8942')
  assert.equal(url.pathname, '/auth/callback')
  assert.equal(url.searchParams.get('state'), STATE)
  assert.equal(url.searchParams.get('code'), CODE)
  assert.throws(() => lib.buildDesktopCallbackUrl({ ...params, port: 80 }, CODE))
  assert.throws(() => lib.buildDesktopCallbackUrl(params, 'x'))
})

test('the login redirect path stays on /desktop-login', () => {
  const path = lib.desktopLoginPath(lib.parseDesktopLoginParams({ ...ok, geraet: 'PC & Co' }))
  assert.ok(path.startsWith('/desktop-login?'))
  assert.equal(new URL(path, 'https://x.invalid').searchParams.get('geraet'), 'PC & Co')
})

test('the device login page does not use the admin client and the admin page sits under the admin layout', async () => {
  for (const f of ['app/desktop-login/page.tsx', 'app/desktop-login/actions.ts', 'app/admin/desktop/page.tsx', 'app/admin/desktop/actions.ts']) {
    const src = await readFile(new URL(f, root), 'utf8')
    assert.doesNotMatch(src, /createSupabaseAdminClient|SUPABASE_SECRET_KEY|GITHUB_ASSETS_TOKEN/, f)
    assert.doesNotMatch(src, /\.email\b/, f)
  }
  const layout = await readFile(new URL('app/admin/layout.tsx', root), 'utf8')
  assert.match(layout, /requireSystemAdmin/)
})
