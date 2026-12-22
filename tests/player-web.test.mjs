import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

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
  assert.match(signout, /'global'/)
  assert.match(signout, /'local'/)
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
