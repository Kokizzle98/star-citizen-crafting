'use client'

import { useId, useState } from 'react'
import { FEATURES } from '@/lib/help/feature-state'
import { helpTerms, type TermId } from '@/lib/help/help-content'

const TERMS = helpTerms(FEATURES)

/** Short explanations of terms on the page. Opens on click, tap or Enter, never on hover alone. */
export function TermHelp({ ids }: { ids: readonly TermId[] }) {
  const [open, setOpen] = useState<TermId | null>(null)
  const panelId = useId()

  return (
    <div
      className="term-help"
      role="group"
      aria-label="Begriffe erklärt"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || open === null) return
        // Used here: must not also mean "back one level" in the list behind it.
        event.preventDefault()
        setOpen(null)
      }}
    >
      <span className="term-help__title" aria-hidden="true">Was heißt …</span>
      {ids.map((id) => (
        <button
          key={id}
          type="button"
          aria-expanded={open === id}
          aria-controls={open === id ? panelId : undefined}
          onClick={() => setOpen((current) => current === id ? null : id)}
        >
          {TERMS[id].title} <span aria-hidden="true">?</span>
        </button>
      ))}
      <p id={panelId} role="status" className="term-help__text">
        {open !== null && <><strong>{TERMS[open].title}:</strong> {TERMS[open].text}</>}
      </p>
    </div>
  )
}
