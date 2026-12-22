'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { requireUser } from '@/lib/auth/authorization'
import { playerErrorCode } from '@/lib/players/player-state'

// The database decides about ownership, limits and revision. The operation id
// was created with the page, so sending a form twice has one effect.

const text = (data: FormData, key: string) => {
  const value = data.get(key)
  return typeof value === 'string' ? value : ''
}

function done(error: { message: string } | null, success: string): never {
  revalidatePath('/account/security')
  redirect(`/account/security?${error ? `fehler=${playerErrorCode(error)}` : `ok=${success}`}`)
}

export async function addPlayer(data: FormData) {
  const { supabase } = await requireUser()
  const { error } = await supabase.rpc('create_player_v1', {
    p_contract_version: 1, p_operation_id: text(data, 'operation'), p_handle: text(data, 'handle'),
  })
  done(error, 'angelegt')
}

export async function revokePlayer(data: FormData) {
  const { supabase } = await requireUser()
  const { error } = await supabase.rpc('revoke_player_v1', {
    p_contract_version: 1, p_operation_id: text(data, 'operation'),
    p_game_account_id: text(data, 'player'), p_expected_revision: Number(text(data, 'revision')),
  })
  done(error, 'entfernt')
}

export async function setBlueprintSync(data: FormData) {
  const { supabase } = await requireUser()
  const enabled = text(data, 'enabled') === 'true'
  const { error } = await supabase.rpc('set_blueprint_sync_v1', {
    p_contract_version: 1, p_operation_id: text(data, 'operation'), p_enabled: enabled,
  })
  done(error, enabled ? 'sync-an' : 'sync-aus')
}

export async function disconnectDesktop(data: FormData) {
  const { supabase } = await requireUser()
  const { error } = await supabase.auth.oauth.revokeGrant({ clientId: text(data, 'client') })
  done(error, 'getrennt')
}
