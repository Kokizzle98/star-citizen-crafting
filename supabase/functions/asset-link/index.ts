// asset-link (ASSET_FREIGABE v1): short-lived GitHub download URL for one release asset of
// the private asset repository. The file itself goes directly from GitHub to Vector.
// Order: device check (cheap, before any GitHub call) -> asset metadata (repository-scoped,
// gives the size) -> limit check and log -> signed redirect URL.
import { assetRedirectUrl, bearer, checkDevice, fail, githubFetch, json, LINK_VALID_SECONDS, parseAssetId, readJson, serve, TOKEN_RE } from '../_shared/desktop.ts'

Deno.serve(serve(async (req) => {
  if (req.method !== 'POST') return fail('methode')
  const token = bearer(req)
  if (!token || !TOKEN_RE.test(token)) return fail('token_ungueltig')
  const body = await readJson(req)
  const assetId = parseAssetId(body?.asset_id)
  if (!assetId) return fail('eingabe_ungueltig')

  const pre = await checkDevice(req, 'asset-link-pre', assetId)
  if ('response' in pre) return pre.response

  const meta = await githubFetch(`/releases/assets/${assetId}`)
  if (meta.status === 404) return fail('asset_unbekannt')
  if (!meta.ok) return fail('github')
  const asset = await meta.json().catch(() => null)
  if (typeof asset?.size !== 'number' || asset.state !== 'uploaded') return fail('asset_unbekannt')

  const checked = await checkDevice(req, 'asset-link', assetId, asset.size)
  if ('response' in checked) return checked.response

  const url = await assetRedirectUrl(assetId)
  if (!url) return fail('github')
  return json(200, { url, gueltig_s: LINK_VALID_SECONDS })
}))
