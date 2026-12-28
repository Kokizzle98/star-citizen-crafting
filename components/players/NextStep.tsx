import Link from 'next/link'
import { CrewAccessHint } from '@/components/players/CrewAccessHint'
import { PlayerScope } from '@/components/players/PlayerScope'
import { getMyCrews } from '@/lib/crews/crew-read'
import { getPlayerView } from '@/lib/players/player-view-read'

/** Overview: the one step that fits the shown player and crew. Never does anything by itself. */
export async function NextStep({ address }: { address?: string | string[] }) {
  const [own, mine] = await Promise.all([getPlayerView(address), getMyCrews()])
  if (!own) return null
  const { players, view } = own
  const active = mine?.crews.find((crew) => crew.active) ?? null
  const step = players.length === 0
    ? <>Lege zuerst deinen Player an. <Link className="context-action" href="/account/security#spielkonten">Player anlegen</Link></>
    : !view
      ? <>Wähle oben deinen Player. Die Auswahl gilt für alle Seiten.</>
      : mine && mine.invitations.length > 0
        ? <>Du hast eine offene Einladung. <Link className="context-action" href="/vector/crews">Einladung ansehen</Link></>
        : <>Du siehst {view.handle}. <Link className="context-action" href="/vector/inventory">Inventar von {view.handle} öffnen</Link></>
  return <>
    <PlayerScope player={view?.id ?? null} />
    <section className="vector-dashboard__hint" aria-label="Nächster Schritt" data-crew-data><p>{step}</p></section>
    {view && active && !active.players.includes(view.handle) && <CrewAccessHint view={view} players={players} path="/vector" />}
  </>
}
