'use client'

import Link from 'next/link'
import { headerChoice } from '@/lib/players/player-view-store'

/** Shows another own player, exactly like the choice in the header. */
export function SwitchPlayer({ playerId, path, children }: { playerId: string; path: string; children: React.ReactNode }) {
  return <Link className="context-action" href={`${path}?player=${playerId}`} prefetch={false} onClick={(event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    if (headerChoice.player(playerId, path)) event.preventDefault()
  }}>{children}</Link>
}

/** Changes the active crew of the account, exactly like the choice in the header. */
export function SwitchCrew({ groupId, children }: { groupId: string; children: React.ReactNode }) {
  return <button type="button" className="context-action" onClick={() => headerChoice.crew(groupId)}>{children}</button>
}
