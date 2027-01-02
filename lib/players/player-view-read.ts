import 'server-only'
import { createHash } from 'node:crypto'
import { cookies } from 'next/headers'
import { cache } from 'react'
import { getMyCrews } from '@/lib/crews/crew-read'
import { getCrewContext } from '@/lib/groups/crew-context'
import { getLayoutUser } from '@/components/layout/layout-user'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { playerCookieName, resolvePlayer, type OwnPlayer } from './player-view'

/**
 * The player a page should show: the address names one, otherwise the last
 * regular choice of this account in this browser. `remembered` tells the two
 * apart: a remembered player may be gone, a named one must not be replaced.
 * Whether it is an own active player is decided by the database.
 */
export async function requestedPlayer(address: string | string[] | undefined): Promise<{ id: string | null; remembered: boolean }> {
  if (typeof address === 'string' && address !== '') return { id: address, remembered: false }
  return { id: await rememberedPlayer(), remembered: true }
}

export async function rememberedPlayer(): Promise<string | null> {
  const user = await getLayoutUser()
  return (user && (await cookies()).get(playerCookieName(user.id))?.value) || null
}

/** Own active players in the order they were created; null = could not be read. */
export const getOwnPlayers = cache(async (userId: string) => {
  const { data, error } = await createSupabaseServerClient()
    .from('game_accounts')
    .select('id, handle, verification_status')
    .eq('user_id', userId)
    .eq('game_code', 'STAR_CITIZEN')
    .is('revoked_at', null)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
  return error || !data ? null : data as { id: string; handle: string; verification_status: string }[]
})

export const toOwnPlayers = (rows: { id: string; handle: string; verification_status: string }[] | null): OwnPlayer[] =>
  (rows ?? []).map(({ id, handle, verification_status }) => ({ id, handle, verified: verification_status === 'VERIFIED' }))

/** Own players and the one shown, for pages that do not read them with their data. null: could not be read. */
export async function getPlayerView(address?: string | string[]): Promise<{ players: OwnPlayer[]; view: OwnPlayer | null } | null> {
  const user = await getLayoutUser()
  const rows = user && await getOwnPlayers(user.id)
  if (!rows) return null
  const players = toOwnPlayers(rows)
  const id = resolvePlayer(players, typeof address === 'string' ? address : null, await rememberedPlayer())
  return { players, view: players.find((player) => player.id === id) ?? null }
}

/**
 * One value for everything the header is based on: account, players, crews and
 * who takes part. A tab compares it when the person returns; it says nothing
 * about the content. null: nobody is signed in.
 */
export async function getContextStamp(): Promise<string | null> {
  const user = await getLayoutUser()
  if (!user) return null
  const [players, crews, myCrews] = await Promise.all([getOwnPlayers(user.id), getCrewContext(user.id), getMyCrews()])
  return createHash('sha256').update(JSON.stringify([
    user.id, players, crews.status, crews.activeGroupId, crews.availableGroups,
    myCrews && [myCrews.crews, myCrews.invitations.map((invitation) => invitation.id)],
  ])).digest('base64url').slice(0, 22)
}
