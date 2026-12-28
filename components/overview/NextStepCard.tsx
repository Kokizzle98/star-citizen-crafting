'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { useBeforePaint } from '@/components/layout/useScopeChange'
import { lotDrafts } from '@/lib/inventory/lot-drafts'
import { settledFinds, settleFinds } from '@/lib/overview/finds'
import { nextStep, type StepAction, type StepFacts } from '@/lib/overview/next-step'
import { overview } from '@/lib/overview/overview-store'
import { headerChoice } from '@/lib/players/player-view-store'

function browserStorage(): Storage | null {
  try { return window.localStorage } catch { return null }
}

type Props = Omit<StepFacts, 'drafts' | 'game'> & { userId: string }

/**
 * The place for the next useful step. The server names what it has confirmed,
 * this tab adds its unsaved entries. It changes with the facts, never moves
 * the focus and never leaves the page by itself.
 */
export function NextStepCard({ userId, players, view, finds, invitations, crew }: Props) {
  const router = useRouter()
  useSyncExternalStore(lotDrafts.subscribe, lotDrafts.version, () => 0)
  const { game } = useSyncExternalStore(overview.subscribe, overview.get, overview.initial)
  // null until this browser was asked; until then no find is called new.
  const [settled, setSettled] = useState<{ player: string | null; keys: string[] } | null>(null)
  useBeforePaint(() => {
    setSettled({ player: view, keys: view === null ? [] : settledFinds(userId, view, browserStorage()) })
  }, [userId, view, finds])

  const step = nextStep({
    players, view, invitations, crew, game,
    drafts: settled ? lotDrafts.paused(null).drafts : [],
    finds: settled?.player === view ? finds.filter((find) => !settled.keys.includes(find.key)) : [],
  })
  useBeforePaint(() => { overview.set({ step: { kind: step.kind, key: step.key, draftOf: step.draftOf } }) }, [step.kind, step.key, step.draftOf])
  useEffect(() => () => overview.set({ step: null }), [])

  // A find can be booked while the person plays: ask again on return.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') router.refresh() }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [router])

  function settle() {
    if (view === null || !step.finds) return
    const keys = step.finds.map((find) => find.key)
    settleFinds(userId, view, keys, browserStorage())
    setSettled((now) => ({ player: view, keys: [...keys, ...(now?.player === view ? now.keys : [])] }))
  }

  return (
    <section className="next-step" aria-labelledby="next-step-title" data-step={step.kind} data-crew-data>
      <p className="next-step__tag">Nächster Schritt · {step.tag}</p>
      <h2 id="next-step-title">{step.title}</h2>
      <p>{step.body}</p>
      <div className="context-actions">
        <StepButton action={step.action} onOpen={settle} />
        {step.finds && <button type="button" className="next-step__quiet" onClick={settle}>Ausblenden</button>}
        {step.draftOf && <button type="button" className="next-step__quiet" onClick={() => lotDrafts.discard(step.draftOf!)}>Verwerfen</button>}
      </div>
      <details key={step.key}>
        <summary>Warum sehe ich das?</summary>
        <p>{step.why}</p>
      </details>
    </section>
  )
}

function StepButton({ action, onOpen }: { action: StepAction; onOpen: () => void }) {
  if ('href' in action) return <Link className="context-action" href={action.href} onClick={onOpen}>{action.label}</Link>
  return <button type="button" className="context-action" onClick={() => {
    if ('player' in action) headerChoice.player(action.player, action.path)
    else document.getElementById('active-player')?.focus()
  }}>{action.label}</button>
}
