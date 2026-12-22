import 'server-only'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { MaterialUnits } from './material-search'

export type { MaterialUnits } from './material-search'

/**
 * Materials of the active LIVE catalog and their kind of unit, from the same
 * database function the write path is checked with. Without a clear answer
 * nothing is available; there is no other source and no PTU instead.
 */
export async function getLiveMaterialUnits(): Promise<{ units: MaterialUnits; available: boolean }> {
  try {
    const { data, error } = await createSupabaseServerClient().rpc('get_inventory_materials_v1', { p_contract_version: 1 })
    if (error) throw new Error(error.message)
    const units: unknown = data?.units
    if (data?.channel !== 'LIVE' || typeof data.dataset !== 'string' ||
        typeof units !== 'object' || units === null || Array.isArray(units) || Object.keys(units).length === 0 ||
        !Object.values(units).every(unit => unit === 'count' || unit === 'volume')) {
      throw new Error('Invalid LIVE material metadata')
    }
    return { units: units as MaterialUnits, available: true }
  } catch (error) {
    console.error('LIVE material metadata unavailable', error)
    return { units: {}, available: false }
  }
}
