import type { Step } from './next-step'

// What the parts of the overview tell each other, so nobody is asked for the
// same thing twice. Memory of this tab only; no React and no I/O.

export type OverviewState = {
  /** The recommendation on screen; null when the overview is not open. */
  step: Pick<Step, 'kind' | 'key' | 'draftOf'> | null
  /** The help, the tour or the offer of the tour is open. */
  tour: boolean
  /** Player in the game by a valid signal of the optional extension. */
  game: string | null
}

const INITIAL: OverviewState = { step: null, tour: false, game: null }
let state = INITIAL
const listeners = new Set<() => void>()

export const overview = {
  get: () => state,
  initial: () => INITIAL,
  set(change: Partial<OverviewState>) {
    const next = { ...state, ...change }
    if (next.step?.key === state.step?.key && next.tour === state.tour && next.game === state.game) return
    state = next
    for (const listener of [...listeners]) listener()
  },
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
}
