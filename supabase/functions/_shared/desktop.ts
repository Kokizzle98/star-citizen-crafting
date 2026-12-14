// Shared helpers of the Vector Desktop Edge Functions (contract ASSET_FREIGABE v1).
//
// Security rules kept here in one place:
// - Device tokens, link codes, states and client addresses leave this module only as
//   SHA-256 hex digests (the database never sees raw values).
// - GITHUB_ASSETS_TOKEN is read only inside githubFetch() and is never returned, logged
//   or put into an error text.
// - Error bodies are always {"fehler", "text"} (+ retry_after_s for 429).
//
// This module has no import side effects so that it can be unit-tested outside Deno.

export const LINK_VALID_SECONDS = 300
const MANIFEST_MAX_BYTES = 2 * 1024 * 1024

export type ErrorCode =
  | 'token_ungueltig' | 'nicht_angemeldet' | 'nicht_freigegeben' | 'gesperrt'
  | 'code_abgelaufen' | 'limit' | 'github' | 'asset_unbekannt' | 'eingabe_ungueltig'
  | 'methode' | 'intern'

const ERRORS: Record<ErrorCode, { status: number; text: string }> = {
  token_ungueltig: { status: 401, text: 'Die Anmeldung dieses Geräts ist nicht mehr gültig. Bitte melde Vector neu an.' },
  nicht_angemeldet: { status: 401, text: 'Bitte melde dich auf der VECTOR-Webseite an.' },
  nicht_freigegeben: { status: 403, text: 'Dein Konto ist für Vector Desktop noch nicht freigegeben.' },
  gesperrt: { status: 403, text: 'Dein Zugang zu Vector Desktop ist gesperrt.' },
  code_abgelaufen: { status: 410, text: 'Der Anmeldecode ist abgelaufen oder wurde schon benutzt. Bitte starte die Anmeldung neu.' },
  limit: { status: 429, text: 'Zu viele Anfragen. Bitte versuche es später erneut.' },
  github: { status: 502, text: 'Die Modelldateien sind gerade nicht erreichbar. Bitte versuche es später erneut.' },
  asset_unbekannt: { status: 404, text: 'Diese Modelldatei gibt es nicht (mehr).' },
  eingabe_ungueltig: { status: 400, text: 'Ungültige Anfrage.' },
  methode: { status: 405, text: 'Methode nicht erlaubt.' },
  intern: { status: 500, text: 'Interner Fehler. Bitte versuche es später erneut.' },
}

const BASE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: BASE_HEADERS })
}

export function fail(code: ErrorCode, retryAfterS?: number): Response {
  const { status, text } = ERRORS[code] ?? ERRORS.intern
  const body: Record<string, unknown> = { fehler: code, text }
  if (code === 'limit') body.retry_after_s = Math.max(1, Math.ceil(retryAfterS ?? 60))
  return json(status, body)
}

// Maps a database result {ok:false, fehler, retry_after_s} to a response.
export function failFromDb(result: { fehler?: string; retry_after_s?: number }): Response {
  const code = (result?.fehler ?? 'intern') as ErrorCode
  return fail(code in ERRORS ? code : 'intern', result?.retry_after_s)
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

export function randomToken(bytes = 32): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes))
  let bin = ''
  for (const b of raw) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// 32 random bytes in base64url without padding = 43 characters.
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/

export function bearer(req: Request): string | null {
  const header = req.headers.get('authorization') ?? ''
  const match = /^Bearer\s+(\S+)$/i.exec(header)
  return match ? match[1] : null
}

export function cleanDeviceName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return name.length >= 1 && name.length <= 60 ? name : null
}

export function cleanAppVersion(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const v = raw.trim()
  return /^[0-9A-Za-z.+_-]{1,40}$/.test(v) ? v : null
}

export function parseAssetId(raw: unknown): number | null {
  const n = typeof raw === 'string' && /^\d{1,15}$/.test(raw) ? Number(raw) : raw
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : null
}

export async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  if (req.method !== 'POST') return {}
  try {
    const text = await req.text()
    if (text.length > 4096) return null
    if (!text.trim()) return {}
    const value = JSON.parse(text)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

export function clientAddress(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for') ?? ''
  return forwarded.split(',')[0].trim() || req.headers.get('cf-connecting-ip') || 'unknown'
}

// --- runtime environment ---------------------------------------------------

type Env = { get(name: string): string | undefined }
declare const Deno: { env: Env }

function env(name: string): string {
  const value = Deno.env.get(name)
  if (!value) throw new Error(`ENV_MISSING:${name}`)
  return value
}

// Calls a PostgREST RPC. With key = service role it runs as service_role; with a user JWT it
// runs as that user (authenticated).
export async function rpc(fn: string, args: Record<string, unknown>, userJwt?: string): Promise<{ ok: boolean; status: number; data: any }> {
  const url = `${env('SUPABASE_URL')}/rest/v1/rpc/${fn}`
  const key = userJwt ? env('SUPABASE_ANON_KEY') : env('SUPABASE_SERVICE_ROLE_KEY')
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${userJwt ?? key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  })
  const data = await res.json().catch(() => null)
  return { ok: res.ok, status: res.status, data }
}

export async function authUserId(userJwt: string): Promise<string | null> {
  const res = await fetch(`${env('SUPABASE_URL')}/auth/v1/user`, {
    headers: { apikey: env('SUPABASE_ANON_KEY'), Authorization: `Bearer ${userJwt}` },
  })
  if (!res.ok) return null
  const user = await res.json().catch(() => null)
  return typeof user?.id === 'string' ? user.id : null
}

// Checks the device token for one call (and writes the access log). Returns either the
// device context or a ready error response.
export async function checkDevice(
  req: Request, action: 'desktop-status' | 'asset-manifest' | 'asset-link' | 'asset-link-pre',
  assetId: number | null = null, bytes: number | null = null,
): Promise<{ device: { geraet_id: string; anzeigename: string } } | { response: Response }> {
  const token = bearer(req)
  if (!token || !TOKEN_RE.test(token)) return { response: fail('token_ungueltig') }
  const result = await rpc('desktop_device_check_server', {
    p_token_hash: await sha256Hex(token), p_action: action, p_asset_id: assetId, p_bytes: bytes,
  })
  if (!result.ok || !result.data) return { response: fail('intern') }
  if (!result.data.ok) return { response: failFromDb(result.data) }
  return { device: result.data }
}

// The asset repository ("owner/name") is configured only as the secret GITHUB_ASSETS_REPO;
// there is deliberately no fallback in this public source.
function assetRepo(): string | null {
  const repo = Deno.env.get('GITHUB_ASSETS_REPO') ?? ''
  const match = /^([A-Za-z0-9-]{1,39})\/([A-Za-z0-9_.-]{1,100})$/.exec(repo)
  return match && match[2] !== '.' && match[2] !== '..' ? repo : null
}

// GitHub REST call with the read-only asset token. Redirects are never followed, so the
// signed download URL can be handed out without fetching the file.
export async function githubFetch(path: string, accept = 'application/vnd.github+json'): Promise<Response> {
  const repo = assetRepo()
  if (!Deno.env.get('GITHUB_ASSETS_TOKEN') || !repo) {
    // Secrets not set (or invalid): answer like an unreachable GitHub (502 github), never 500.
    console.error('desktop_github_config_missing')
    return new Response(null, { status: 503 })
  }
  return await fetch(`https://api.github.com/repos/${repo}${path}`, {
    method: 'GET',
    redirect: 'manual',
    headers: {
      Authorization: `Bearer ${env('GITHUB_ASSETS_TOKEN')}`,
      Accept: accept,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'vector-asset-gateway',
    },
  })
}

export async function assetRedirectUrl(assetId: number): Promise<string | null> {
  const res = await githubFetch(`/releases/assets/${assetId}`, 'application/octet-stream')
  await res.body?.cancel()
  const location = res.headers.get('location')
  if (res.status < 300 || res.status >= 400 || !location || !location.startsWith('https://')) return null
  return location
}

export async function readManifest(): Promise<{ manifest: unknown } | { error: 'github' }> {
  const release = await githubFetch('/releases/latest')
  if (!release.ok) return { error: 'github' }
  const data = await release.json().catch(() => null)
  const asset = Array.isArray(data?.assets) ? data.assets.find((a: any) => a?.name === 'assets.json') : null
  const id = parseAssetId(asset?.id)
  if (!id || typeof asset.size !== 'number' || asset.size > MANIFEST_MAX_BYTES) return { error: 'github' }
  const url = await assetRedirectUrl(id)
  if (!url) return { error: 'github' }
  // The signed URL needs no credentials; the token is not sent to the storage host.
  const file = await fetch(url, { redirect: 'follow' })
  if (!file.ok) return { error: 'github' }
  const text = await file.text()
  if (text.length > MANIFEST_MAX_BYTES) return { error: 'github' }
  try {
    return { manifest: JSON.parse(text) }
  } catch {
    return { error: 'github' }
  }
}

export function serve(handler: (req: Request) => Promise<Response>): (req: Request) => Promise<Response> {
  return async (req: Request) => {
    if (req.method !== 'POST' && req.method !== 'GET') return fail('methode')
    try {
      return await handler(req)
    } catch (error) {
      // Only the error class and a short code are logged, never headers, tokens or bodies.
      console.error('desktop_function_error', error instanceof Error ? error.message.slice(0, 80) : 'unknown')
      return fail('intern')
    }
  }
}
