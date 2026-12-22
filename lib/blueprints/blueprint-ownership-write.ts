import 'server-only'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { uuid7 } from '@/lib/uuid7'
import {
  canonicalizeBlueprintId,
  ownershipWriteErrorCode,
  type BlueprintOwnershipIntent,
  type BlueprintOwnershipWriteResult,
} from './blueprint-catalog-result'

// Write boundary for manual changes. The only write path is the RPC
// set_blueprint_state_v1(); it acts for auth.uid(), checks that the player is
// an own active one and always records the change as manual. No user id is ever
// accepted from the client and no database error detail leaves this boundary.

export async function setBlueprintOwnership(
  rawBlueprintId: string,
  intent: BlueprintOwnershipIntent,
  target: string,
  revision: number,
): Promise<BlueprintOwnershipWriteResult> {
  const blueprintId = canonicalizeBlueprintId(rawBlueprintId)
  if (!blueprintId) return { ok: false, code: 'BLUEPRINT_ID_INVALID' }

  try {
    const supabase = createSupabaseServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return { ok: false, code: 'AUTH_REQUIRED' }

    const { data, error } = await supabase.rpc('set_blueprint_state_v1', {
      p_contract_version: 1,
      p_operation_id: uuid7(),
      p_expected_revision: revision,
      p_target_game_account_id: target,
      p_blueprint_id: blueprintId,
      p_state: intent === 'UNMARK' ? 'REMOVED_BY_USER' : 'OWNED',
      p_readd: intent === 'READD',
    })
    if (error) return { ok: false, code: ownershipWriteErrorCode(error) }
    const result = data?.results?.[0]
    if (result?.reason === 'UNKNOWN_BLUEPRINT') return { ok: false, code: 'BLUEPRINT_NOT_FOUND' }
    if (result?.reason === 'READD_CONFIRMATION_REQUIRED') return { ok: false, code: 'STATE_CHANGED' }
    if (!Number.isSafeInteger(data?.new_revision) || !['ACCEPTED', 'NO_CHANGE'].includes(result?.result)) {
      return { ok: false, code: 'OWNERSHIP_UPDATE_FAILED' }
    }

    return {
      ok: true,
      code: intent === 'UNMARK' ? 'OWNERSHIP_UNMARKED' : 'OWNERSHIP_MARKED',
      blueprintId,
      revision: data.new_revision,
      confirmedAt: Date.now(),
    }
  } catch {
    return { ok: false, code: 'OWNERSHIP_UPDATE_FAILED' }
  }
}
