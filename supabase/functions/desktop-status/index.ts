// desktop-status (ASSET_FREIGABE v1): approval state of the calling device's user.
import { checkDevice, json, serve } from '../_shared/desktop.ts'

Deno.serve(serve(async (req) => {
  const checked = await checkDevice(req, 'desktop-status')
  if ('response' in checked) return checked.response
  return json(200, {
    freigegeben: true,
    gesperrt: false,
    anzeigename: checked.device.anzeigename,
    geraet_id: checked.device.geraet_id,
  })
}))
