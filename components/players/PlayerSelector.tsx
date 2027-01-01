'use client'

import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useRef, useState, useTransition } from 'react'
import { useBeforePaint, useScopeChange } from '@/components/layout/useScopeChange'
import { confirmationText } from '@/lib/players/player-state'
import {
  isRoundTrip, playerCookie, playerHref, readTabPlayer, resolvePlayer, writeTabPlayer, type OwnPlayer,
} from '@/lib/players/player-view'
import { headerChoice, playerView } from '@/lib/players/player-view-store'

const MESSAGE_MS = 12_000

/** sessionStorage can be missing or blocked. */
export function tabStorage(): Storage | null {
  try { return window.sessionStorage } catch { return null }
}

/**
 * The player whose data all pages show. One player needs no choice, several
 * are never guessed. Choosing one changes only the view: not the crew, no
 * rights, and not who receives finds from the game.
 * Mount with `key={userId}`: another account starts from scratch.
 */
export function PlayerSelector({ userId, players, failed, remembered }: {
  userId: string
  players: OwnPlayer[]
  /** The players could not be read; not the same as having none. */
  failed: boolean
  /** Last regular choice of this account in this browser. */
  remembered: string | null
}) {
  const router = useRouter()
  const pathname = usePathname()
  const search = useSearchParams().toString()
  const [tab, setTab] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [chosen, setChosen] = useState<string | null>(null)
  const [loading, startTransition] = useTransition()
  const [message, setMessage] = useState('')
  const view = resolvePlayer(players, chosen, new URLSearchParams(search).get('player'), tab, remembered)
  const shown = players.find((player) => player.id === view) ?? null
  const roundTrip = isRoundTrip(search)
  useScopeChange(loading)

  useBeforePaint(() => {
    setTab(readTabPlayer(userId, tabStorage()))
    setReady(true)
  }, [userId])

  useBeforePaint(() => {
    if (ready) playerView.set({ userId, view, players: players.map((player) => player.id), switching: loading })
  }, [ready, userId, view, players, loading])

  // This tab stays with what it shows, whatever another tab chooses meanwhile.
  useEffect(() => {
    if (!ready || view === null || roundTrip || tab === view) return
    writeTabPlayer(userId, view, tabStorage())
    setTab(view)
  }, [ready, userId, view, tab, roundTrip])

  useEffect(() => { if (!loading) setChosen(null) }, [loading])

  useEffect(() => {
    if (!message) return
    const timer = window.setTimeout(() => setMessage(''), MESSAGE_MS)
    return () => window.clearTimeout(timer)
  }, [message])

  function choose(playerId: string, path?: string) {
    const next = players.find((player) => player.id === playerId)
    if (!next) return
    writeTabPlayer(userId, playerId, tabStorage())
    setTab(playerId)
    const cookie = playerCookie(userId, playerId, window.location.protocol === 'https:')
    if (cookie) document.cookie = cookie
    setMessage(`Du siehst jetzt ${next.handle}.`)
    const target = path ?? (playerView.onPlayerPage() ? pathname : null)
    if (target === null) return
    setChosen(playerId)
    startTransition(() => router.push(playerHref(target, target === pathname ? search : '', playerId)))
  }
  const latest = useRef(choose)
  useEffect(() => { latest.current = choose })
  useEffect(() => headerChoice.registerPlayer((playerId, path) => latest.current(playerId, path)), [])

  const state = shown && confirmationText(shown.verified)
  return (
    <div className="vector-topbar__control vector-topbar__crew vector-topbar__player" data-player-view={failed ? undefined : view ?? ''}>
      {failed || players.length === 0 ? (
        <>
          <span>PLAYER</span>
          {failed
            ? <strong>Nicht geladen</strong>
            : <Link href="/account/security#spielkonten">Player anlegen</Link>}
        </>
      ) : players.length === 1 ? (
        <Link href="/account/security#spielkonten" className="vector-topbar__only-player" title="Dein Spielcharakter. Öffnet Account &amp; Sicherheit.">
          <span>PLAYER</span>
          <strong>{players[0].handle}</strong>
          <span className="vector-topbar__player-state">{state}</span>
        </Link>
      ) : (
        <>
          <label htmlFor="active-player">PLAYER</label>
          {/* Delivered locked: until this component runs, a choice would be lost without a word.
              autoComplete: a browser must not bring back an older choice or an open field on a reload. */}
          <select id="active-player" value={view ?? ''} aria-describedby="active-player-status"
            disabled={!ready} autoComplete="off"
            onChange={(event) => choose(event.target.value)}>
            {view === null && <option value="" disabled>Bitte wählen</option>}
            {players.map((player) => (
              <option key={player.id} value={player.id}>{player.handle} ({confirmationText(player.verified)})</option>
            ))}
          </select>
        </>
      )}
      <span id="active-player-status" className="vector-topbar__crew-status" role="status">
        {loading ? 'Player wird gewechselt …' : message}
      </span>
    </div>
  )
}
