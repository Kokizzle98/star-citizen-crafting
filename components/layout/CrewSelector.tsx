'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import type { AvailableGroup } from '@/lib/groups/crew-context'
import { useScopeChange } from '@/components/layout/useScopeChange'
import { setActiveCrew } from '@/lib/groups/set-active-crew'

type Props = {
  /** `null` when no crew is stored as active yet: the person has to choose one. */
  activeGroupId: string | null
  /** The crews could not be read; not the same as having none. */
  failed?: boolean
  availableGroups: AvailableGroup[]
}

export function CrewSelector({ activeGroupId, availableGroups, failed: readFailed = false }: Props) {
  const router = useRouter()
  const [selectedId, setSelectedId] = useState(activeGroupId)
  const [saving, setSaving] = useState(false)
  const [refreshing, startTransition] = useTransition()
  const [message, setMessage] = useState('')
  const [failed, setFailed] = useState(false)
  const inFlight = useRef(false)
  useScopeChange(saving || refreshing)

  useEffect(() => {
    setSelectedId(activeGroupId)
  }, [activeGroupId])

  async function changeCrew(groupId: string) {
    if (inFlight.current || refreshing || groupId === selectedId) return

    inFlight.current = true
    setSaving(true)
    setMessage('Crew wird gewechselt …')
    setFailed(false)

    try {
      const result = await setActiveCrew(groupId)
      if (result.error) {
        setFailed(true)
        setMessage(result.error)
        return
      }

      setMessage('Crew wurde gewechselt.')
      startTransition(() => router.refresh())
    } catch {
      setFailed(true)
      setMessage('Die Crew konnte nicht gewechselt werden. Bitte versuche es erneut.')
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  return (
    <div className="vector-topbar__control vector-topbar__crew vector-topbar__crew-choice">
      {availableGroups.length > 0 ? (
        <>
          <label htmlFor="active-crew">AKTIVE CREW</label>
          <select
            id="active-crew"
            value={selectedId ?? ''}
            disabled={saving || refreshing || (availableGroups.length < 2 && selectedId !== null)}
            onChange={(event) => void changeCrew(event.target.value)}
            aria-describedby="active-crew-status"
          >
            {selectedId === null && <option value="" disabled>Bitte wählen</option>}
            {availableGroups.map((group) => (
              <option key={group.id} value={group.id}>{group.name}</option>
            ))}
          </select>
        </>
      ) : (
        <>
          <span>AKTIVE CREW</span>
          <strong>{readFailed ? 'Nicht geladen' : 'Noch keine Crew'}</strong>
        </>
      )}
      <span
        id="active-crew-status"
        className={failed ? 'vector-topbar__crew-status vector-topbar__crew-status--error' : 'vector-topbar__crew-status'}
        role="status"
      >
        {message}
      </span>
    </div>
  )
}
