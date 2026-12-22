// The OAuth 2.1 sign-in of a desktop client with PKCE against the local stack.
// `admin` is the client with the service key; it only registers the client.

import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'

export const desktopCallbacks = [8950, 8951, 8952, 8953].map(port => `http://127.0.0.1:${port}/oauth/callback`)
export const callback = desktopCallbacks[0]

export function desktopAuth(stack, admin) {
  const register = async (name, uris) => {
    const { data, error } = await admin.auth.admin.oauth.createClient({
      client_name: name, redirect_uris: uris, client_type: 'public', token_endpoint_auth_method: 'none' })
    assert.equal(error, null, error?.message)
    assert.equal(data.client_secret ?? null, null, 'a public client has no secret')
    return data.client_id
  }
  const pkce = () => {
    const verifier = randomBytes(32).toString('base64url')
    return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
  }
  const authorize = async (clientId, { challenge, uri = callback, method = 'S256', scope = 'email', state = 'state-1' }) => {
    const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: uri, scope, state })
    if (challenge) { query.set('code_challenge', challenge); query.set('code_challenge_method', method) }
    const response = await fetch(`${stack.url}/auth/v1/oauth/authorize?${query}`, { redirect: 'manual', headers: { apikey: stack.anonKey } })
    const location = response.headers.get('location')
    return { status: response.status, location, id: location && new URL(location).searchParams.get('authorization_id') }
  }
  const token = async params => {
    const response = await fetch(`${stack.url}/auth/v1/oauth/token`, {
      method: 'POST', headers: { apikey: stack.anonKey, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
    })
    return { status: response.status, body: await response.json() }
  }
  const exchange = (clientId, code, verifier, uri = callback) =>
    token({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: uri })
  const renew = (clientId, refresh) => token({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refresh })
  /** The whole way a desktop client takes; `web` is the signed-in browser. */
  const signIn = async (web, clientId) => {
    const { verifier, challenge } = pkce()
    const { id } = await authorize(clientId, { challenge })
    const details = await web.supabase.auth.oauth.getAuthorizationDetails(id)
    assert.equal(details.error, null, details.error?.message)
    let target = details.data.redirect_url
    if (!target) {
      const approved = await web.supabase.auth.oauth.approveAuthorization(id, { skipBrowserRedirect: true })
      assert.equal(approved.error, null, approved.error?.message)
      target = approved.data.redirect_url
    }
    const back = new URL(target)
    assert.equal(back.origin + back.pathname, callback)
    assert.equal(back.searchParams.get('state'), 'state-1')
    const { status, body } = await exchange(clientId, back.searchParams.get('code'), verifier)
    assert.equal(status, 200, JSON.stringify(body))
    return { token: body.access_token, refresh: body.refresh_token, clientId, code: back.searchParams.get('code'), verifier, details: details.data }
  }
  return { register, pkce, authorize, exchange, renew, signIn }
}
