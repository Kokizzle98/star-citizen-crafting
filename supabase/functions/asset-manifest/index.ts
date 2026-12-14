// asset-manifest (ASSET_FREIGABE v1): content of assets.json of the latest release in the
// private asset repository. Only the small manifest passes through; model files never do.
import { checkDevice, fail, json, readManifest, serve } from '../_shared/desktop.ts'

Deno.serve(serve(async (req) => {
  const checked = await checkDevice(req, 'asset-manifest')
  if ('response' in checked) return checked.response
  const result = await readManifest()
  if ('error' in result) return fail('github')
  return json(200, result.manifest)
}))
