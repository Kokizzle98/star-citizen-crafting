import 'server-only'

import { changeInventory, type InventoryFailure } from '@/lib/inventory/inventory-rpc'
import { canonicalizeInventoryId, prepareInventoryLotUpdate, type UpdateInventoryLotInput } from '@/lib/inventory/inventory-update'

/** The operation, and the revision of the lot the person saw. */
export type LotChange = { operation: string; revision: string }

export type UpdateInventoryLotResult = { ok: true; code: 'LOT_UPDATED' | 'LOT_MERGED' } | InventoryFailure
export type SetLotPrivateResult = { ok: true; code: 'LOT_PRIVATE' | 'LOT_SHARED' } | InventoryFailure
export type AssignLotsResult = { ok: true; code: 'LOTS_ASSIGNED' } | InventoryFailure

export async function updateInventoryLot(
  input: UpdateInventoryLotInput & LotChange & { separate: boolean },
): Promise<UpdateInventoryLotResult> {
  // The unit tells pieces from volume; the database checks it against the LIVE catalog and the stored lot.
  const prepared = prepareInventoryLotUpdate(input, input.inputUnit === 'COUNT' ? 'count' : 'volume')
  if (!prepared.ok) return prepared
  const change = await changeInventory('update_inventory_lot_v1', input.operation, {
    p_lot_id: prepared.value.inventoryId,
    p_expected_revision: input.revision,
    p_amount_micro_scu: prepared.value.amountMicroScu,
    p_input_unit: prepared.value.inputUnit,
    p_quality: prepared.value.quality,
    p_location_id: prepared.value.locationId,
    p_separate: input.separate,
  }, 'UPDATE_FAILED', 'UPDATE_NOT_ALLOWED')
  // The material of a lot cannot be edited, so "choose another name" would not help.
  if (!change.ok) return change.code === 'MATERIAL_UNKNOWN' ? { ok: false, code: 'LOT_MATERIAL_UNKNOWN' } : change
  return { ok: true, code: change.result === 'MERGED' ? 'LOT_MERGED' : 'LOT_UPDATED' }
}

export async function setInventoryLotPrivate(
  input: LotChange & { inventoryId: string; isPrivate: boolean },
): Promise<SetLotPrivateResult> {
  const lot = canonicalizeInventoryId(input.inventoryId)
  if (!lot) return { ok: false, code: 'LOT_ID_INVALID' }
  const change = await changeInventory('set_inventory_lot_private_v1', input.operation,
    { p_lot_id: lot, p_expected_revision: input.revision, p_private: input.isPrivate }, 'UPDATE_FAILED', 'UPDATE_NOT_ALLOWED')
  return change.ok ? { ok: true, code: input.isPrivate ? 'LOT_PRIVATE' : 'LOT_SHARED' } : change
}

export async function assignInventoryLots(
  input: { operation: string; player: string; lots: string[] },
): Promise<AssignLotsResult> {
  const lots = input.lots.map(canonicalizeInventoryId)
  if (lots.length === 0) return { ok: false, code: 'LOTS_REQUIRED' }
  if (lots.includes(null)) return { ok: false, code: 'LOT_ID_INVALID' }
  const change = await changeInventory('assign_inventory_lots_v1', input.operation,
    { p_game_account_id: input.player, p_lot_ids: lots }, 'UPDATE_FAILED', 'UPDATE_NOT_ALLOWED')
  return change.ok ? { ok: true, code: 'LOTS_ASSIGNED' } : change
}
