import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'
import config from '../next.config.mjs'

// The image endpoint stays closed as long as no page needs it.
test('no page uses next/image and the endpoint is switched off', async () => {
  assert.equal(config.images?.unoptimized, true)
  for (const directory of ['app', 'components', 'lib']) {
    const root = new URL(`../${directory}/`, import.meta.url)
    for (const file of await readdir(root, { recursive: true })) {
      if (/\.tsx?$/.test(file)) assert.doesNotMatch(await readFile(new URL(file.replaceAll('\\', '/'), root), 'utf8'), /from ['"]next\/image['"]/, file)
    }
  }
})
