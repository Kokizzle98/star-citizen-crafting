import 'server-only'

import type { InventoryErrorCode } from '@/lib/inventory/inventory-error-messages'
import { prepareInventoryLotFields } from '@/lib/inventory/inventory-lot-validation'
import type { InventoryInputUnit, MaterialKind } from '@/lib/inventory/inventory-quantity'
import { changeInventory, type InventoryFailure } from '@/lib/inventory/inventory-rpc'
import { getLiveMaterialUnits } from '@/lib/inventory/material-units'
import { createSupabaseServerClient } from '@/lib/supabase/server'

export type AddInventoryLotInput = {
  operation: string
  /** Own player the lot is entered for. Never replaced by another one. */
  player: string
  material: string
  rawAmount: string
  inputUnit: InventoryInputUnit
  quality: string
  locationId: string
  isPrivate: boolean
  /** Store a lot of its own although equal lots exist. */
  separate: boolean
}

export type AddInventoryLotResult =
  | { ok: true; code: 'LOT_CREATED' | 'LOT_MERGED' }
  | InventoryFailure

type LotFields = Pick<AddInventoryLotInput, 'material' | 'rawAmount' | 'inputUnit' | 'quality' | 'locationId'>

type PrepareInventoryLotResult =
  | {
      ok: true
      value: {
        material: string
        amount: string
        amountMicroScu: string
        inputUnit: InventoryInputUnit
        quality: number
        locationId: string
      }
    }
  | { ok: false; code: InventoryErrorCode }

export function prepareInventoryLot(input: LotFields, materialKind: MaterialKind): PrepareInventoryLotResult {
  const material = input.material.trim()
  if (!material) return { ok: false, code: 'MATERIAL_REQUIRED' }
  const fields = prepareInventoryLotFields(input, materialKind)
  return fields.ok ? { ok: true, value: { material, ...fields.value } } : fields
}

/** Without a chosen location the lot goes to `Unbekannt`, never to a guessed place. */
async function fallbackLocation(): Promise<string | null> {
  const { data, error } = await createSupabaseServerClient()
    .from('inventory_locations')
    .select('id')
    .eq('normalized_name', 'unbekannt')
    .eq('is_system', true)
    .eq('is_archived', false)
    .maybeSingle()
  if (!error && typeof data?.id === 'string' && data.id.trim()) return data.id
  console.error('Inventory fallback location could not be resolved', error)
  return null
}

// Identity, player, location, visibility and joining are decided by the
// database function, which also checks material and unit against the LIVE catalog.
// The check here uses the same source and only answers earlier.
export async function addInventoryLot(input: AddInventoryLotInput): Promise<AddInventoryLotResult> {
  if (!input.player) return { ok: false, code: 'PLAYER_CONTEXT_REQUIRED' }
  const material = input.material.trim()
  if (!material) return { ok: false, code: 'MATERIAL_REQUIRED' }

  const metadata = await getLiveMaterialUnits()
  if (!metadata.available) return { ok: false, code: 'MATERIAL_UNIT_UNKNOWN' }
  if (!Object.hasOwn(metadata.units, material)) return { ok: false, code: 'MATERIAL_UNKNOWN' }
  const kind = metadata.units[material]

  const locationId = input.locationId.trim() || await fallbackLocation()
  if (!locationId) return { ok: false, code: 'LOCATION_INVALID' }
  const prepared = prepareInventoryLot({ ...input, locationId }, kind)
  if (!prepared.ok) return prepared

  const change = await changeInventory('add_inventory_lot_v1', input.operation, {
    p_game_account_id: input.player,
    p_material: prepared.value.material,
    p_amount_micro_scu: prepared.value.amountMicroScu,
    p_input_unit: prepared.value.inputUnit,
    p_quality: prepared.value.quality,
    p_location_id: prepared.value.locationId,
    p_private: input.isPrivate,
    p_separate: input.separate,
  }, 'INSERT_FAILED', 'INSERT_NOT_ALLOWED')
  if (!change.ok) return change
  return { ok: true, code: change.result === 'MERGED' ? 'LOT_MERGED' : 'LOT_CREATED' }
}
