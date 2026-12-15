// Contract test for database/migrations/ops/001_keepalive.sql and its workflow.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

const sql = await readFile(new URL('../database/migrations/ops/001_keepalive.sql', import.meta.url), 'utf8')
const wf = await readFile(new URL('../.github/workflows/vector-supabase-keepalive.yml', import.meta.url), 'utf8')

test('keepalive() returns ok and is executable by anon only, not PUBLIC', async () => {
  const db = new PGlite()
  await db.exec(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE other NOLOGIN;`)
  await db.exec(sql)
  assert.equal((await db.query('select public.keepalive() as v')).rows[0].v, 'ok')
  await db.exec('set role anon')
  assert.equal((await db.query('select public.keepalive() as v')).rows[0].v, 'ok')
  await db.exec('reset role; set role other')
  await assert.rejects(() => db.query('select public.keepalive()'), /permission denied/)
})

test('workflow uses secrets only and has schedule and workflow_dispatch', () => {
  assert.match(wf, /schedule:/)
  assert.match(wf, /workflow_dispatch:/)
  assert.doesNotMatch(wf, /https:\/\/[a-z0-9]+\.supabase\.co/)
  assert.doesNotMatch(wf, /eyJ[A-Za-z0-9_-]{10,}/)
  assert.match(wf, /secrets\.SUPABASE_DEVELOP_URL/)
  assert.doesNotMatch(wf, /&&\s*secrets\./, 'no ternary secret selection (falls back silently when empty)')
  assert.match(wf, /secrets\.SUPABASE_PRODUCTION_ANON_KEY/)
})

test('workflow fails closed: per-target secrets, explicit checks, no cross-target fallback', () => {
  assert.match(wf, /set -euo pipefail/)
  assert.match(wf, /develop\) SUPABASE_URL="\$\{DEVELOP_URL:-\}"/)
  assert.match(wf, /production\) SUPABASE_URL="\$\{PRODUCTION_URL:-\}"/)
  assert.match(wf, /Unknown target/)
  assert.match(wf, /-z "\$\{SUPABASE_URL\}"/)
  assert.match(wf, /--fail/)
  assert.match(wf, /\[ "\$body" != '"ok"' \]/)
})
