// What people see while Production is switched: the web version that runs now and
// the new one, each on the schema before and after the release package. Shows that
// neither combination ends in a server error or shows data as current that it
// cannot read. Needs VECTOR_OLD_WEB_DIR: a checkout of the running version with
// node_modules. Otherwise as ../blueprint-sync/README.md.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { PROFILE } from '../../../database/packages/release-01-production/build.mjs'
import { readInputs } from '../../../database/packages/phase1-develop/build.mjs'
import { crewHostedFixture } from '../../crew-management-fixture.mjs'
import { inventoryHostedFixture, inventoryMigrations } from '../../inventory-local-fixture.mjs'
import { httpDriver } from '../blueprint-sync/driver.mjs'
import { startStack } from '../blueprint-sync/stack.mjs'

const { chromium } = createRequire(import.meta.url)('playwright')
const oldDir = process.env.VECTOR_OLD_WEB_DIR ?? (() => { throw new Error('VECTOR_OLD_WEB_DIR is not set') })()
const newDir = fileURLToPath(new URL('../../..', import.meta.url))
const first = Number(process.env.VECTOR_APP_PORT ?? 3970)
const PAGES = ['', '/inventory', '/blueprints', '/fabricator']
const NEW_PAGES = [...PAGES, '/crews']

let stack, password, user, browser
const webs = {}
async function startWeb(name, dir, port) {
  const address = `http://127.0.0.1:${port}`
  const env = { ...process.env, NEXT_PUBLIC_SUPABASE_URL: stack.url, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: stack.anonKey,
    APP_ORIGIN: address, CITIZEN_ID_ENABLED: 'false', RSI_VERIFICATION_ENABLED: 'false', NEXT_TELEMETRY_DISABLED: '1' }
  const next = args => spawn(process.execPath, [path.join(dir, 'node_modules/next/dist/bin/next'), ...args], { cwd: dir, env, stdio: 'ignore' })
  assert.equal(await new Promise(resolve => next(['build']).on('close', resolve)), 0, `${name}: next build`)
  webs[name] = { address, server: next(['start', '-H', '127.0.0.1', '-p', String(port)]) }
  for (let i = 0; ; i++) {
    try { await fetch(`${address}/login`); break } catch (error) { if (i > 100) throw error }
    await new Promise(r => setTimeout(r, 100))
  }
}

before(async () => {
  stack = await startStack({ previous: true })
  const { d, password: secret } = httpDriver(stack)
  password = secret
  for (const text of [crewHostedFixture, inventoryHostedFixture, ...inventoryMigrations.slice(0, 4)]) await stack.migrate(text)
  await stack.migrate(`NOTIFY pgrst, 'reload schema';`)
  user = await d.createUser('Pilot-Alt')
  await stack.sql(`INSERT INTO public.game_accounts (user_id, game_code, handle, verification_status, is_primary) VALUES ($1, 'STAR_CITIZEN', 'Pilot-Alt', 'UNVERIFIED', true)`, [user.id])
  await stack.sql(`INSERT INTO public.user_blueprint_ownership (user_id, blueprint_id, provenance) SELECT $1, id, 'MANUAL' FROM public.blueprints LIMIT 1`, [user.id])
  await stack.sql(`INSERT INTO public.inventory (user_id, player_name, material, amount, amount_micro_scu, input_unit, quality, location_id)
    SELECT $1, 'Pilot-Alt', 'Agricium', 5, 5000000, 'SCU', 700, id FROM public.inventory_locations WHERE NOT is_system LIMIT 1`, [user.id])
  const crew = 'aaaaaaaa-0000-4000-8000-000000000001'
  await stack.sql(`INSERT INTO public.groups (id, name, created_by_user_id) VALUES ('${crew}', 'Alte Crew', $1)`, [user.id])
  await stack.sql(`INSERT INTO public.group_members (group_id, user_id, role) VALUES ('${crew}', $1, 'OWNER') ON CONFLICT DO NOTHING`, [user.id])
  await stack.sql(`INSERT INTO public.user_settings (user_id, active_group_id) VALUES ($1, '${crew}') ON CONFLICT (user_id) DO UPDATE SET active_group_id = '${crew}'`, [user.id])
  await Promise.all([startWeb('old', oldDir, first), startWeb('new', newDir, first + 1)])
  browser = await chromium.launch()
})
after(async () => {
  await browser?.close()
  for (const web of Object.values(webs)) web.server.kill()
  await stack?.stop()
})

/** Signs in and reads every page: status, visible text, script errors. */
async function visit(name, pages) {
  const { address } = webs[name]
  const context = await browser.newContext({ locale: 'de-DE' })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${address}/login`)
  await page.getByLabel('E-Mail-Adresse').fill(user.email)
  await page.getByLabel('Passwort').fill(password)
  await page.getByRole('button', { name: 'Bei VECTOR anmelden' }).click()
  await page.waitForURL(`${address}/vector`)
  const seen = {}
  for (const target of pages) {
    const response = await page.goto(`${address}/vector${target}`)
    await page.waitForLoadState('networkidle')
    seen[target || '/'] = { status: response.status(), text: (await page.locator('main').first().innerText()).replace(/\s+/g, ' ') }
    if (process.env.VECTOR_SHOW) console.log(`# ${name} ${target || '/'}: ${response.status()} ${seen[target || '/'].text.slice(0, 700)}`)
  }
  await context.close()
  assert.deepEqual(errors, [])
  for (const [target, { status }] of Object.entries(seen)) assert.equal(status, 200, `${name} ${target}`)
  return seen
}

test('before the package: the running web works', async () => {
  const seen = await visit('old', PAGES)
  assert.match(seen['/inventory'].text, /Agricium/)
})

test('before the package: the new web answers, but shows nothing as current that it cannot read', async () => {
  const seen = await visit('new', NEW_PAGES)
  assert.doesNotMatch(seen['/inventory'].text, /Agricium/)
})

test('after the package: the running web answers and can change nothing', async () => {
  for (const { text } of readInputs(PROFILE.base, PROFILE.inputs)) await stack.migrate(text)
  const seen = await visit('old', PAGES)
  assert.doesNotMatch(seen['/inventory'].text, /Agricium/)
  assert.match(seen['/blueprints'].text, /Besitz kann gerade nicht angezeigt oder geändert werden/)
})

test('after the package: the new web works and shows the previous lot as private and unassigned', async () => {
  const seen = await visit('new', NEW_PAGES)
  assert.match(seen['/inventory'].text, /Lots ohne Player.*Agricium/)
  assert.match(seen['/crews'].text, /Alte Crew/)
  assert.doesNotMatch(seen['/blueprints'].text, /konnte nicht geladen/)
})
