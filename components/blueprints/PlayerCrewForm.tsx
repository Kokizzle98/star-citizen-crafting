'use client'

import { useRef } from 'react'
import { submitPlayerCrewMembership } from '@/app/vector/blueprints/actions'
import { SubmitButton } from '@/components/crews/CrewForm'
import { knownRevision } from '@/components/blueprints/BlueprintCatalogView'

// Ownership changes do not reload the page, so the revision is taken when the
// form is sent. Without JavaScript the revision of the page is used.
export function PlayerCrewForm({ operation, player, crewName, groupId, joined, revision, currentUserId, loadedAt, onCrewPage = false }: {
  operation: string
  player: { id: string; handle: string }
  crewName: string
  groupId: string
  joined: boolean
  revision: number
  currentUserId: string
  loadedAt: number
  /** Return to the page of the crew instead of the blueprints. */
  onCrewPage?: boolean
}) {
  const revisionRef = useRef<HTMLInputElement>(null)
  return (
    <form action={submitPlayerCrewMembership} className="blueprint-player__crew" data-crew-data
      onSubmit={() => { if (revisionRef.current) revisionRef.current.value = String(knownRevision(revision, currentUserId, loadedAt)) }}>
      <input type="hidden" name="operation" value={operation} />
      <input type="hidden" name="player" value={player.id} />
      <input type="hidden" name="group" value={groupId} />
      <input ref={revisionRef} type="hidden" name="revision" defaultValue={revision} key={revision} />
      {onCrewPage && <input type="hidden" name="back" value="crew" />}
      <input type="hidden" name="action" value={joined ? 'LEAVE' : 'JOIN'} />
      <p>
        {joined
          ? `${player.handle} macht in der Crew „${crewName}“ mit. Alle Player dort sehen seine eingetragenen Blueprints. Austragen beendet nur seine Teilnahme an dieser Crew.`
          : `${player.handle} macht in der Crew „${crewName}“ noch nicht mit. Mit dem Beitritt sehen alle Player dort seine eingetragenen Blueprints, auch spätere, und du siehst ihre.`}
      </p>
      <SubmitButton>{joined ? `${player.handle} austragen` : `Mit ${player.handle} beitreten`}</SubmitButton>
    </form>
  )
}
