// Builds and starts the web app against a running local stack.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../..', import.meta.url))

export async function startWeb(stack, port) {
  const app = `http://127.0.0.1:${port}`
  const env = {
    ...process.env, NEXT_PUBLIC_SUPABASE_URL: stack.url, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: stack.anonKey,
    APP_ORIGIN: app, CITIZEN_ID_ENABLED: 'false', RSI_VERIFICATION_ENABLED: 'false', NEXT_TELEMETRY_DISABLED: '1',
  }
  const next = args => spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), ...args],
    { cwd: root, env, stdio: ['ignore', 'ignore', 'inherit'] })
  assert.equal(await new Promise(resolve => next(['build']).on('close', resolve)), 0, 'next build')
  const server = next(['start', '-H', '127.0.0.1', '-p', String(port)])
  for (let i = 0; ; i++) {
    try { await fetch(`${app}/login`); break } catch (error) { if (i > 100) { server.kill(); throw error } }
    await new Promise(r => setTimeout(r, 100))
  }
  return { app, stop: () => server.kill() }
}
