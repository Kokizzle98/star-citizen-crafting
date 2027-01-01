import { accountMark } from '../help/tour-logic'

// Finds from the game that the server has booked by itself. Owning a blueprint
// is no news: only an entry the automatic takeover has written counts, and
// only for a day. What the person has dealt with is kept in this browser.

export type Find = {
  /** One booking. The same blueprint booked again later is another one. */
  key: string
  guid: string
  name: string
  /** The active catalog has a recipe for it. */
  recipe: boolean
}

export type Booking = { blueprintId: string; guid: string; player: string; at: number }

export const NEWS_MS = 24 * 60 * 60 * 1000
const KEPT = 100

type Json = Record<string, unknown>
type StorageLike = Pick<Storage, 'getItem' | 'setItem'>
const object = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Automatic bookings of one player from get_blueprint_state_v1, newest first. Compared with the clock of the server only. */
export function newBookings(answer: unknown, player: string): Booking[] {
  if (!object(answer) || answer.contract_version !== 1 || !Array.isArray(answer.entries)) return []
  const now = Date.parse(String(answer.server_time))
  return answer.entries.flatMap((entry): Booking[] => {
    if (!object(entry) || entry.game_account_id !== player || entry.state !== 'OWNED' || entry.recording_provenance !== 'WATCHER' ||
      typeof entry.blueprint_id !== 'string' || typeof entry.source_guid !== 'string') return []
    const at = Date.parse(String(entry.state_changed_at))
    return at <= now && now - at < NEWS_MS ? [{ blueprintId: entry.blueprint_id, guid: entry.source_guid, player, at }] : []
  }).sort((a, b) => b.at - a.at)
}

const storageKey = (userId: string, player: string) => `vector.finds.v1.${accountMark(userId)}.${player}`

export function settledFinds(userId: string, player: string, storage: StorageLike | null): string[] {
  try {
    const kept: unknown = JSON.parse(storage?.getItem(storageKey(userId, player)) ?? '[]')
    return Array.isArray(kept) ? kept.filter((key): key is string => typeof key === 'string') : []
  } catch { return [] }
}

export function settleFinds(userId: string, player: string, keys: readonly string[], storage: StorageLike | null) {
  const all = [...new Set([...keys, ...settledFinds(userId, player, storage)])].slice(0, KEPT)
  try { storage?.setItem(storageKey(userId, player), JSON.stringify(all)) } catch { /* blocked: hidden until the page is loaded again */ }
}
