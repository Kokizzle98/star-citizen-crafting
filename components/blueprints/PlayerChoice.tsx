'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useTransition } from 'react'
import { useScopeChange } from '@/components/layout/useScopeChange'
import { UNASSIGNED, confirmationText } from '@/lib/players/player-state'

export function PlayerChoice({ path, players, selected, unassigned = 0 }: {
  /** Page the choice belongs to; the player is always named in the address. */
  path: '/vector/blueprints' | '/vector/inventory'
  players: { id: string; handle: string; verified: boolean }[]
  selected: string | null
  /** Entries without a player; they get their own choice while there are any. */
  unassigned?: number
}) {
  const router = useRouter()
  const [loading, startTransition] = useTransition()
  useScopeChange(loading)
  const choices = players.map((player) => ({ id: player.id, label: `${player.handle} (${confirmationText(player.verified)})` }))
  if (unassigned > 0) choices.push({ id: UNASSIGNED, label: `Nicht zugeordnet (${unassigned})` })
  return (
    <>
      <nav className="blueprint-player__choice" aria-label="Player auswählen">
        {choices.map((choice) => {
          const href = `${path}?player=${choice.id}`
          return <Link key={choice.id} href={href} prefetch={false}
            aria-current={choice.id === selected ? 'page' : undefined}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
              event.preventDefault()
              startTransition(() => router.push(href))
            }}>{choice.label}</Link>
        })}
      </nav>
      <p role="status">{loading ? 'Player wird gewechselt …' : ''}</p>
    </>
  )
}
