'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import type { AvailableGroup } from '@/lib/groups/crew-context'
import { headerChoice } from '@/lib/players/player-view-store'
import { useBeforePaint, useScopeChange } from '@/components/layout/useScopeChange'
import { setActiveCrew } from '@/lib/groups/set-active-crew'
import { crewChangeText, rememberActiveCrew } from '@/lib/groups/active-crew-change'

const MESSAGE_MS = 12_000

type Props = {
  userId: string
  /** `null` when no crew is stored as active yet: the person has to choose one. */
  activeGroupId: string | null
  /** The crews could not be read; not the same as having none. */
  failed?: boolean
  availableGroups: AvailableGroup[]
}

export function CrewSelector({ userId, activeGroupId, availableGroups, failed: readFailed = false }: Props) {
  const router = useRouter()
  const [selectedId, setSelectedId] = useState(activeGroupId)
  const [ready, setReady] = useState(false)
  const [saving, setSaving] = useState(false)
  const [refreshing, startTransition] = useTransition()
  const [message, setMessage] = useState('')
  const [failed, setFailed] = useState(false)
  const inFlight = useRef(false)
  const chosen = useRef<string | null>(null)
  useScopeChange(saving || refreshing)

  useBeforePaint(() => setReady(true), [])

  useEffect(() => {
    setSelectedId(activeGroupId)
  }, [activeGroupId])

  // The active crew can also change without this selection: a new crew, leaving,
  // being removed. The person is told, also after a full page load.
  useEffect(() => {
    if (readFailed) return
    const changed = rememberActiveCrew(userId, activeGroupId)
    const own = chosen.current !== null && chosen.current === activeGroupId
    chosen.current = null
    if (!changed || own) return
    setFailed(false)
    setMessage(crewChangeText(availableGroups.find((group) => group.id === activeGroupId)?.name))
  }, [userId, activeGroupId, availableGroups, readFailed])

  useEffect(() => {
    if (!message || failed || saving) return
    const timer = window.setTimeout(() => setMessage(''), MESSAGE_MS)
    return () => window.clearTimeout(timer)
  }, [message, failed, saving])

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

      chosen.current = groupId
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

  // Suggestions on a page ("Zu Crew … wechseln") use this selection.
  const change = useRef(changeCrew)
  useEffect(() => { change.current = changeCrew })
  useEffect(() => headerChoice.registerCrew((groupId) => void change.current(groupId)), [])

  return (
    <div className="vector-topbar__control vector-topbar__crew vector-topbar__crew-choice"
      data-active-crew={readFailed ? undefined : activeGroupId ?? ''}>
      {availableGroups.length > 0 ? (
        <>
          <label htmlFor="active-crew">AKTIVE CREW</label>
          {/* Delivered locked, like the player: until this component runs, a choice would not be saved.
              autoComplete: a browser must not bring back an older choice or an open field on a reload. */}
          <select
            id="active-crew"
            value={selectedId ?? ''}
            disabled={!ready || saving || refreshing || (availableGroups.length < 2 && selectedId !== null)}
            autoComplete="off"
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
