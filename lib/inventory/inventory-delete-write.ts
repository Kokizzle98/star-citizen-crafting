import 'server-only'

import { changeInventory, type InventoryFailure } from '@/lib/inventory/inventory-rpc'
import { canonicalizeInventoryId } from '@/lib/inventory/inventory-update'
import type { LotChange } from '@/lib/inventory/inventory-update-write'

export type DeleteInventoryLotResult = { ok: true; code: 'LOT_DELETED' } | InventoryFailure

export async function deleteInventoryLot(input: LotChange & { inventoryId: string }): Promise<DeleteInventoryLotResult> {
  const lot = canonicalizeInventoryId(input.inventoryId)
  if (!lot) return { ok: false, code: 'LOT_ID_INVALID' }
  const change = await changeInventory('delete_inventory_lot_v1', input.operation,
    { p_lot_id: lot, p_expected_revision: input.revision }, 'DELETE_FAILED', 'DELETE_NOT_ALLOWED')
  return change.ok ? { ok: true, code: 'LOT_DELETED' } : change
}
