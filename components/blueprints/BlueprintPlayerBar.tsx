import Link from 'next/link'
import { PlayerCrewForm } from '@/components/blueprints/PlayerCrewForm'
import { CrewAccessHint } from '@/components/players/CrewAccessHint'
import type { CrewBlueprintResult, OwnBlueprintResult } from '@/lib/blueprints/blueprint-catalog-result'
import { UNASSIGNED, confirmationText } from '@/lib/players/player-state'
import { uuid7 } from '@/lib/uuid7'

// Which player the page works with, and whether that player takes part in the
// active crew. The player is chosen in the header, never here. Entries without a
// player stay reachable as "Nicht zugeordnet" as long as there are any.
export function BlueprintPlayerBar({ own, crew, currentUserId, loadedAt }: {
  own: Extract<OwnBlueprintResult, { status: 'success' }>
  crew: CrewBlueprintResult
  currentUserId: string
  loadedAt: number
}) {
  const selected = own.players.find((player) => player.id === own.target)
  const joined = crew.status === 'success'

  return (
    <section className="blueprint-player" aria-label="Player und Crew" data-crew-data>
      {own.players.length === 0 && (
        <p className="blueprint-notice">
          Du hast noch keinen Player angelegt. Deine Einträge bleiben persönlich und keinem Player zugeordnet.
          Später findest du sie unter „Nicht zugeordnet“ und kannst sie selbst einem Player geben.{' '}
          <Link href="/account/security#spielkonten">Player anlegen</Link>
        </p>
      )}
      {selected && <p>Player: <strong>{selected.handle}</strong> ({confirmationText(selected.verified)})</p>}
      {own.players.length > 0 && own.unassigned > 0 && (own.target === UNASSIGNED
        ? <p>Du siehst Einträge ohne Player. <Link className="context-action" href="/vector/blueprints" prefetch={false}>Zurück zu deinem Player</Link></p>
        : <p>Es gibt Einträge ohne Player. <Link className="context-action" href={`/vector/blueprints?player=${UNASSIGNED}`} prefetch={false}>Nicht zugeordnet ({own.unassigned})</Link></p>)}
      {own.target === null && <p role="status" className="blueprint-notice">Wähle oben deinen Player, um seinen Bestand zu sehen.</p>}
      {selected && crew.status === 'not_joined' && <CrewAccessHint view={selected} players={own.players} path="/vector/blueprints" />}

      {selected && (crew.status === 'success' || crew.status === 'not_joined') && (
        <PlayerCrewForm operation={uuid7()} player={selected} crewName={crew.crewName} groupId={crew.groupId}
          joined={joined} revision={own.revision} currentUserId={currentUserId} loadedAt={loadedAt} />
      )}
    </section>
  )
}
