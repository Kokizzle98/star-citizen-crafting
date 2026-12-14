// Tests of the shared helpers and the static security contract of the Vector Desktop Edge
// Functions (supabase/functions/, contract ASSET_FREIGABE v1).

import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

const root = new URL('../', import.meta.url)
const load = async path => {
  const src = await readFile(new URL(path, root), 'utf8')
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
  return import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)
}
const lib = await load('supabase/functions/_shared/desktop.ts')

const FUNCTIONS = ['desktop-link-create', 'desktop-link-redeem', 'desktop-status', 'asset-manifest', 'asset-link', 'desktop-logout']

test('random tokens are 32 bytes base64url and unique', () => {
  const seen = new Set()
  for (let i = 0; i < 200; i++) {
    const t = lib.randomToken()
    assert.match(t, lib.TOKEN_RE)
    seen.add(t)
  }
  assert.equal(seen.size, 200)
})

test('sha256Hex matches the known digest', async () => {
  assert.equal(await lib.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

test('error bodies follow the contract', async () => {
  const cases = { token_ungueltig: 401, nicht_freigegeben: 403, gesperrt: 403, code_abgelaufen: 410, limit: 429, github: 502 }
  for (const [code, status] of Object.entries(cases)) {
    const res = lib.fail(code, 30)
    assert.equal(res.status, status, code)
    const body = await res.json()
    assert.equal(body.fehler, code)
    assert.equal(typeof body.text, 'string')
    if (code === 'limit') assert.equal(body.retry_after_s, 30)
    else assert.equal('retry_after_s' in body, false)
    assert.equal(res.headers.get('cache-control'), 'no-store')
  }
  assert.equal(lib.failFromDb({ fehler: 'something_else' }).status, 500)
})

test('input cleaning', () => {
  assert.equal(lib.cleanDeviceName('  Gaming-PC\n '), 'Gaming-PC')
  assert.equal(lib.cleanDeviceName(''), null)
  assert.equal(lib.cleanDeviceName('x'.repeat(61)), null)
  assert.equal(lib.cleanAppVersion('1.4.0'), '1.4.0')
  assert.equal(lib.cleanAppVersion('1.4 <script>'), null)
  assert.equal(lib.parseAssetId(123456), 123456)
  assert.equal(lib.parseAssetId('123456'), 123456)
  for (const bad of [0, -1, 1.5, '1e3', '../1', null, {}]) assert.equal(lib.parseAssetId(bad), null, String(bad))
  const req = new Request('https://x.invalid', { headers: { authorization: 'Bearer abc' } })
  assert.equal(lib.bearer(req), 'abc')
  assert.equal(lib.bearer(new Request('https://x.invalid')), null)
})

test('functions never expose the GitHub token and never use Supabase Storage', async () => {
  const files = ['supabase/functions/_shared/desktop.ts', ...FUNCTIONS.map(f => `supabase/functions/${f}/index.ts`)]
  for (const file of files) {
    const src = await readFile(new URL(file, root), 'utf8')
    assert.doesNotMatch(src, /storage\/v1|\.storage\b/, file)
    assert.doesNotMatch(src, /console\.(log|info|debug)/, file)
    assert.doesNotMatch(src, /Access-Control-Allow-Origin/, file)
    const tokenUses = src.match(/GITHUB_ASSETS_TOKEN/g) ?? []
    if (file.includes('_shared')) {
      // One use in code (githubFetch) plus the header comment.
      assert.equal(src.match(/env\('GITHUB_ASSETS_TOKEN'\)/g)?.length, 1)
    } else {
      assert.equal(tokenUses.length, 0, file)
    }
  }
})

test('every contract function exists and asset-link checks the device before GitHub', async () => {
  const dirs = (await readdir(new URL('supabase/functions/', root))).filter(d => !d.startsWith('_') && !d.includes('.'))
  assert.deepEqual(dirs.sort(), [...FUNCTIONS].sort())
  const link = await readFile(new URL('supabase/functions/asset-link/index.ts', root), 'utf8')
  assert.ok(link.indexOf("checkDevice(req, 'asset-link-pre'") < link.indexOf('githubFetch('))
  assert.ok(link.indexOf("checkDevice(req, 'asset-link', assetId, asset.size)") < link.indexOf('assetRedirectUrl('))
  const shared = await readFile(new URL('supabase/functions/_shared/desktop.ts', root), 'utf8')
  assert.match(shared, /redirect: 'manual'/)
})

test('a missing GitHub secret maps to 502 github, not 500', async () => {
  globalThis.Deno = { env: { get: () => undefined } }
  try {
    const res = await lib.githubFetch('/releases/latest')
    assert.equal(res.ok, false)
    assert.notEqual(res.status, 404)
    assert.deepEqual(await lib.readManifest(), { error: 'github' })
    assert.equal(await lib.assetRedirectUrl(1), null)
  } finally {
    delete globalThis.Deno
  }
})

test('the asset repository is not hard-coded and must come from GITHUB_ASSETS_REPO', async () => {
  const shared = await readFile(new URL('supabase/functions/_shared/desktop.ts', root), 'utf8')
  assert.doesNotMatch(shared, /Kokizzle98\//)
  let fetched = false
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => { fetched = true; return new Response(null, { status: 200 }) }
  globalThis.Deno = { env: { get: n => (n === 'GITHUB_ASSETS_TOKEN' ? 'x' : n === 'GITHUB_ASSETS_REPO' ? '../evil' : undefined) } }
  try {
    const res = await lib.githubFetch('/releases/latest')
    assert.equal(res.status, 503)
    assert.equal(fetched, false)
  } finally {
    delete globalThis.Deno
    globalThis.fetch = realFetch
  }
})
