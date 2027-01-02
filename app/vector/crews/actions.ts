'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { requireUser } from '@/lib/auth/authorization'
import { CREW_CLOSED, crewErrorCode, isUuid } from '@/lib/crews/crew-state'

// The database decides about identity, role, target and state. The operation
// id was created with the page, so sending a form twice has one effect.

const text = (data: FormData, key: string) => {
  const value = data.get(key)
  return typeof value === 'string' ? value : ''
}

const LIST = '/vector/crews'

async function change(data: FormData, rpc: string, params: Record<string, unknown>) {
  const { supabase } = await requireUser()
  const answer = await supabase.rpc(rpc, { p_contract_version: 1, p_operation_id: text(data, 'operation'), ...params })
  // The topbar shows crews and invitations too, so everything is read again.
  revalidatePath('/', 'layout')
  return answer
}

/** Back to the list, or to the page of the crew while it can be opened. */
function done(error: { message: string } | null, success: string, group = '', onSuccess?: string): never {
  const code = error && crewErrorCode(error)
  const query = code ? `fehler=${code}` : `ok=${success}`
  if (!code && onSuccess) redirect(onSuccess)
  redirect(isUuid(group) && !(code && CREW_CLOSED.includes(code)) ? `${LIST}/${group}?${query}` : `${LIST}?${query}`)
}

export async function setNickname(data: FormData) {
  const { error } = await change(data, 'set_my_nickname_v1', { p_nickname: text(data, 'nickname') })
  done(error, 'spitzname')
}

export async function addCrewPlayer(data: FormData) {
  const { error } = await change(data, 'create_player_v1', { p_handle: text(data, 'handle') })
  done(error, 'player', text(data, 'group'))
}

export async function createCrew(data: FormData) {
  const answer = await change(data, 'create_crew_v1', { p_name: text(data, 'name'), p_description: text(data, 'description') })
  done(answer.error, 'erstellt', answer.data?.group_id)
}

export async function updateCrew(data: FormData) {
  const group = text(data, 'group')
  const { error } = await change(data, 'update_crew_v1',
    { p_group_id: group, p_name: text(data, 'name'), p_description: text(data, 'description') })
  done(error, 'geaendert', group)
}

export async function inviteMember(data: FormData) {
  const group = text(data, 'group')
  const { error } = await change(data, 'invite_crew_member_v1', { p_group_id: group, p_nickname: text(data, 'nickname') })
  done(error, 'eingeladen', group)
}

export async function revokeInvite(data: FormData) {
  const { error } = await change(data, 'revoke_crew_invite_v1', { p_invite_id: text(data, 'invite') })
  done(error, 'zurueckgezogen', text(data, 'group'))
}

export async function acceptInvite(data: FormData) {
  const { data: answer, error } = await change(data, 'respond_crew_invite_v1', {
    p_invite_id: text(data, 'invite'), p_accept: true, p_game_account_ids: data.getAll('player'),
  })
  done(error, 'angenommen', '', `${LIST}?ok=angenommen&crew=${answer?.group_id}`)
}

export async function declineInvite(data: FormData) {
  const { error } = await change(data, 'respond_crew_invite_v1', { p_invite_id: text(data, 'invite'), p_accept: false })
  done(error, 'abgelehnt')
}

export async function changeRole(data: FormData) {
  const group = text(data, 'group')
  const { error } = await change(data, 'change_crew_role_v1',
    { p_group_id: group, p_nickname: text(data, 'nickname'), p_role: text(data, 'role') })
  done(error, 'rolle', group)
}

export async function transferOwnership(data: FormData) {
  const group = text(data, 'group')
  const { error } = await change(data, 'transfer_crew_ownership_v1', { p_group_id: group, p_nickname: text(data, 'nickname') })
  done(error, 'uebergeben', group)
}

export async function removeMember(data: FormData) {
  const group = text(data, 'group')
  const { error } = await change(data, 'remove_crew_member_v1', { p_group_id: group, p_nickname: text(data, 'nickname') })
  done(error, 'entfernt', group)
}

export async function leaveCrew(data: FormData) {
  const group = text(data, 'group')
  const { error } = await change(data, 'leave_crew_v1', { p_group_id: group })
  // An archived crew has no page to go back to.
  done(error, 'verlassen', data.has('archived') ? '' : group, `${LIST}?ok=verlassen`)
}

/** Makes the crew the active one and opens its page or its blueprints. */
export async function openCrew(data: FormData) {
  const { supabase } = await requireUser()
  const group = text(data, 'group')
  const { error } = await supabase.rpc('set_active_group', { p_group_id: group })
  revalidatePath('/', 'layout')
  if (error) redirect(`${LIST}?fehler=NOT_A_CREW_MEMBER`)
  const player = text(data, 'player')
  redirect(text(data, 'view') === 'blueprints'
    ? `/vector/blueprints${isUuid(player) ? `?player=${player}` : ''}` : `${LIST}/${group}`)
}
