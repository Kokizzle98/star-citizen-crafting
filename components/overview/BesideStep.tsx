'use client'

import { useSyncExternalStore } from 'react'
import { overview } from '@/lib/overview/overview-store'

/**
 * Hints of the overview that would ask for the same as the recommendation or
 * the offer of the tour stay away for as long as that is on screen.
 */
export function BesideStep({ hint, children }: { hint: 'first-lot' | 'crew'; children: React.ReactNode }) {
  const { step, tour } = useSyncExternalStore(overview.subscribe, overview.get, overview.initial)
  const twice = hint === 'crew' ? step?.kind === 'task' : tour || step?.key !== 'start:crew'
  return <div hidden={twice}>{children}</div>
}
