'use client'

import { useLayoutEffect } from 'react'

/** Runs before the browser paints; does nothing on the server. */
export const useBeforePaint = typeof window === 'undefined' ? () => {} : useLayoutEffect

// Player, crew and account can change at the same time; the first one to
// finish must not show what still belongs to another.
const running = new Map<string, number>()

/**
 * While another player or crew is being loaded, everything marked with
 * `data-crew-data` belongs to the previous one and is hidden (globals.css), so
 * old holders or numbers are never read as those of the new selection.
 * `account` hides the whole page: it belongs to somebody else.
 */
export function useScopeChange(busy: boolean, scope: 'data' | 'account' = 'data') {
  useBeforePaint(() => {
    if (!busy) return
    const name = scope === 'data' ? 'scopeChange' : 'accountChange'
    running.set(name, (running.get(name) ?? 0) + 1)
    document.documentElement.dataset[name] = 'true'
    return () => {
      const left = (running.get(name) ?? 1) - 1
      running.set(name, left)
      if (left === 0) delete document.documentElement.dataset[name]
    }
  }, [busy, scope])
}
