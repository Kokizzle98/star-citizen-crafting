'use client'

import { useEffect, useRef } from 'react'
import { useFormStatus } from 'react-dom'

/** Submit button that cannot be pressed again while the form is being sent. */
export function SubmitButton({ children, label }: { children: React.ReactNode; label?: string }) {
  const { pending } = useFormStatus()
  return <button type="submit" aria-label={label} aria-disabled={pending} onClick={(event) => { if (pending) event.preventDefault() }}>
    {pending ? 'Wird gespeichert …' : children}
  </button>
}

/** Result of the last form. Takes the focus, because the form it belongs to is gone. */
export function CrewNotice({ error = false, children }: { error?: boolean; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { ref.current?.focus() }, [])
  return <div ref={ref} tabIndex={-1} role={error ? 'alert' : 'status'}
    className={error ? 'blueprint-notice blueprint-notice--error' : 'blueprint-notice'}>{children}</div>
}
