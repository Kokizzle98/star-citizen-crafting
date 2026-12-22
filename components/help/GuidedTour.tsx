'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { createPortal } from 'react-dom'
import { NARROW_WIDTH, hasUserInput, placeCard, unionBox, type Box } from '@/lib/help/tour-logic'
import type { TourStep } from '@/lib/help/tour-steps'

const WAIT_FOR_TARGET_MS = 8000
const MEASURE_MS = 250
const FRAME = 6

type Target = { box: Box | null; missing: boolean }
const LOOKING: Target = { box: null, missing: false }

function findTargets(selectors: readonly string[]): HTMLElement[] {
  return selectors
    .flatMap((selector) => [...document.querySelectorAll<HTMLElement>(selector)])
    .filter((element) => element.getClientRects().length > 0)
}

function measure(elements: readonly HTMLElement[]): Box | null {
  return unionBox(elements.map((element) => element.getBoundingClientRect()))
}

function sameBox(a: Box | null, b: Box | null) {
  return a === b || (a !== null && b !== null &&
    a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height)
}

/**
 * Shows the steps on the real page: a frame around the element, a light dim
 * around it and a card beside it. The page stays usable; the tour itself only
 * scrolls and changes the route, it never clicks or fills in anything.
 */
export function GuidedTour({ steps, onEnd }: { steps: readonly TourStep[]; onEnd: () => void }) {
  const pathname = usePathname()
  const router = useRouter()
  const cardRef = useRef<HTMLDivElement>(null)
  const nextRef = useRef<HTMLButtonElement>(null)
  const stayRef = useRef<HTMLButtonElement>(null)
  const [index, setIndex] = useState(0)
  const [target, setTarget] = useState<Target>(LOOKING)
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
  /** Step the person asked for while the page holds unsaved input. */
  const [leavingTo, setLeavingTo] = useState<number | null>(null)

  const step = steps[index]
  const last = index === steps.length - 1
  const onRoute = step.route === null || step.route === pathname

  const show = useCallback((next: number) => {
    const route = steps[next].route
    setLeavingTo(null)
    setTarget(LOOKING)
    setIndex(next)
    if (route !== null && route !== pathname) router.push(route)
  }, [steps, pathname, router])

  function request(next: number) {
    const route = steps[next].route
    if (route !== null && route !== pathname && hasUserInput(document.getElementById('main'))) setLeavingTo(next)
    else show(next)
  }

  // Find the element, keep the frame on it, give up after a while.
  useEffect(() => {
    if (!onRoute) return
    const startedAt = Date.now()
    let scrolled = false
    setTarget(LOOKING)

    function update() {
      const elements = findTargets(step.targets)
      const box = measure(elements)
      if (box && !scrolled) {
        scrolled = true
        // At the top the card fits below; needed for tall elements and small windows.
        const atTop = box.height > window.innerHeight * .5 || window.innerWidth <= NARROW_WIDTH
        elements[0].scrollIntoView({ block: atTop ? 'start' : 'center' })
        return update()
      }
      const missing = box === null && Date.now() - startedAt >= WAIT_FOR_TARGET_MS
      setTarget((current) => sameBox(current.box, box) && current.missing === missing ? current : { box, missing })
    }

    update()
    const timer = window.setInterval(update, MEASURE_MS)
    window.addEventListener('scroll', update, { passive: true, capture: true })
    window.addEventListener('resize', update)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('scroll', update, { capture: true })
      window.removeEventListener('resize', update)
    }
  }, [step, onRoute])

  useLayoutEffect(() => {
    function place() {
      const card = cardRef.current
      if (!card) return
      const next = placeCard(
        onRoute ? target.box : null,
        { width: card.offsetWidth, height: card.offsetHeight },
        { width: document.documentElement.clientWidth, height: window.innerHeight },
      )
      setPosition((current) => current && current.top === next.top && current.left === next.left ? current : next)
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [target, onRoute, leavingTo, index])

  useEffect(() => {
    if (leavingTo === null) nextRef.current?.focus({ preventScroll: true })
    else stayRef.current?.focus({ preventScroll: true })
  }, [index, leavingTo])

  // Escape ends the tour from anywhere on the page, unless something that is
  // open in front of it or an inline editor needs the key first.
  useEffect(() => {
    function onEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      if (document.querySelector('dialog[open], #vector-account-drawer, [data-inline-editor="active"]')) return
      event.preventDefault()
      event.stopPropagation()
      onEnd()
    }
    window.addEventListener('keydown', onEscape, { capture: true })
    return () => window.removeEventListener('keydown', onEscape, { capture: true })
  }, [onEnd])

  // The keys of the page (1 to 6, W, S …) rest while the focus is on the card.
  useEffect(() => {
    const card = cardRef.current
    if (!card) return
    const rest = (event: KeyboardEvent) => { if (event.key !== 'Tab') event.stopPropagation() }
    card.addEventListener('keydown', rest)
    return () => card.removeEventListener('keydown', rest)
  }, [])

  const box = onRoute ? target.box : null

  return createPortal(
    <div className="tour">
      {box
        ? <div className="tour__frame" aria-hidden="true" style={{
            top: box.top - FRAME, left: box.left - FRAME, width: box.width + 2 * FRAME, height: box.height + 2 * FRAME,
          }} />
        : <div className="tour__dim" aria-hidden="true" />}

      <div
        ref={cardRef}
        className="tour__card"
        role="dialog"
        aria-modal="false"
        aria-labelledby="tour-title"
        style={position ?? { top: 0, left: 0, opacity: 0 }}
      >
        <p className="tour__count">Schritt {index + 1} von {steps.length}</p>
        <div aria-live="polite">
          <h2 id="tour-title">{step.title}</h2>
          {leavingTo !== null
            ? <p>Auf dieser Seite stehen noch Eingaben oder Filter. Beim Wechsel gehen sie verloren.</p>
            : !onRoute
              ? <p>Diese Station liegt auf einer anderen Seite.</p>
              : <p>{step.text}</p>}
          {onRoute && leavingTo === null && target.box === null && (
            <p className="tour__note">
              {target.missing ? 'Dieser Bereich ist gerade nicht verfügbar. Du kannst einfach weitergehen.' : 'Bereich wird geladen …'}
            </p>
          )}
        </div>

        <div className="tour-actions">
          {leavingTo !== null ? <>
            <button type="button" ref={stayRef} className="help-primary" onClick={() => setLeavingTo(null)}>Hier bleiben</button>
            <button type="button" onClick={() => show(leavingTo)}>Trotzdem wechseln</button>
          </> : <>
            {!onRoute && <button type="button" onClick={() => request(index)}>Zur Station</button>}
            {index > 0 && <button type="button" onClick={() => request(index - 1)}>Zurück</button>}
            <button type="button" ref={nextRef} className="help-primary" onClick={() => last ? onEnd() : request(index + 1)}>
              {last ? 'Fertig' : 'Weiter'}
            </button>
          </>}
          {!last && <button type="button" className="tour__end" onClick={onEnd}>Tour beenden</button>}
        </div>
      </div>
    </div>,
    document.body,
  )
}
