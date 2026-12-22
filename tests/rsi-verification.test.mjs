import assert from 'node:assert/strict'
import { readFile, rm, writeFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'
import { createSyncDriver } from './blueprint-sync-fixture.mjs'
import { helpers } from './blueprint-sync-scenarios.mjs'
import { LONG_ON, verificationHelpers, verificationScenarios } from './rsi-verification-scenarios.mjs'

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8')

test('RSI profile check: database contract', async t => {
  const d = await createSyncDriver()
  t.after(() => d.close())
  const h = helpers(d)
  const v = verificationHelpers(d, h)
  await t.test('the migration leaves the check switched off', async () => {
    assert.deepEqual(await d.sql('SELECT enabled_since, response_period FROM private.player_verification_settings'),
      [{ enabled_since: null, response_period: null }])
  })
  await v.since(LONG_ON)
  for (const [name, run] of Object.entries(verificationScenarios)) await t.test(name, () => run(d, h, v))

  // The existing inventory function is taken unchanged from its migration. With
  // an unknown location it stops right after the check of the player.
  await t.test('effect on the inventory: only a confirmed primary player opens it, as before', async () => {
    const inventory = await read('database/migrations/inventory/002_inventory_amount_precision.sql')
    await d.db.exec('CREATE TABLE public.inventory_locations (id uuid PRIMARY KEY, is_archived boolean NOT NULL)')
    await d.db.exec(inventory.match(/create or replace function public\.add_or_merge_inventory_lot\([\s\S]*?\n\$function\$;/)[0])
    const inventoryAnswer = async user => {
      try {
        await d.db.transaction(async tx => {
          await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: user.id })])
          await tx.query(`SELECT * FROM public.add_or_merge_inventory_lot('Synthetic', 1, 1, 'COUNT', 'COUNT', 500, $1)`, [crypto.randomUUID()])
        })
      } catch (error) { return error.message }
    }
    const a = await h.account('Synth-Main', 'Synth-Second')
    const [main, second] = a.players
    const confirm = async (player, handle) => {
      const request = await v.start(a.session, player)
      assert.equal(await v.check(a, request, handle, [request.code]), 'VERIFIED')
    }
    await confirm(second, 'Synth-Second')
    assert.equal(await inventoryAnswer(a.user), 'PLAYER_CONTEXT_REQUIRED', 'confirming alone gives no inventory access')
    await d.sql('UPDATE public.game_accounts SET is_primary = true WHERE id = $1', [main])
    assert.equal(await inventoryAnswer(a.user), 'PLAYER_CONTEXT_REQUIRED')
    await confirm(main, 'Synth-Main')
    assert.equal(await inventoryAnswer(a.user), 'LOCATION_INVALID', 'an already primary player passes once confirmed')
    await h.revoke(a.session, main)
    assert.equal(await inventoryAnswer(a.user), 'PLAYER_CONTEXT_REQUIRED')
  })
})

// --- reading the public page -------------------------------------------------

const compiled = new URL('./.rsi-profile.compiled.mjs', import.meta.url)
await writeFile(compiled, ts.transpileModule(await read('lib/players/rsi-profile.ts'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText)
const { readRsiProfile, fetchRsiProfile, RSI_CITIZEN_BASE } = await import(compiled)
await rm(compiled)

const CODE = `VECTOR-${'0A'.repeat(16)}`
const HASH = (await import('node:crypto')).createHash('sha256').update(CODE).digest('hex')
const bioField = content => `<div class="entry bio"><span class="label">Bio</span><div class="value">${content}</div></div>`
const page = (bio, { handle = 'Alpha', address = RSI_CITIZEN_BASE + handle } = {}) => `<!doctype html><html><head>
  <link rel="canonical" href="${address}"><title>${CODE}</title><meta name="description" content="${CODE}"></head><body>
  <p class="entry"><span class="label">Handle name</span> <strong class="value">${handle}</strong></p>${bio}</body></html>`
const lines = html => { const r = readRsiProfile(html, 'Alpha'); return r.outcome === 'PROFILE' ? r.lineHashes : r.outcome }

test('only a complete visible line of the one biography field counts', () => {
  assert.deepEqual(lines(page(bioField(CODE))), [HASH])
  assert.deepEqual(lines(page(bioField(`Hello &amp; welcome<br />\n  ${CODE} <br>Bye`))), [HASH])
  assert.deepEqual(lines(page(bioField(`Hello\n${CODE}\nBye`))), [HASH])
  assert.deepEqual(lines(page(bioField(`${CODE}<br>${CODE}`))), [HASH, HASH])
  for (const bio of [`${CODE}x`, `my code ${CODE}`, CODE.toLowerCase(), `<!-- ${CODE} -->`, '', CODE.slice(0, -1)]) {
    assert.deepEqual(lines(page(bioField(bio))), [], bio)
  }
  assert.deepEqual(lines(page(`<p>${CODE}</p><!-- ${CODE} --><script>"${CODE}"</script>`)), [], 'outside the biography')
})

test('another profile or a changed layout is never a confirmation', () => {
  const good = page(bioField(CODE))
  assert.deepEqual(readRsiProfile(page(bioField(CODE), { handle: 'Beta' }), 'Alpha'), { outcome: 'PROFILE', handle: 'Beta', lineHashes: [] })
  assert.equal(readRsiProfile(good, 'ALPHA').handle, 'Alpha', 'the spelling of RSI is kept')
  for (const html of [
    page(bioField(CODE), { address: `${RSI_CITIZEN_BASE}Beta` }),
    page(bioField(CODE), { address: 'https://example.invalid/en/citizens/Alpha' }),
    good.replace('</head>', `<link rel="canonical" href="${RSI_CITIZEN_BASE}Alpha"></head>`),
    good.replace('Handle name', 'Name'),
    good.replace('</body>', '<span class="label">Handle name</span><strong class="value">Alpha</strong></body>'),
    page(bioField(CODE) + bioField(CODE)),
    good.replace('entry bio', 'bio'),
    good.replace('>Bio<', '>About<'),
    page(bioField(`<script>${CODE}</script>`)),
    page(bioField(`<span hidden>${CODE}</span>`)),
    page(bioField(`<a href="#">link</a><br>${CODE}`)),
    '', 'no html', '{"handle":"Alpha"}',
  ]) assert.equal(lines(html), 'UNREADABLE', html.slice(-200))
})

test('one anonymous request to the fixed address, and every other answer stops', async () => {
  const calls = []
  const answer = (body, init) => async (url, options) => { calls.push({ url, options }); return new Response(body, init) }
  const html = { headers: { 'content-type': 'text/html; charset=UTF-8' } }
  assert.deepEqual(await fetchRsiProfile('Alpha', answer(page(bioField(CODE)), html)), { outcome: 'PROFILE', handle: 'Alpha', lineHashes: [HASH] })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://robertsspaceindustries.com/en/citizens/Alpha')
  assert.equal(calls[0].options.redirect, 'manual')
  assert.equal(calls[0].options.credentials, 'omit')
  assert.equal(calls[0].options.cache, 'no-store')
  assert.doesNotMatch(JSON.stringify(calls[0].options.headers), /cookie|authorization/i)

  for (const handle of ['../account', 'a b', 'x?y', 'Alpha/../Beta', '', 'a'.repeat(31), 'Älpha']) {
    assert.deepEqual(await fetchRsiProfile(handle, answer('', html)), { outcome: 'UNREADABLE' })
  }
  assert.equal(calls.length, 1, 'an invalid name sends nothing')

  for (const [reply, outcome] of [
    [answer(null, { status: 302, headers: { location: 'https://example.invalid/' } }), 'UNREADABLE'],
    [answer('x', { status: 500, ...html }), 'UNREADABLE'],
    [answer('{}', { headers: { 'content-type': 'application/json' } }), 'UNREADABLE'],
    [answer(page(bioField(CODE)) + ' '.repeat(512_000), html), 'UNREADABLE'],
    [answer(new Uint8Array([0xff, 0xfe, 0x41]), html), 'UNREADABLE'],
    [answer('x', { status: 403, ...html }), 'BLOCKED'],
    [answer('x', { status: 429, ...html }), 'BLOCKED'],
    [async () => { throw new DOMException('late', 'TimeoutError') }, 'UNREADABLE'],
  ]) assert.deepEqual(await fetchRsiProfile('Alpha', reply), { outcome })
  assert.deepEqual(await fetchRsiProfile('Alpha', answer('x', { status: 404 })), { outcome: 'PROFILE', handle: '', lineHashes: [] })
})

test('the code never reaches an address or a log', async () => {
  const sources = await Promise.all(['app/account/security/verification-actions.ts', 'lib/players/rsi-profile.ts',
    'components/account/RsiVerificationDialog.tsx'].map(read))
  for (const source of sources) assert.doesNotMatch(source, /console\.|redirect\(|localStorage|sessionStorage|URLSearchParams/)
})
