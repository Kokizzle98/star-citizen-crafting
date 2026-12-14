// Parameters and callback URL of the Vector Desktop device login (contract ASSET_FREIGABE v1).
// Pure functions without server imports so they can be unit-tested.
//
// The callback target is fixed: host 127.0.0.1, ports 8942 to 8949, path /auth/callback.
// No other host, scheme or path can be produced from the query parameters.

export const DESKTOP_PORT_MIN = 8942
export const DESKTOP_PORT_MAX = 8949
const STATE_RE = /^[A-Za-z0-9_-]{43}$/
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g

export type DesktopLoginParams = { state: string; port: number; geraet: string }

function single(raw: unknown): string | null {
  return typeof raw === 'string' ? raw : null
}

export function parseDesktopLoginParams(raw: {
  state?: unknown; port?: unknown; geraet?: unknown
}): DesktopLoginParams | null {
  const state = single(raw.state)
  const portText = single(raw.port)
  const geraetText = single(raw.geraet)
  if (!state || !STATE_RE.test(state)) return null
  if (!portText || !/^\d{4}$/.test(portText)) return null
  const port = Number(portText)
  if (port < DESKTOP_PORT_MIN || port > DESKTOP_PORT_MAX) return null
  const geraet = (geraetText ?? '').replace(CONTROL_CHARACTERS, '').trim()
  if (geraet.length < 1 || geraet.length > 60) return null
  return { state, port, geraet }
}

export function desktopLoginPath(params: DesktopLoginParams, extra?: Record<string, string>): string {
  const query = new URLSearchParams({ state: params.state, port: String(params.port), geraet: params.geraet, ...extra })
  return `/desktop-login?${query.toString()}`
}

export function buildDesktopCallbackUrl(params: DesktopLoginParams, code: string): string {
  if (!parseDesktopLoginParams({ state: params.state, port: String(params.port), geraet: params.geraet })) {
    throw new Error('DESKTOP_LOGIN_PARAMS_INVALID')
  }
  if (!STATE_RE.test(code)) throw new Error('DESKTOP_LINK_CODE_INVALID')
  const url = new URL(`http://127.0.0.1:${params.port}/auth/callback`)
  url.searchParams.set('state', params.state)
  url.searchParams.set('code', code)
  return url.toString()
}

export const DESKTOP_LOGIN_ERRORS: Record<string, string> = {
  nicht_freigegeben: 'Dein Konto ist für Vector Desktop noch nicht freigegeben.',
  gesperrt: 'Dein Zugang zu Vector Desktop ist gesperrt.',
  limit: 'Zu viele Anmeldeversuche. Bitte warte etwas und versuche es dann erneut.',
  nicht_angemeldet: 'Deine Sitzung ist abgelaufen. Bitte melde dich erneut an.',
  intern: 'Die Verbindung mit Vector ist fehlgeschlagen. Bitte versuche es erneut.',
}

export function desktopLoginErrorText(code: unknown): string | null {
  return typeof code === 'string' && code in DESKTOP_LOGIN_ERRORS ? DESKTOP_LOGIN_ERRORS[code] : null
}
