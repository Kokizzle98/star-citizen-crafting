import 'server-only'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { newBookings, type Find } from './finds'

const MOST = 20

/**
 * New automatic finds of one own player, with the names of the active LIVE
 * catalog. Nothing readable, or not in the catalog: no news. Uses only the
 * session of the person; the database decides what is visible.
 */
export async function getNewFinds(player: string): Promise<Find[]> {
  try {
    const supabase = createSupabaseServerClient()
    const { data, error } = await supabase.rpc('get_blueprint_state_v1', { p_contract_version: 1 })
    const bookings = error ? [] : newBookings(data, player).slice(0, MOST)
    if (bookings.length === 0) return []
    const { data: dataset } = await supabase.from('scmdb_blueprint_datasets').select('id')
      .eq('source', 'SCMDB').eq('channel', 'LIVE').eq('status', 'ACTIVE').maybeSingle()
    if (!dataset) return []
    const { data: rows } = await supabase.from('scmdb_blueprint_catalog').select('blueprint_id,source_tag,product_name,issues')
      .eq('dataset_id', dataset.id).in('blueprint_id', bookings.map((booking) => booking.blueprintId))
    return bookings.flatMap(({ blueprintId, guid, at }) => {
      const row = rows?.find((candidate) => candidate.blueprint_id === blueprintId)
      return row ? [{
        key: `${blueprintId}:${at}`, guid, name: String(row.product_name ?? row.source_tag),
        recipe: Array.isArray(row.issues) && !row.issues.includes('RECIPE_MISSING'),
      }] : []
    })
  } catch {
    return []
  }
}
