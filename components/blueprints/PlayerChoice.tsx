'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useTransition } from 'react'
import { useScopeChange } from '@/components/layout/useScopeChange'
import { confirmationText } from '@/lib/players/player-state'

export function PlayerChoice({ players, selected }: {
  players: { id: string; handle: string; verified: boolean }[]
  selected: string | null
}) {
  const router = useRouter()
  const [loading, startTransition] = useTransition()
  useScopeChange(loading)
  return (
    <>
      <nav className="blueprint-player__choice" aria-label="Player auswählen">
        {players.map((player) => {
          const href = `/vector/blueprints?player=${player.id}`
          return <Link key={player.id} href={href} prefetch={false}
            aria-current={player.id === selected ? 'page' : undefined}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
              event.preventDefault()
              startTransition(() => router.push(href))
            }}>{player.handle} ({confirmationText(player.verified)})</Link>
        })}
      </nav>
      <p role="status">{loading ? 'Player wird gewechselt …' : ''}</p>
    </>
  )
}
