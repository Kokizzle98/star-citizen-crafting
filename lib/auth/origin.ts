// The address of this deployment (APP_ORIGIN). A missing or unusable value is
// reported as null and never replaced by a guess: a visitor of the public site
// must not be sent to localhost.
export function appOrigin(env: Record<string, string | undefined> = process.env): string | null {
  try {
    const url = new URL(env.APP_ORIGIN ?? '')
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null
    if (url.protocol === 'https:') return isLocal(url.hostname) && env.VERCEL_ENV === 'production' ? null : url.origin
    return url.protocol === 'http:' && isLocal(url.hostname) && env.VERCEL_ENV !== 'production' ? url.origin : null
  } catch {
    return null
  }
}

const isLocal = (host: string) => host === 'localhost' || host === '127.0.0.1' || host === '[::1]'

/**
 * 303 to a page of this site. Without a usable APP_ORIGIN the address stays
 * relative, so the browser remains on the host it asked.
 */
export function seeOther(path: string, origin = appOrigin()): Response {
  return new Response(null, { status: 303, headers: { Location: origin ? new URL(path, origin).toString() : path } })
}
