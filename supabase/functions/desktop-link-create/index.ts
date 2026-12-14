// desktop-link-create (ASSET_FREIGABE v1): called by the web page /desktop-login with the
// signed-in user's JWT. Creates a one-time link code (120 s) bound to the desktop state.
import { authUserId, bearer, cleanDeviceName, fail, failFromDb, json, randomToken, readJson, rpc, serve, sha256Hex, TOKEN_RE } from '../_shared/desktop.ts'

Deno.serve(serve(async (req) => {
  if (req.method !== 'POST') return fail('methode')
  const jwt = bearer(req)
  if (!jwt || !(await authUserId(jwt))) return fail('nicht_angemeldet')

  const body = await readJson(req)
  const state = body?.state
  const name = cleanDeviceName(body?.geraet)
  if (typeof state !== 'string' || !TOKEN_RE.test(state) || !name) return fail('eingabe_ungueltig')

  const code = randomToken()
  const result = await rpc('desktop_link_create', {
    p_state_hash: await sha256Hex(state), p_code_hash: await sha256Hex(code), p_device_name: name,
  }, jwt)
  if (!result.ok || !result.data) return result.status === 401 ? fail('nicht_angemeldet') : fail('intern')
  if (!result.data.ok) return failFromDb(result.data)
  return json(200, { code })
}))
