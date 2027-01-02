// Pure checks of the personal desktop sign-in (OAuth 2.1 with PKCE). It is
// separate from /desktop-login, which only links a device for public assets.

export type DesktopConsentRequest = { client: string; address: string; scopes: string[] }

export function parseAuthorizationId(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(value) ? value : null
}

// Exactly the addresses registered for Vector Desktop. 8942 to 8949 belong to
// the separate device link for assets.
const CALLBACK_PORTS = ['8950', '8951', '8952', '8953']

/** The only place a code may go: the callback of Vector Desktop on this computer. */
export function isDesktopCallback(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' && CALLBACK_PORTS.includes(url.port) &&
      url.pathname === '/oauth/callback' && url.username === '' && url.password === '' && url.hash === ''
  } catch {
    return false
  }
}

/** Client name, exact address and permissions, or null when not a desktop request. */
export function parseConsentRequest(details: unknown): DesktopConsentRequest | null {
  if (typeof details !== 'object' || details === null) return null
  const { client, redirect_uri: address, scope } = details as Record<string, unknown>
  const name = (client as { name?: unknown } | null | undefined)?.name
  if (typeof name !== 'string' || name.trim() === '' || !isDesktopCallback(address)) return null
  return { client: name, address, scopes: typeof scope === 'string' ? scope.split(' ').filter(Boolean) : [] }
}

const SCOPES: Record<string, string> = {
  openid: 'dich eindeutig erkennen',
  email: 'deine E-Mail-Adresse sehen',
  profile: 'deine Profilangaben sehen',
  phone: 'deine Telefonnummer sehen',
}
export const scopeText = (scope: string) => Object.hasOwn(SCOPES, scope) ? SCOPES[scope] : scope
