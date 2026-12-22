import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'
import { loadLibModule } from './fabricator-fixture.mjs'

// Desktop consent helpers, sign-out scope, and the RSI check as the user meets it.

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8')
const transpile = source => ts.transpileModule(source.replace(/^import\s[\s\S]*?['"][^'"\n]+['"];?[ \t]*$/gm, ''), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
const load = source => import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
const consent = await load(transpile(await read('lib/desktop/desktop-consent.ts')))

test('the consent page continues only to the four registered desktop addresses', () => {
  for (const port of [8950, 8951, 8952, 8953]) {
    assert.equal(consent.isDesktopCallback(`http://127.0.0.1:${port}/oauth/callback?code=x&state=y`), true)
  }
  for (const address of [
    'http://127.0.0.1:8942/oauth/callback', 'http://127.0.0.1:8949/oauth/callback', 'http://127.0.0.1:8954/oauth/callback',
    'https://127.0.0.1:8950/oauth/callback', 'http://localhost:8950/oauth/callback', 'http://127.0.0.1:8950/auth/callback',
    'http://127.0.0.1:8950@example.invalid/oauth/callback', 'http://user@127.0.0.1:8950/oauth/callback',
    'https://example.invalid/oauth/callback', 'javascript:alert(1)', '', null,
  ]) assert.equal(consent.isDesktopCallback(address), false, String(address))
})

test('authorization ids are plain tokens', () => {
  assert.equal(consent.parseAuthorizationId('abcdefghijklmnopqrstuvwxyz234567'), 'abcdefghijklmnopqrstuvwxyz234567')
  for (const value of [undefined, '', 'a b', '../x', 'a&b=c', ['abcdefghijklmnopqrstuvwxyz234567'], 'a'.repeat(1000)]) {
    assert.equal(consent.parseAuthorizationId(value), null, String(value))
  }
})

test('consent needs a decision, is never cached or framed, and signs nobody out elsewhere', async () => {
  const [page, actions, config, signout] = await Promise.all(
    ['app/oauth/consent/page.tsx', 'app/oauth/consent/actions.ts', 'next.config.mjs', 'app/auth/signout/route.ts'].map(read))
  assert.doesNotMatch(page, /approveAuthorization|denyAuthorization/, 'opening the page decides nothing')
  assert.match(page, /action=\{approveDesktop\}/)
  assert.match(page, /action=\{denyDesktop\}/)
  assert.match(actions, /isDesktopCallback/)
  for (const header of [/no-store/, /no-referrer|same-origin/, /DENY/, /frame-ancestors 'none'/]) assert.match(config, header)
  assert.match(signout, /=== 'global' \? 'global' : 'local'/)
})

const { signOut } = await load(transpile(await read('lib/auth/sign-out.ts')))

test('a sign-out counts only once the server confirmed it', async () => {
  const run = async (scope, answers) => {
    const calls = []
    const answer = async (name, value) => {
      calls.push(name)
      if (value instanceof Error) throw value
      return value
    }
    const session = { access_token: 'synthetic' }
    const result = await signOut({ auth: {
      getSession: () => answer('read', answers.read ?? { data: { session }, error: null }),
      admin: { signOut: (token, asked) => answer(`server ${token} ${asked}`, answers.server ?? { data: null, error: null }) },
      signOut: options => answer(`cookies ${options.scope}`, { error: null }),
    } }, scope)
    return [result, calls]
  }
  const gone = code => ({ data: { session: null }, error: code && { code } })
  for (const scope of ['local', 'global']) {
    const ended = scope === 'global' ? 'ENDED' : 'DONE'
    const server = `server synthetic ${scope}`
    assert.deepEqual(await run(scope, {}), ['DONE', ['read', server, 'cookies local']])
    // Nothing confirmed: no success, and the browser keeps its session for a retry.
    for (const failure of [new Error('network'), ...['unexpected_failure', 'over_request_rate_limit', 'bad_jwt', undefined]
      .map(code => ({ data: null, error: { code, message: 'internal detail' } }))]) {
      assert.deepEqual(await run(scope, { server: failure }), ['FAILED', ['read', server]])
    }
    assert.deepEqual(await run(scope, { read: new Error('network') }), ['FAILED', ['read']])
    assert.deepEqual(await run(scope, { read: gone('unexpected_failure') }), ['FAILED', ['read']])
    // This session was over before: enough here, but no proof for other devices.
    assert.deepEqual(await run(scope, { server: { data: null, error: { name: 'AuthSessionMissingError' } } }),
      [ended, ['read', server, 'cookies local']])
    for (const code of [null, 'refresh_token_not_found']) {
      assert.deepEqual(await run(scope, { read: gone(code) }), [ended, ['read']])
    }
  }
})

test('the pages say what a sign-out reaches, and an unconfirmed one can be repeated', async () => {
  const [route, failed, security] = await Promise.all(
    ['app/auth/signout/route.ts', 'app/abmeldung/page.tsx', 'app/account/security/page.tsx'].map(read))
  assert.match(route, /result === 'DONE' \? '\/login'/)
  assert.doesNotMatch(route, /message/, 'no technical detail reaches the browser')
  assert.match(failed, /nicht bestätigt/)
  assert.match(failed, /action="\/auth\/signout"/)
  assert.match(failed, /name="scope" value="global"/)
  assert.doesNotMatch(failed, /requireUser|supabase/i, 'works while the sign-in service does not answer')
  assert.match(security, /höchstens eine Stunde/)
  assert.match(security, /auf allen Geräten ab/)
  assert.doesNotMatch(security, /verliert den Zugriff/)
})

test('the RSI check carries its instructions, limits and help in the dialog', async () => {
  const [dialog, texts, help, actions, env] = await Promise.all([
    'components/account/RsiVerificationDialog.tsx', 'lib/players/rsi-verification.ts', 'app/hilfe/rsi-verifizierung/page.tsx',
    'app/account/security/verification-actions.ts', '.env.example'].map(read))
  for (const label of ['Code kopieren', 'RSI-Profil öffnen', 'Jetzt verifizieren', 'Abbrechen']) {
    assert.ok(dialog.includes(label), label)
    assert.ok(help.includes(label), `help: ${label}`)
  }
  assert.match(texts, /https:\/\/robertsspaceindustries\.com\/en\/account\/settings\/profile/)
  assert.match(dialog, /VERIFICATION_HELP_PATH/)
  assert.match(dialog, /rel="noopener noreferrer"/)
  assert.match(help, /15 Minuten/)
  assert.match(help, /Passwort/)
  for (const topic of ['Wann brauche ich die Bestätigung?', 'ohne Bestätigung mit meiner Crew', 'id="widerspruch"']) assert.ok(help.includes(topic), topic)
  assert.match(actions, /RSI_VERIFICATION_ENABLED/)
  assert.match(env, /^RSI_VERIFICATION_ENABLED=false$/m)
})

test('account state: the switch of the automatic takeover is read, a missing one is a read error', async () => {
  const { parseAccountState } = await loadLibModule('lib/players/player-state')
  const state = { contract_version: 1, account_revision: 0, players: [], entries: [] }
  for (const on of [true, false]) assert.equal(parseAccountState({ ...state, sync_areas: { BLUEPRINTS: on } }).syncEnabled, on)
  for (const areas of [undefined, {}, { BLUEPRINTS: 'true' }]) assert.equal(parseAccountState({ ...state, sync_areas: areas }), null)
})

test('change of the active crew: told once per change, per account, never for the first visit', async () => {
  const { rememberActiveCrew, crewChangeText } = await loadLibModule('lib/groups/active-crew-change')
  const data = new Map()
  const tab = { getItem: key => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value) } }
  assert.deepEqual([['u1', 'a'], ['u1', 'a'], ['u1', 'b'], ['u1', null], ['u2', 'a'], ['u2', 'a']]
    .map(([user, crew]) => rememberActiveCrew(user, crew, tab)), [false, false, true, true, false, false])
  assert.equal(rememberActiveCrew('u1', 'a', null), false)
  assert.equal(rememberActiveCrew('u1', 'a', { getItem() { throw new Error('blocked') }, setItem() {} }), false)
  assert.match(crewChangeText('Rot'), /„Rot“/)
  assert.match(crewChangeText(undefined), /keine aktive Crew/)
})
