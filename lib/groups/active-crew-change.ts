import { tourStorageKey } from '../help/tour-logic'

const KEY = 'vector.active-crew.v1'

/** Remembers the active crew of this tab. True when it differs from the one before, for the same account. */
export function rememberActiveCrew(userId: string, groupId: string | null, storage = browserSession()): boolean {
  const account = `${tourStorageKey(userId)}|`
  const now = account + (groupId ?? '')
  try {
    const before = storage?.getItem(KEY) ?? null
    storage?.setItem(KEY, now)
    return before !== null && before.startsWith(account) && before !== now
  } catch {
    return false
  }
}

export const crewChangeText = (name: string | undefined) =>
  name ? `Aktive Crew ist jetzt „${name}“.` : 'Du hast keine aktive Crew mehr.'

// Even reading the property throws when the browser blocks storage.
function browserSession(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try { return window.sessionStorage } catch { return null }
}
