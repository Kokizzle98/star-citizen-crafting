// desktop-logout (ASSET_FREIGABE v1): revokes the calling device.
import { bearer, fail, failFromDb, json, rpc, serve, sha256Hex, TOKEN_RE } from '../_shared/desktop.ts'

Deno.serve(serve(async (req) => {
  if (req.method !== 'POST') return fail('methode')
  const token = bearer(req)
  if (!token || !TOKEN_RE.test(token)) return fail('token_ungueltig')
  const result = await rpc('desktop_logout_server', { p_token_hash: await sha256Hex(token) })
  if (!result.ok || !result.data) return fail('intern')
  if (!result.data.ok) return failFromDb(result.data)
  return json(200, { ok: true })
}))
