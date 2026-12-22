'use client'

import { useRef } from 'react'
import { submitPlayerCrewMembership } from '@/app/vector/blueprints/actions'
import { knownRevision } from '@/components/blueprints/BlueprintCatalogView'

// Ownership changes do not reload the page, so the revision is taken when the
// form is sent. Without JavaScript the revision of the page is used.
export function PlayerCrewForm({ operation, player, crewName, groupId, joined, revision, currentUserId, loadedAt }: {
  operation: string
  player: { id: string; handle: string }
  crewName: string
  groupId: string
  joined: boolean
  revision: number
  currentUserId: string
  loadedAt: number
}) {
  const revisionRef = useRef<HTMLInputElement>(null)
  return (
    <form action={submitPlayerCrewMembership} className="blueprint-player__crew"
      onSubmit={() => { if (revisionRef.current) revisionRef.current.value = String(knownRevision(revision, currentUserId, loadedAt)) }}>
      <input type="hidden" name="operation" value={operation} />
      <input type="hidden" name="player" value={player.id} />
      <input type="hidden" name="group" value={groupId} />
      <input ref={revisionRef} type="hidden" name="revision" defaultValue={revision} key={revision} />
      <input type="hidden" name="action" value={joined ? 'LEAVE' : 'JOIN'} />
      <p>
        {joined
          ? `${player.handle} macht in der Crew „${crewName}“ mit. Alle Player dort sehen seine eingetragenen Blueprints.`
          : `${player.handle} macht in der Crew „${crewName}“ noch nicht mit. Mit dem Beitritt sehen alle Player dort seine eingetragenen Blueprints, auch spätere, und du siehst ihre.`}
      </p>
      <button type="submit">{joined ? 'Crew mit diesem Player verlassen' : 'Mit diesem Player beitreten'}</button>
    </form>
  )
}
