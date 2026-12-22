'use client'

import { useEffect } from 'react'

/**
 * While another player or crew is being loaded, everything marked with
 * `data-crew-data` belongs to the previous one and is hidden (globals.css), so
 * old holders or numbers are never read as those of the new selection.
 */
export function useScopeChange(busy: boolean) {
  useEffect(() => {
    if (!busy) return
    document.documentElement.dataset.scopeChange = 'true'
    return () => { delete document.documentElement.dataset.scopeChange }
  }, [busy])
}
