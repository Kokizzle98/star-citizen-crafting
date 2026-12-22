'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { requireUser } from '@/lib/auth/authorization'
import { crewErrorCode, isUuid } from '@/lib/crews/crew-state'
import { UNASSIGNED, playerErrorCode } from '@/lib/players/player-state'
import { setBlueprintOwnership } from '@/lib/blueprints/blueprint-ownership-write'
import type { BlueprintOwnershipWriteResult } from '@/lib/blueprints/blueprint-catalog-result'

function text(formData: FormData, key: string): string {
  const value = formData.get(key)
  return typeof value === 'string' ? value : ''
}

// Owner decision PR4-OD-01 = B: the client updates its ownership state only
// after this confirmed result. No revalidatePath here, so a toggle does not
// re-render and resend the whole catalog. The page itself is dynamic (it reads
// the session cookies), so every new request renders fresh server data.
export async function submitBlueprintOwnership(formData: FormData): Promise<BlueprintOwnershipWriteResult> {
  const intent = text(formData, 'intent')
  if (intent !== 'MARK' && intent !== 'UNMARK' && intent !== 'READD') return { ok: false, code: 'OWNERSHIP_ACTION_INVALID' }
  return setBlueprintOwnership(
    text(formData, 'blueprintId'), intent, text(formData, 'target'), Number(text(formData, 'revision') || NaN))
}

// Gives chosen entries without a player to one own player, after the preview.
export async function assignBlueprints(formData: FormData) {
  const { supabase } = await requireUser()
  const player = text(formData, 'player')
  const { data, error } = await supabase.rpc('move_blueprint_state_v1', {
    p_contract_version: 1,
    p_operation_id: text(formData, 'operation'),
    p_expected_revision: Number(text(formData, 'revision') || NaN),
    p_from_game_account_id: UNASSIGNED,
    p_to_game_account_id: player,
    p_blueprint_ids: formData.getAll('blueprint'),
  })
  const counts = data?.counts
  const confirmed = !error && Number.isSafeInteger(counts?.accepted) && Number.isSafeInteger(counts?.rejected)
  revalidatePath('/vector/blueprints')
  redirect(`/vector/blueprints?${new URLSearchParams(confirmed
    ? { player, zugeordnet: String(counts.accepted), offen: String(counts.rejected) }
    : { player: UNASSIGNED, fehler: playerErrorCode(error) })}`)
}

// Joins or leaves the active crew with one own player. This changes what other
// people see, so it is a separate, explicit form and never part of a toggle.
export async function submitPlayerCrewMembership(formData: FormData) {
  const { supabase } = await requireUser()
  const player = text(formData, 'player')
  const group = text(formData, 'group')
  const action = text(formData, 'action') === 'JOIN' ? 'JOIN' : 'LEAVE'
  const { error } = await supabase.rpc('set_player_crew_membership_v1', {
    p_contract_version: 1,
    p_operation_id: text(formData, 'operation'),
    p_expected_revision: Number(text(formData, 'revision')),
    p_group_id: group,
    p_game_account_id: player,
    p_action: action,
  })
  revalidatePath('/', 'layout')
  if (text(formData, 'back') === 'crew' && isUuid(group)) {
    redirect(`/vector/crews/${group}?${error ? `fehler=${crewErrorCode(error)}` : `ok=${action === 'JOIN' ? 'beigetreten' : 'ausgetragen'}`}`)
  }
  const query = new URLSearchParams({ player })
  if (error) query.set('fehler', playerErrorCode(error))
  redirect(`/vector/blueprints?${query}`)
}
