import 'server-only'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { crewInventoryResult, ownInventoryResult, type CrewInventoryResult, type OwnInventoryResult } from './inventory-result'

export type { CrewInventoryResult, InventoryRow, OwnInventoryResult, OwnInventoryRow } from './inventory-result'

/** Own stock of one own player, private lots included. Independent of any crew. */
export async function getOwnInventory(player: string | null): Promise<OwnInventoryResult> {
  try {
    const { data, error } = await createSupabaseServerClient().rpc('get_my_inventory_v1',
      { p_contract_version: 1, p_game_account_id: player })
    return ownInventoryResult(data, error)
  } catch {
    return { status: 'read_error' }
  }
}

/**
 * Mein Inventar for the player the page should show. A remembered player that
 * is no longer an own one is dropped; a player named in the address is not
 * replaced by another one.
 */
export async function getShownInventory(wanted: { id: string | null; remembered: boolean }): Promise<OwnInventoryResult> {
  const result = await getOwnInventory(wanted.id)
  return wanted.remembered && wanted.id !== null && result.status === 'player_not_allowed' ? getOwnInventory(null) : result
}

/** Shared lots of the active crew. The database leaves private lots out before anything is added up. */
export async function getCrewInventory(): Promise<CrewInventoryResult> {
  try {
    const { data, error } = await createSupabaseServerClient().rpc('get_crew_inventory_v1', { p_contract_version: 1 })
    return crewInventoryResult(data, error)
  } catch {
    return { status: 'read_error' }
  }
}
