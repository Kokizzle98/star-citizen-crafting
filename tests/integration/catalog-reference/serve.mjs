#!/usr/bin/env node
// Local read path with invented data for the desktop project: the address of Web and stand-ins for the
// two public addresses of GitHub. Needs only Node and the folder `samples` beside it (samples.mjs writes
// it). Listens on this machine alone. Every request with a cookie or a sign-in gets 400.
//
// node serve.mjs [port]            default 8787
//   GET  /api/catalog/v1             answer of the chosen step
//   GET  /production/api/catalog/v1  always the same answer of PRODUCTION
//   GET  /raw/<owner>/<repo>/<revision>/<path>                 instead of https://raw.githubusercontent.com
//   GET  /api/repos/<owner>/<repo>/commits/<revision>          instead of https://api.github.com
//   GET  /step/<name>                chooses a step of steps.json and answers with what is expected
//   GET  /step/<sequence>/<name>     the same for a step of sequences.json; each sequence starts with an empty profile
//   GET  /requests                   what was asked since the step was chosen

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export async function serve(port = 0, dir = fileURLToPath(new URL('samples/', import.meta.url))) {
  const steps = JSON.parse(await readFile(path.join(dir, 'steps.json'), 'utf8'))
  const sequences = JSON.parse(await readFile(path.join(dir, 'sequences.json'), 'utf8'))
  const all = new Map([...steps.map(s => [s.name, s]), ...sequences.flatMap(q => q.steps.map(s => [`${q.name}/${s.name}`, s]))])
  let step = steps[0]
  let requests = []
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1')
    const send = (status, body, headers = {}) => res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers }).end(body)
    if (req.method !== 'GET') return send(405, '{}')
    if (pathname === '/requests') return send(200, JSON.stringify(requests))
    if (pathname.startsWith('/step/')) {
      const next = all.get(pathname.slice(6))
      if (!next) return send(404, '{}')
      step = next
      requests = []
      return send(200, JSON.stringify(next))
    }
    requests.push(pathname)
    if (req.headers.cookie || req.headers.authorization) return send(400, '{"error":"CREDENTIALS_SENT"}')
    const production = pathname === '/production/api/catalog/v1'
    if (production || pathname === '/api/catalog/v1') {
      if (!production && step.answer === 'html') return send(200, '<!doctype html><title>Sign in</title>', { 'content-type': 'text/html; charset=utf-8' })
      if (!production && !step.reference) return send(503, '{"error":"CATALOG_NOT_AVAILABLE"}', { 'cache-control': 'no-store', 'retry-after': '900' })
      const body = await readFile(path.join(dir, production ? 'references/production.json' : step.reference))
      const etag = `"${createHash('sha256').update(body).digest('hex')}"`
      const headers = { etag, 'cache-control': 'public, max-age=0, s-maxage=60, must-revalidate' }
      if (req.headers['if-none-match'] === etag) return res.writeHead(304, headers).end()
      return send(200, body, headers)
    }
    const commit = pathname.match(/^\/api\/repos\/([\w-]+\/[\w-]+)\/commits\/([0-9a-f]{40})$/)
    const raw = pathname.match(/^\/raw\/([\w-]+\/[\w-]+\/[0-9a-f]{40}\/[\w./-]+\.json)$/)?.[1]
    if (commit && step.fault?.kind === 'refused') return send(403, '{"message":"API rate limit exceeded"}')
    const file = commit ? path.join('commits', commit[1], `${commit[2]}.json`) : raw && !raw.includes('..') ? path.join('raw', raw) : null
    const fault = raw && step.fault?.path === path.basename(raw) ? step.fault.kind : null
    const bytes = file && fault !== 'missing' ? await readFile(path.join(dir, file)).catch(() => null) : null
    if (!bytes) return send(404, '{}')
    if (fault === 'changed') return send(200, Buffer.concat([bytes.subarray(0, -1), Buffer.from(' ')]))
    if (fault === 'cut') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-length': bytes.length })
      return res.write(bytes.subarray(0, bytes.length >> 1), () => res.destroy())
    }
    send(200, bytes, { 'content-type': 'text/plain; charset=utf-8' })
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, steps, sequences, close: () => { server.closeAllConnections(); server.close() } }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { url, steps, sequences } = await serve(Number(process.argv[2] ?? 8787), process.argv[3] && path.resolve(process.argv[3]))
  console.log(`Web: ${url}/api/catalog/v1\nSources: ${url}/raw and ${url}/api/repos; base for the desktop: ${url}\nSteps (GET ${url}/step/<name>): ${steps.map(s => s.name).join(', ')}\nSequences (GET ${url}/step/<sequence>/<name>): ${sequences.map(q => `${q.name}: ${q.steps.map(s => s.name).join(', ')}`).join('; ')}`)
}
