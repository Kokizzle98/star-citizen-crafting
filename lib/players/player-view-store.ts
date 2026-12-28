// What the header currently shows, for the page below it. Memory of this tab
// only; no React and no I/O.

export type PlayerViewState = {
  /** null until the header has read the choice of this tab. */
  userId: string | null
  view: string | null
  /** Ids of the own active players the header knows. */
  players: readonly string[]
  /** Another player is being loaded: what is on screen belongs to the previous one. */
  switching: boolean
}

const INITIAL: PlayerViewState = { userId: null, view: null, players: [], switching: false }
let state = INITIAL
const listeners = new Set<() => void>()
const pages = new Set<object>()
const kept = new Map<string, unknown>()

/** `path`: open this page instead of the current one. */
type ChoosePlayer = (playerId: string, path?: string) => void
type ChooseCrew = (groupId: string) => void
let choosePlayer: ChoosePlayer | null = null
let chooseCrew: ChooseCrew | null = null

/**
 * The header owns both choices. Buttons on a page hand the click over instead
 * of changing anything themselves. false: the header is not ready.
 */
export const headerChoice = {
  registerPlayer(choose: ChoosePlayer) {
    choosePlayer = choose
    return () => { if (choosePlayer === choose) choosePlayer = null }
  },
  registerCrew(choose: ChooseCrew) {
    chooseCrew = choose
    return () => { if (chooseCrew === choose) chooseCrew = null }
  },
  player(playerId: string, path?: string): boolean {
    choosePlayer?.(playerId, path)
    return choosePlayer !== null
  },
  crew(groupId: string): boolean {
    chooseCrew?.(groupId)
    return chooseCrew !== null
  },
}

export const playerView = {
  get: () => state,
  initial: () => INITIAL,
  set(next: PlayerViewState) {
    if (next.userId === state.userId && next.view === state.view && next.switching === state.switching &&
      next.players.join() === state.players.join()) return
    // Nothing of one account may reach the next one.
    if (next.userId !== state.userId) kept.clear()
    state = next
    for (const listener of [...listeners]) listener()
  },
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
  /** Pages that show data of the chosen player register, so a choice loads them again. */
  mountPage() {
    const page = {}
    pages.add(page)
    return () => { pages.delete(page) }
  },
  onPlayerPage: () => pages.size > 0,
}

/**
 * Filters outlive a change of the player, and only that: opening the page anew
 * starts without them, as before.
 */
export const keptFilters = {
  save(key: string, value: unknown) { kept.set(key, value) },
  take<T>(key: string, fallback: T): T {
    return state.switching && kept.has(key) ? kept.get(key) as T : fallback
  },
}
