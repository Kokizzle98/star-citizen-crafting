// desktop-link-redeem (ASSET_FREIGABE v1): Vector Desktop exchanges the one-time code for a
// device token. No user session; the code is the proof. Limited to 10 attempts per hour and
// client address (stored only as a hash).
import { clientAddress, cleanAppVersion, cleanDeviceName, fail, failFromDb, json, randomToken, readJson, rpc, serve, sha256Hex, TOKEN_RE } from '../_shared/desktop.ts'

Deno.serve(serve(async (req) => {
  if (req.method !== 'POST') return fail('methode')
  const body = await readJson(req)
  const code = body?.code
  const state = body?.state
  if (typeof code !== 'string' || !TOKEN_RE.test(code) || typeof state !== 'string' || !TOKEN_RE.test(state)) {
    return fail('eingabe_ungueltig')
  }

  const token = randomToken()
  const result = await rpc('desktop_link_redeem_server', {
    p_code_hash: await sha256Hex(code),
    p_state_hash: await sha256Hex(state),
    p_token_hash: await sha256Hex(token),
    p_device_name: cleanDeviceName(body?.geraet) ?? 'Vector Desktop',
    p_app_version: cleanAppVersion(body?.app_version),
    p_client_hash: await sha256Hex(`redeem:${clientAddress(req)}`),
  })
  if (!result.ok || !result.data) return fail('intern')
  if (!result.data.ok) return failFromDb(result.data)
  return json(200, {
    geraete_token: token,
    nutzer: { anzeigename: result.data.anzeigename },
    geraet_id: result.data.geraet_id,
  })
}))
