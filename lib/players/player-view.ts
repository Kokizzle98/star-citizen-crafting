import { accountMark } from '../help/tour-logic'

// Whose data the pages show: one choice for all areas, made in the header.
// Pure rules only. A choice never grants a right: every id is checked against
// the own active players here and again by the database functions.
//
// - address: `?player=` of a link. It counts for this tab, never as preference.
// - tab: what this tab showed last (sessionStorage), so a second tab cannot
//   change the player behind an open page.
// - remembered: last regular choice of the account in this browser (cookie, so
//   the server can already render it). Only a deliberate choice writes it.

export type OwnPlayer = { id: string; handle: string; verified: boolean }

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>

const YEAR_S = 365 * 24 * 60 * 60
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const playerCookieName = (userId: string) => `vector_player_${accountMark(userId)}`
const tabKey = (userId: string) => `vector.player.v1.${accountMark(userId)}`

/** The first valid own player wins. Several players without a valid choice give null; none is ever guessed. */
export function resolvePlayer(players: readonly Pick<OwnPlayer, 'id'>[], ...wanted: (string | null | undefined)[]): string | null {
  if (players.length === 1) return players[0].id
  return wanted.find((id) => typeof id === 'string' && players.some((player) => player.id === id)) ?? null
}

export function playerCookie(userId: string, playerId: string, secure: boolean): string | null {
  if (!ID.test(playerId)) return null
  return `${playerCookieName(userId)}=${playerId}; Path=/; Max-Age=${YEAR_S}; SameSite=Lax${secure ? '; Secure' : ''}`
}

export function readTabPlayer(userId: string, storage: StorageLike | null): string | null {
  try { return storage?.getItem(tabKey(userId)) ?? null } catch { return null }
}

export function writeTabPlayer(userId: string, playerId: string, storage: StorageLike | null) {
  try { storage?.setItem(tabKey(userId), playerId) } catch { /* blocked: the address and the cookie still work */ }
}

// Marks of one visit that say nothing about the new player.
const ONE_TIME = ['fehler', 'zugeordnet', 'offen', 'from', 'return', 'ok']

/** The same page for another player; everything else in the address stays. */
export function playerHref(path: string, search: string, playerId: string): string {
  const query = new URLSearchParams(search)
  for (const name of ONE_TIME) query.delete(name)
  query.set('player', playerId)
  return `${path}?${query}`
}

/**
 * The edit symbol on Crew-Inventar opens the player the lot belongs to for one
 * round trip. That is no choice of the person and must not outlive the trip.
 */
export const isRoundTrip = (search: string) => new URLSearchParams(search).get('from') === 'crew'

/** Only the answer to the newest question counts, also after A, B and A again. */
export function createLatest() {
  let newest = 0
  return {
    start(): () => boolean {
      const mine = ++newest
      return () => mine === newest
    },
    cancel() { newest += 1 },
  }
}

export type CrewAccess = { id: string; name: string; players: string[] }

/** Own players taking part in the crew. Handles are unique among the active players of an account. */
export const playersInCrew = <T extends Pick<OwnPlayer, 'handle'>>(players: readonly T[], crew: CrewAccess | null): T[] =>
  crew ? players.filter((player) => crew.players.includes(player.handle)) : []

/** Why the crew stock is visible although another player is shown. null: nothing to explain. */
export function crewAccessText(joined: readonly OwnPlayer[], view: string | null): string | null {
  if (joined.length === 0 || (joined.length === 1 && joined[0].id === view)) return null
  if (joined.length === 1) return `Zugriff über ${joined[0].handle}`
  return joined.some((player) => player.id === view) ? null : 'Zugriff über eigene Crew-Mitgliedschaft'
}
