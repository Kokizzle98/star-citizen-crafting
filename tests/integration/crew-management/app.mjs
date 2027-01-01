// The real web app on top of the local stack, plus small page helpers shared by
// browser.mjs and combined.mjs. Builds the app with the address of the stack.

import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { after, before } from 'node:test'
import { helpers } from '../../blueprint-sync-scenarios.mjs'
import { httpDriver } from '../blueprint-sync/driver.mjs'
import { startStack } from '../blueprint-sync/stack.mjs'
import { startWeb } from '../local/web.mjs'

const { chromium } = createRequire(import.meta.url)('playwright')
const appPort = Number(process.env.VECTOR_APP_PORT ?? 3999)
export const app = `http://127.0.0.1:${appPort}`
const shots = process.env.VECTOR_SCREENSHOTS
export const mobile = { width: 375, height: 812 }
export let stack, d, h, admin, password
let web, browser

before(async () => {
  // All migrations of the release, as the web version needs them on a hosted database.
  stack = await startStack({ siteUrl: app, content: true })
  ;({ d, admin, password } = httpDriver(stack))
  h = helpers(d)
  web = await startWeb(stack, appPort)
  browser = await chromium.launch()
  if (shots) await mkdir(shots, { recursive: true })
})
after(async () => {
  await browser?.close()
  web?.stop()
  await stack?.stop()
})

/** An account as after a sign-up: no nickname, no player, no crew. */
export const account = name => d.createUser(null, `${name}@example.invalid`)

/** `keepOffer`: leave the offer of the tour open instead of skipping it. */
export async function signIn(user, viewport = { width: 1280, height: 900 }, { keepOffer = false } = {}) {
  const context = await browser.newContext({ viewport, locale: 'de-DE', deviceScaleFactor: shots ? 2 : 1 })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  await page.goto(`${app}/login`)
  await page.getByLabel('E-Mail-Adresse').fill(user.email)
  await page.getByLabel('Passwort').fill(password)
  await page.getByRole('button', { name: 'Bei VECTOR anmelden' }).click()
  await page.waitForURL(`${app}/vector`)
  if (!keepOffer) await press(page, 'Überspringen')
  return page
}
export const shot = async (page, name, fullPage = true) => {
  if (!shots) return
  // The header sticks to the window: from further down it would cover a part of the full page.
  if (fullPage) await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage })
}
export const press = (page, name) => page.getByRole('button', { name, exact: true }).click()
/** Chooses once the page reacts: a choice made before React has taken over the
 * delivered page is lost, and the page goes on showing the previous one. */
export async function pick(field, option) {
  await field.waitFor()
  const handle = await field.elementHandle()
  await field.page().waitForFunction(element => Object.keys(element).some(key => key.startsWith('__reactProps')), handle)
  await field.selectOption(option)
}
/** Holds back the scripts of all pages opened from now on: the delivered page is there, React is not.
 * Returns the function that lets them through. */
export async function holdScripts(page) {
  let release
  const open = new Promise(resolve => { release = resolve })
  await page.route(/\/_next\/static\/.*\.js/, async route => { await open; await route.continue() })
  return release
}
export const crewSelect = page => page.getByLabel('AKTIVE CREW', { exact: true })
/** Opens a page while its scripts are held back and tries to change the crew, without any waiting
 * helper: this is what a person meets before React runs. Nothing may change and nothing may be sent.
 * `open` lets the scripts through; `writes` counts the changes sent to the server. */
export async function lateCrew(page, url, { shown, crews, wanted }) {
  let writes = 0
  page.on('request', request => { if (request.method() === 'POST' && request.headers()['next-action']) writes += 1 })
  const release = await holdScripts(page)
  await page.goto(url, { waitUntil: 'commit' })
  const select = crewSelect(page)
  await select.waitFor()
  const now = () => select.evaluate(element => element.selectedOptions[0].textContent)
  const names = (await select.locator('option').allInnerTexts()).filter(name => name !== 'Bitte wählen')
  assert.deepEqual(names.sort(), [...crews].sort())
  assert.deepEqual([await select.isDisabled(), await now()], [true, shown])
  await select.click({ force: true })
  await select.focus()
  for (const key of ['ArrowDown', 'End', 'C']) await page.keyboard.press(key)
  if (wanted) await assert.rejects(select.selectOption({ label: wanted }, { timeout: 500 }), /Timeout/)
  assert.deepEqual([await select.isDisabled(), await now(), writes], [true, shown, 0])
  return {
    select, writes: () => writes,
    async open() {
      release()
      await page.waitForFunction(() => !document.getElementById('active-crew').disabled, null, { polling: 'raf' })
    },
    release,
  }
}
export const says = (page, text) => page.getByText(text).filter({ visible: true }).first().waitFor()
export const entry = page => page.locator('[data-tour="meine-crews"]')
/** Waits first: on a phone the navigation shrinks to its narrow form right after loading. */
export async function noOverflow(page, what) {
  const fits = () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 &&
    document.getAnimations().every(animation => animation.playState !== 'running' || !(animation instanceof CSSTransition))
  await page.waitForFunction(fits, null, { timeout: 5000 }).catch(() => assert.fail(`${what}: sideways scrolling`))
}

export async function newcomer(page, nickname) {
  await entry(page).click()
  await page.waitForURL(`${app}/vector/crews`)
  await says(page, 'Keine offenen Einladungen.')
  await says(page, 'Du bist noch in keiner Crew.')
  await page.getByLabel('Spitzname', { exact: true }).fill(nickname)
  await press(page, 'Spitzname speichern')
  await says(page, 'Dein Spitzname ist festgelegt.')
}
export async function createCrew(page, name) {
  await page.goto(`${app}/vector/crews`)
  await page.getByLabel('Name', { exact: true }).fill(name)
  await press(page, 'Crew anlegen')
  await says(page, 'Die Crew ist angelegt')
  return page.url().split('?')[0]
}
export async function invite(page, crewUrl, nickname) {
  await page.goto(crewUrl)
  await page.getByLabel('VECTOR-Spitzname').fill(nickname)
  await press(page, 'Einladen')
}
