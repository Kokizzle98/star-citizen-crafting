import Link from 'next/link'
import { SwitchCrew, SwitchPlayer } from '@/components/players/SwitchButtons'
import { getMyCrews } from '@/lib/crews/crew-read'
import { playersInCrew, type OwnPlayer } from '@/lib/players/player-view'

/**
 * The shown player does not take part in the active crew: offers the own
 * players who do, and the crews this player is in. Nothing is changed or
 * joined without a click.
 */
export async function CrewAccessHint({ view, players, path }: { view: OwnPlayer; players: OwnPlayer[]; path: string }) {
  const mine = await getMyCrews()
  const active = mine?.crews.find((crew) => crew.active) ?? null
  if (!mine || !active || active.players.includes(view.handle)) return null
  const joined = playersInCrew(players, active)
  const others = mine.crews.filter((crew) => !crew.active && crew.players.includes(view.handle))
  return (
    <div className="blueprint-notice" data-crew-data>
      <p>
        {view.handle} macht in der Crew „{active.name}“ nicht mit. Deshalb fehlen hier die Angaben der Crew.
        Eigene Daten und Katalog bleiben sichtbar.
      </p>
      <p className="context-actions">
        {joined.map((player) => <SwitchPlayer key={player.id} playerId={player.id} path={path}>Zu {player.handle} wechseln</SwitchPlayer>)}
        {others.map((crew) => <SwitchCrew key={crew.id} groupId={crew.id}>Zu Crew {crew.name} wechseln</SwitchCrew>)}
        {joined.length === 0 && others.length === 0 && path !== '/vector/blueprints' && <Link className="context-action" href={`/vector/crews/${active.id}`}>Mit {view.handle} beitreten</Link>}
      </p>
    </div>
  )
}
