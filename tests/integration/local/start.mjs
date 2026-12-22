// Local start for a joint look and for the first HTTP test with the desktop
// client. See README.md. Everything is created per run and deleted at the end.
//
//   node tests/integration/local/start.mjs                    web app and services
//   node tests/integration/local/start.mjs --examples FILE    writes example answers and ends

import { writeFile } from 'node:fs/promises'
import { uuid7 } from '../../blueprint-sync-fixture.mjs'
import { helpers } from '../../blueprint-sync-scenarios.mjs'
import { desktopAuth, desktopCallbacks } from '../blueprint-sync/desktop.mjs'
import { httpDriver } from '../blueprint-sync/driver.mjs'
import { loadLiveCatalog } from '../blueprint-sync/live-catalog.mjs'
import { startStack } from '../blueprint-sync/stack.mjs'
import { recordExamples } from './examples.mjs'
import { startWeb } from './web.mjs'

const v1 = () => ({ p_contract_version: 1, p_operation_id: uuid7() })
const file = process.argv[2] === '--examples' ? process.argv[3] : null
if (process.argv.length > 2 && !file) throw new Error('usage: start.mjs [--examples FILE]')

if (file) {
  const stack = await startStack()
  try {
    await writeFile(file, `${JSON.stringify(await recordExamples(stack), null, 2)}\n`)
  } finally {
    await stack.stop()
  }
} else {
  const appPort = Number(process.env.VECTOR_APP_PORT ?? 3999)
  const stack = await startStack({ gatewayPort: Number(process.env.VECTOR_API_PORT ?? 54321), siteUrl: `http://127.0.0.1:${appPort}` })
  let web
  const stop = async () => { web?.stop(); await stack.stop(); process.exit() }
  process.on('SIGINT', stop).on('SIGTERM', stop)
  try {
    const { d, admin, password } = httpDriver(stack)
    await loadLiveCatalog(stack, admin)
    const accounts = []
    for (const name of ['anna', 'ben']) accounts.push(await d.createUser(null, `${name}@example.invalid`))

    // A third account with a crew, a player and a small inventory.
    const h = helpers(d)
    const demo = await d.createUser(null, 'demo@example.invalid')
    const session = await d.login(demo)
    await h.ok(session, 'set_my_nickname_v1', { ...v1(), p_nickname: 'demo_pilot' })
    const player = await h.addPlayer(session, 'Demo-One')
    const { group_id: group } = await h.ok(session, 'create_crew_v1', { ...v1(), p_name: 'Demo-Crew' })
    await h.join(session, group, player)
    await stack.sql(`UPDATE public.game_accounts SET verification_status = 'VERIFIED', verification_method = 'MANUAL_ADMIN',
      verified_at = now(), is_primary = true WHERE id = $1`, [player])
    await stack.sql(`INSERT INTO public.inventory (user_id, player_name, material, amount, amount_micro_scu, input_unit, quality, location_id, updated_at)
      SELECT $1, 'Demo-One', 'Agricium', 12.5, 12500000, 'SCU', 740, id, '2025-11-28T18:47:00Z' FROM public.inventory_locations`, [demo.id])

    const clientId = await desktopAuth(stack, admin).register('VECTOR Desktop', desktopCallbacks)
    await stack.sql('INSERT INTO private.blueprint_desktop_client (client_id) VALUES ($1)', [clientId])
    web = await startWeb(stack, appPort)
    console.log(`
Web app:          ${web.app}
Accounts:         anna@example.invalid, ben@example.invalid (new), demo@example.invalid (with crew and inventory)
Password for all: ${password}

For the desktop client
API address:      ${stack.url}
Public key:       ${stack.anonKey}
OAuth client id:  ${clientId}
Callbacks:        ${desktopCallbacks.join(', ')}

Valid for this run only. End with Ctrl+C.`)
  } catch (error) {
    console.error(error)
    await stop()
  }
}
