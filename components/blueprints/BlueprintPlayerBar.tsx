import Link from 'next/link'
import { PlayerCrewForm } from '@/components/blueprints/PlayerCrewForm'
import type { CrewBlueprintResult, OwnBlueprintResult } from '@/lib/blueprints/blueprint-catalog-result'
import { UNASSIGNED, confirmationText } from '@/lib/players/player-state'
import { uuid7 } from '@/lib/uuid7'

// Which player the page works with, and whether that player takes part in the
// active crew. Several players are never preselected. Entries without a player
// stay reachable as "Nicht zugeordnet" as long as there are any.
export function BlueprintPlayerBar({ own, crew, currentUserId, loadedAt }: {
  own: Extract<OwnBlueprintResult, { status: 'success' }>
  crew: CrewBlueprintResult
  currentUserId: string
  loadedAt: number
}) {
  const selected = own.players.find((player) => player.id === own.target)
  const joined = crew.status === 'success'

  return (
    <section className="blueprint-player" aria-label="Player und Crew">
      {own.players.length === 0 && (
        <p className="blueprint-notice">
          Du hast noch keinen Player angelegt. Deine Einträge bleiben persönlich und keinem Player zugeordnet.
          Später findest du sie unter „Nicht zugeordnet“ und kannst sie selbst einem Player geben.{' '}
          <Link href="/account/security#spielkonten">Player anlegen</Link>
        </p>
      )}
      {own.players.length === 1 && own.unassigned === 0 && <p>Player: <strong>{own.players[0].handle}</strong> ({confirmationText(own.players[0].verified)})</p>}
      {(own.players.length > 1 || (own.players.length === 1 && own.unassigned > 0)) && (
        <nav className="blueprint-player__choice" aria-label="Player auswählen">
          {own.players.map((player) => (
            <Link key={player.id} href={`/vector/blueprints?player=${player.id}`} prefetch={false}
              aria-current={player.id === own.target ? 'page' : undefined}>{player.handle} ({confirmationText(player.verified)})</Link>
          ))}
          {own.unassigned > 0 && (
            <Link href={`/vector/blueprints?player=${UNASSIGNED}`} prefetch={false}
              aria-current={own.target === UNASSIGNED ? 'page' : undefined}>Nicht zugeordnet ({own.unassigned})</Link>
          )}
        </nav>
      )}
      {own.target === null && <p role="status" className="blueprint-notice">Wähle zuerst einen Player, um seinen Bestand zu sehen.</p>}

      {selected && (crew.status === 'success' || crew.status === 'not_joined') && (
        <PlayerCrewForm operation={uuid7()} player={selected} crewName={crew.crewName} groupId={crew.groupId}
          joined={joined} revision={own.revision} currentUserId={currentUserId} loadedAt={loadedAt} />
      )}
    </section>
  )
}
