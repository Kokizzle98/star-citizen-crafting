import { createHash } from 'node:crypto'

// What is active, for the desktop (docs/proposed/CATALOG_REFERENCE_V3.md). The
// database decides; this only carries its answer to the public address. Anything
// but a clear answer becomes 503, and a client keeps what it has.

const FIELDS = 'activation_seq,catalog_revision,channel,content_sha256,environment,game_version,generator_version,inputs,outputs,release_id,schema_version,sources'

function isReference(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).sort().join() === FIELDS
}

/** The ETags of If-None-Match; `*` is not one of them, because nobody can hold an unnamed state. */
const matches = (header: string | null, etag: string) =>
  (header ?? '').split(',').some(value => value.trim().replace(/^W\//, '') === etag)

export async function catalogReferenceResponse(
  request: Request,
  config: { url?: string; key?: string },
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  let reference: unknown = null
  try {
    if (config.url && config.key) {
      const answer = await fetchFn(`${config.url.replace(/\/+$/, '')}/rest/v1/rpc/get_catalog_reference_v1`, {
        method: 'POST', headers: { apikey: config.key, 'content-type': 'application/json' }, body: '{}',
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8_000),
      })
      if (answer.ok) reference = await answer.json()
    }
  } catch { /* answered below */ }
  if (!isReference(reference)) {
    return Response.json({ error: 'CATALOG_NOT_AVAILABLE' }, { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '900' } })
  }
  const body = JSON.stringify(reference)
  const etag = `"${createHash('sha256').update(body).digest('hex')}"`
  const headers = {
    ETag: etag, 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff',
    // One question to the database a minute, however many clients ask. A cached older
    // answer does no harm: its `activation_seq` is lower.
    'Cache-Control': 'public, max-age=0, s-maxage=60, must-revalidate',
  }
  return matches(request.headers.get('if-none-match'), etag) ? new Response(null, { status: 304, headers }) : new Response(body, { headers })
}
