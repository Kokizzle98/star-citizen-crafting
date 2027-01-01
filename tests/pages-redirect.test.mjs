import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { TARGET, problemsOf } from '../scripts/check-pages-redirect.mjs'
import { readText } from './fabricator-fixture.mjs'

// The GitHub Pages entry: what the workflow writes, and the check before the upload.

const workflow = await readText('.github/workflows/vector-pages-redirect.yml')
/** The page exactly as the workflow writes it. */
const page = workflow.match(/index\.html <<'HTML'\n([\s\S]*?)\n\s*HTML\n/)[1].replace(/^ {10}/gm, '')
const OLD = 'https://https://sc-vector-terminal.vercel.app/'

test('the generated page leads to the public address in all four places', () => {
  assert.equal(TARGET, 'https://vectorverse.app/')
  assert.deepEqual(problemsOf(page), [])
  assert.equal(page.split(TARGET).length - 1, 4)
})

test('the page as it was published before is refused, also with one wrong place only', () => {
  assert.equal(problemsOf(page.replaceAll(TARGET, OLD)).length >= 4, true)
  const parts = page.split(TARGET)
  for (const wrong of [OLD, 'https://https://vectorverse.app/', 'http://vectorverse.app/', 'https://vectorverse.app', 'https://sc-vector-terminal.vercel.app/', '']) {
    for (let place = 1; place < parts.length; place++) {
      const html = parts.slice(0, place).join(TARGET) + wrong + parts.slice(place).join(TARGET)
      assert.notDeepEqual(problemsOf(html), [], `${wrong} at place ${place}`)
    }
  }
})

test('the workflow checks both files before anything is uploaded', async () => {
  const order = ['cp pages-redirect/index.html pages-redirect/404.html', 'node scripts/check-pages-redirect.mjs pages-redirect', 'actions/upload-pages-artifact', 'actions/deploy-pages']
  const places = order.map(text => workflow.indexOf(text))
  assert.ok(places.every((place, i) => place > (places[i - 1] ?? 0)), places.join())
  const directory = await mkdtemp(path.join(os.tmpdir(), 'pages-redirect-'))
  const check = () => spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/check-pages-redirect.mjs', import.meta.url)), directory]).status
  try {
    await writeFile(path.join(directory, 'index.html'), page)
    assert.equal(check(), 1, '404.html is missing')
    await writeFile(path.join(directory, '404.html'), page.replaceAll(TARGET, OLD))
    assert.equal(check(), 1, '404.html is the old one')
    await writeFile(path.join(directory, '404.html'), page)
    assert.equal(check(), 0)
  } finally { await rm(directory, { recursive: true, force: true }) }
})
