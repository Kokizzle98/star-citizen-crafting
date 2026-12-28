'use client'

import { useEffect, useSyncExternalStore } from 'react'
import { lotDrafts } from '@/lib/inventory/lot-drafts'
import { overview } from '@/lib/overview/overview-store'
import type { OwnPlayer } from '@/lib/players/player-view'
import { headerChoice, playerView } from '@/lib/players/player-view-store'

const INVENTORY = '/vector/inventory'

/** Below the header on every page: entries that wait for another player than the one shown. */
export function ContextStrip({ userId, players }: { userId: string; players: OwnPlayer[] }) {
  useSyncExternalStore(lotDrafts.subscribe, lotDrafts.version, () => 0)
  const { view } = useSyncExternalStore(playerView.subscribe, playerView.get, playerView.initial)
  // On the overview the recommendation names the entry, with the same ways to go on.
  const { step } = useSyncExternalStore(overview.subscribe, overview.get, overview.initial)
  useEffect(() => { lotDrafts.keepOnly(userId, players.map((player) => player.id)) }, [userId, players])

  const handleOf = (id: string) => players.find((player) => player.id === id)?.handle
  const { drafts, saved } = lotDrafts.paused(view)
  const waiting = drafts.filter((draft) => handleOf(draft.player) && (draft.pending || draft.player !== step?.draftOf))
  const done = saved.filter((player) => handleOf(player) && !waiting.some((draft) => draft.player === player))
  return (
    <div className="vector-context-strip" role="region" aria-label="Pausierte Entwürfe" hidden={waiting.length + done.length === 0}>
      <div role="status">
        {waiting.map((draft) => {
          const handle = handleOf(draft.player)
          return <div className="vector-context-strip__item" key={`${draft.player}:${draft.text}`}>
            <p>
              <strong>{draft.pending ? `Wird für ${handle} gespeichert` : `Entwurf für ${handle} pausiert`}</strong> · {draft.text}
              {draft.failed && ' · noch nicht gespeichert'}
            </p>
            {!draft.pending && <>
              <button type="button" onClick={() => headerChoice.player(draft.player, INVENTORY)}>Entwurf ansehen</button>
              <button type="button" onClick={() => lotDrafts.discard(draft.player)}>Verwerfen</button>
            </>}
          </div>
        })}
        {done.map((player) => <div className="vector-context-strip__item" key={player}>
          <p>Deine Eingabe wurde für {handleOf(player)} gespeichert.</p>
          <button type="button" onClick={() => lotDrafts.forgetSaved(player)}>Ausblenden</button>
        </div>)}
      </div>
    </div>
  )
}
