import 'server-only'
import { cache } from 'react'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import {
  CREW_CLOSED, parseArchivedCrews, parseCrew, parseMyCrews, type ArchivedCrew, type Crew, type MyCrews,
} from './crew-state'

// Read boundary of /vector/crews. Only the signed-in user's session; the
// database functions decide what is visible.

/** Once per request: the topbar and the page need the same answer. null = could not be read. */
export const getMyCrews = cache(async (): Promise<MyCrews | null> => {
  try {
    const { data, error } = await createSupabaseServerClient().rpc('get_my_crews_v1', { p_contract_version: 1 })
    return error ? null : parseMyCrews(data)
  } catch {
    return null
  }
})

/** null = could not be read. */
export async function getArchivedCrews(): Promise<ArchivedCrew[] | null> {
  try {
    const { data, error } = await createSupabaseServerClient().rpc('get_my_archived_crews_v1', { p_contract_version: 1 })
    return error ? null : parseArchivedCrews(data)
  } catch {
    return null
  }
}

export async function getCrew(groupId: string): Promise<{ status: 'success'; crew: Crew } | { status: 'closed' | 'read_error' }> {
  try {
    const { data, error } = await createSupabaseServerClient().rpc('get_crew_v1', { p_contract_version: 1, p_group_id: groupId })
    if (error) return { status: CREW_CLOSED.includes(error.message) ? 'closed' : 'read_error' }
    const crew = parseCrew(data)
    return crew ? { status: 'success', crew } : { status: 'read_error' }
  } catch {
    return { status: 'read_error' }
  }
}
