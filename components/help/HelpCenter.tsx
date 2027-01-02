'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { GuidedTour } from '@/components/help/GuidedTour'
import { RsiGuide } from '@/components/help/RsiGuide'
import { FEATURES } from '@/lib/help/feature-state'
import { DESKTOP_HELP, TERM_ORDER, guides, helpTerms, pageHelp, type CrewStatus } from '@/lib/help/help-content'
import { rememberDecision, shouldOffer, type TourDecision } from '@/lib/help/tour-logic'
import { overview } from '@/lib/overview/overview-store'
import { buildTour } from '@/lib/help/tour-steps'

const TERMS = helpTerms(FEATURES)
const GUIDES = guides(FEATURES)

// Even reading the property throws when the browser blocks storage.
function browserStorage(kind: 'localStorage' | 'sessionStorage'): Storage | null {
  try { return window[kind] } catch { return null }
}

/**
 * "? Hilfe" in the header, the one-time offer of the tour, and the tour.
 * Mount with `key={userId}`: a different account starts from scratch, so an
 * open tour of the previous account disappears immediately.
 */
export function HelpCenter({ userId, crewStatus }: { userId: string; crewStatus: CrewStatus }) {
  const pathname = usePathname()
  const router = useRouter()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const [helpOpen, setHelpOpen] = useState(false)
  const [offered, setOffered] = useState(false)
  const [touring, setTouring] = useState(false)
  const steps = useMemo(() => buildTour(crewStatus, FEATURES), [crewStatus])
  const page = pageHelp(pathname, FEATURES)
  const inApp = pathname === '/vector' || pathname.startsWith('/vector/')

  useEffect(() => {
    setOffered(shouldOffer(userId, Date.now(), browserStorage('localStorage'), browserStorage('sessionStorage')))
  }, [userId])

  // The overview asks for nothing that the tour is about to show.
  const busy = helpOpen || touring || (offered && inApp)
  useEffect(() => {
    overview.set({ tour: busy })
    return () => overview.set({ tour: false })
  }, [busy])

  // The keys of the page rest while the help is open (native listener: it has
  // to stop the event before it reaches the document, where they are handled).
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    const rest = (event: KeyboardEvent) => { if (event.key !== 'Tab') event.stopPropagation() }
    dialog.addEventListener('keydown', rest)
    return () => dialog.removeEventListener('keydown', rest)
  }, [])

  // Signed out or switched account in another tab: ask the server again on return.
  useEffect(() => {
    if (!touring) return
    const check = () => { if (document.visibilityState === 'visible') router.refresh() }
    const leave = () => setTouring(false)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('pagehide', leave)
    return () => {
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('pagehide', leave)
    }
  }, [touring, router])

  const decide = useCallback((decision: TourDecision) => {
    rememberDecision(userId, decision, Date.now(), browserStorage('localStorage'), browserStorage('sessionStorage'))
    setOffered(false)
  }, [userId])

  function startTour() {
    dialogRef.current?.close()
    setOffered(false)
    setTouring(true)
  }

  const endTour = useCallback(() => {
    decide('closed')
    setTouring(false)
    buttonRef.current?.focus()
  }, [decide])

  function dismissOffer(decision: TourDecision) {
    decide(decision)
    buttonRef.current?.focus()
  }

  return (
    <div className="vector-help">
      <button
        ref={buttonRef}
        id="vector-help-button"
        type="button"
        className="vector-help__button"
        aria-haspopup="dialog"
        aria-expanded={helpOpen}
        onClick={() => {
          if (dialogRef.current?.open) return
          setTouring(false)
          dialogRef.current?.showModal()
          closeRef.current?.focus()
          setHelpOpen(true)
        }}
      >
        <span aria-hidden="true">?</span> Hilfe
      </button>

      <dialog
        ref={dialogRef}
        className="help-dialog"
        aria-labelledby="help-dialog-title"
        // A link inside the help opens a page; the help must not stay in front of it.
        onClick={(event) => { if ((event.target as Element).closest('a')) dialogRef.current?.close() }}
        onClose={() => {
          setHelpOpen(false)
          // The tour started from here takes the focus itself.
          if (!touring) buttonRef.current?.focus()
        }}
      >
        <div className="help-dialog__head">
          <h2 id="help-dialog-title">Hilfe</h2>
          <button type="button" ref={closeRef} onClick={() => dialogRef.current?.close()}>Schließen</button>
        </div>

        <section aria-labelledby="help-tour">
          <h3 id="help-tour">Kurze Einführung</h3>
          <p>Zeigt dir die wichtigsten Bereiche direkt in der Oberfläche. An deinen Daten ändert sie nichts.</p>
          <button type="button" className="help-primary" onClick={startTour}>Tour starten</button>
        </section>

        {page && (
          <section aria-labelledby="help-page">
            <h3 id="help-page">Diese Seite: {page.title}</h3>
            <ul>{page.steps.map((step) => <li key={step}>{step}</li>)}</ul>
          </section>
        )}

        <section aria-labelledby="help-guides">
          <h3 id="help-guides">Kurzanleitungen</h3>
          {GUIDES.map((guide) => (
            <details key={guide.title}>
              <summary>{guide.title}</summary>
              <ol>{guide.steps.map((step) => <li key={step}>{step}</li>)}</ol>
            </details>
          ))}
          <details>
            <summary>RSI-Profil bestätigen</summary>
            <RsiGuide />
          </details>
          <details>
            <summary>Vector Desktop verbinden</summary>
            <ul>{DESKTOP_HELP.map((line) => <li key={line}>{line}</li>)}</ul>
          </details>
        </section>

        <section aria-labelledby="help-terms">
          <h3 id="help-terms">Begriffe</h3>
          <dl>
            {TERM_ORDER.map((id) => (
              <div key={id}>
                <dt>{TERMS[id].title}</dt>
                <dd>{TERMS[id].text}</dd>
              </div>
            ))}
          </dl>
        </section>
      </dialog>

      {offered && inApp && !touring && !helpOpen && (
        <section className="tour-offer" aria-labelledby="tour-offer-title">
          <p id="tour-offer-title"><strong>Willkommen bei VECTOR!</strong> Möchtest du eine kurze Einführung?</p>
          <div className="tour-actions">
            <button type="button" className="help-primary" onClick={startTour}>Tour starten</button>
            <button type="button" onClick={() => dismissOffer('later')}>Später</button>
            <button type="button" onClick={() => dismissOffer('closed')}>Überspringen</button>
          </div>
        </section>
      )}

      {touring && <GuidedTour steps={steps} onEnd={endTour} />}
    </div>
  )
}
