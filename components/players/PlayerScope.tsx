'use client'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { useScopeChange } from '@/components/layout/useScopeChange'
import { playerHref } from '@/lib/players/player-view'
import { playerView } from '@/lib/players/player-view-store'

/**
 * For pages with data of the chosen player: compares the player the page was
 * read for with the one the header names. They differ when another tab made
 * the last choice, or when a page comes from before a change. Then the data
 * stays hidden and the page is read again for the player of this tab.
 * `player` undefined: the page shows something that belongs to no player.
 */
export function PlayerScope({ player }: { player?: string | null }) {
  const router = useRouter()
  const pathname = usePathname()
  const search = useSearchParams().toString()
  const state = useSyncExternalStore(playerView.subscribe, playerView.get, playerView.initial)
  const differs = (now: typeof state) =>
    player !== undefined && now.userId !== null && !now.switching && now.view !== player
  const refreshed = useRef<string | null>(null)
  useScopeChange(differs(state))

  useEffect(() => playerView.mountPage(), [])

  useEffect(() => {
    // Read again: the header may have changed in the same step.
    const now = playerView.get()
    if (!differs(now)) return
    const known = player === null || player === undefined || now.players.includes(player)
    if (known && now.view !== null) router.replace(playerHref(pathname, search, now.view))
    else if (refreshed.current !== (player ?? '')) {
      // The header does not know this player yet, or no longer: read both.
      refreshed.current = player ?? ''
      router.refresh()
    }
  })
  return null
}
