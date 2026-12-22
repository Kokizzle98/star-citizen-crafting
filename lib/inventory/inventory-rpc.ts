import 'server-only'

import type { InventoryErrorCode } from '@/lib/inventory/inventory-error-messages'
import { createSupabaseServerClient } from '@/lib/supabase/server'

export type InventoryFailure = { ok: false; code: InventoryErrorCode }

// Reasons of the database functions. Anything else, also a missing answer, is
// the `failed` code of the caller: then nobody knows whether it was saved.
const REASONS: Record<string, InventoryErrorCode> = {
  AUTH_REQUIRED: 'AUTH_REQUIRED',
  LINK_NOT_ALLOWED: 'PLAYER_NOT_ALLOWED',
  LINK_REVOKED: 'PLAYER_NOT_ALLOWED',
  MATERIAL_REQUIRED: 'MATERIAL_REQUIRED',
  MATERIAL_UNKNOWN: 'MATERIAL_UNKNOWN',
  MATERIAL_UNIT_UNKNOWN: 'MATERIAL_UNIT_UNKNOWN',
  MATERIAL_CATALOG_UNAVAILABLE: 'MATERIAL_UNIT_UNKNOWN',
  AMOUNT_OUT_OF_RANGE: 'AMOUNT_OUT_OF_RANGE',
  UNIT_NOT_ALLOWED_FOR_MATERIAL_KIND: 'UNIT_NOT_ALLOWED_FOR_MATERIAL_KIND',
  QUALITY_OUT_OF_RANGE: 'QUALITY_OUT_OF_RANGE',
  LOCATION_INVALID: 'LOCATION_INVALID',
  LOT_ID_INVALID: 'LOT_ID_INVALID',
  LOT_NOT_FOUND: 'LOT_NOT_FOUND',
  LOT_NOT_ASSIGNED: 'LOT_NOT_ASSIGNED',
  LOT_CHANGED: 'LOT_CHANGED',
  LOT_TARGET_AMBIGUOUS: 'LOT_TARGET_AMBIGUOUS',
  LOTS_REQUIRED: 'LOTS_REQUIRED',
  OPERATION_ID_STALE: 'OPERATION_EXPIRED',
  IDEMPOTENCY_CONFLICT: 'OPERATION_EXPIRED',
}

/** Calls one change of the inventory and returns its result word, e.g. CREATED. */
export async function changeInventory(
  name: string, operation: string, params: Record<string, unknown>, failed: InventoryErrorCode, notAllowed: InventoryErrorCode,
): Promise<{ ok: true; result: string } | InventoryFailure> {
  try {
    const { data, error } = await createSupabaseServerClient()
      .rpc(name, { p_contract_version: 1, p_operation_id: operation, ...params })
    if (error) {
      if (Object.hasOwn(REASONS, error.message)) return { ok: false, code: REASONS[error.message] }
      console.error('Inventory change failed', { name, code: error.code })
      return { ok: false, code: error.code === '42501' ? notAllowed : failed }
    }
    if (data?.status === 'COMMITTED' && typeof data.result === 'string') return { ok: true, result: data.result }
    console.error('Inventory change returned an invalid result', { name })
  } catch {
    console.error('Inventory change got no answer', { name })
  }
  return { ok: false, code: failed }
}
