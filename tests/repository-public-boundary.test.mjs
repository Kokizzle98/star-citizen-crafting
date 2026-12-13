// Public repository boundary guard (GOV-5, docs/governance/AI_OPERATING_MODEL.md section 5a).
//
// The repository is public. Private local content of the owner (private archive, local
// environment files, CLI link state, keys, dumps) must never be tracked. This test fails when a
// tracked file has a forbidden name, or contains a private local path or a high-confidence
// secret pattern. It backs up the agents' own staging check; it does not replace it.
// It reads only tracked files (git ls-files) and never prints a matched value.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SELF = 'tests/repository-public-boundary.test.mjs'
const MAX_BYTES = 8 * 1024 * 1024

function trackedFiles() {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 })
  return out.toString('utf8').split('\0').filter(Boolean)
}

// Tracked file names that are never allowed. `.env.example` is the only tracked env file.
const FORBIDDEN_NAMES = [
  { label: 'local environment file', test: (f) => /(^|\/)\.env(\.[^/]+)?$/.test(f) && f !== '.env.example' },
  { label: 'key or certificate file', test: (f) => /\.(pem|key|p12|pfx)$/i.test(f) },
  { label: 'Supabase CLI link state', test: (f) => /(^|\/)supabase\/\.temp\//.test(f) },
  { label: 'Vercel CLI link state', test: (f) => /(^|\/)\.vercel\//.test(f) },
]

const CONTENT_PATTERNS = [
  { label: 'Windows user profile path', re: /[A-Za-z]:\\{1,2}Users\\{1,2}[A-Za-z0-9._-]+/ },
  { label: 'macOS user profile path', re: /\/Users\/[A-Za-z0-9._-]+\/(Documents|Desktop|Library|OneDrive)/ },
  { label: 'private key block', re: /-----BEGIN (RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/ },
  { label: 'Supabase secret key', re: /sb_secret_[A-Za-z0-9_-]{20,}/ },
  { label: 'JWT-shaped token', re: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  { label: 'GitHub token', re: /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/ },
  { label: 'AWS access key id', re: /\bAKIA[0-9A-Z]{16}\b/ },
]

// Explicit, reviewed exceptions: synthetic fixtures that exist to test secret detection.
// Each entry allows exactly one label in exactly one file.
const ALLOWED = new Set([
  'tests/blueprint-sync-runner.test.mjs|Supabase secret key',
  'tests/project-lead-evidence.test.mjs|private key block',
])

test('no tracked file has a forbidden private file name', () => {
  const hits = []
  for (const file of trackedFiles()) {
    for (const rule of FORBIDDEN_NAMES) if (rule.test(file)) hits.push(`${rule.label}: ${file}`)
  }
  assert.deepEqual(hits, [], 'private files are tracked; remove them from Git and tell the owner')
})

test('no tracked file contains a private local path or a secret pattern', () => {
  const hits = []
  for (const file of trackedFiles()) {
    if (file === SELF) continue
    const abs = path.join(ROOT, file)
    let size
    try {
      size = statSync(abs).size
    } catch {
      continue // deleted in the working tree
    }
    if (size > MAX_BYTES) continue
    const buf = readFileSync(abs)
    if (buf.includes(0)) continue // binary
    const text = buf.toString('utf8')
    for (const { label, re } of CONTENT_PATTERNS) {
      if (re.test(text) && !ALLOWED.has(`${file}|${label}`)) hits.push(`${label}: ${file}`)
    }
  }
  // Only file and pattern label are reported, never the matched value.
  assert.deepEqual(hits, [], 'private content is tracked; remove it and tell the owner')
})

test('every allowlisted exception still exists', () => {
  const files = new Set(trackedFiles())
  for (const entry of ALLOWED) {
    const [file, label] = entry.split('|')
    assert.ok(files.has(file), `stale allowlist entry: ${entry}`)
    const { re } = CONTENT_PATTERNS.find((p) => p.label === label)
    assert.ok(re.test(readFileSync(path.join(ROOT, file), 'utf8')), `stale allowlist entry: ${entry}`)
  }
})
