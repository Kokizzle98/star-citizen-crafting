import { CrewAccessHint } from '@/components/players/CrewAccessHint'
import { PlayerScope } from '@/components/players/PlayerScope'
import { NextStepCard } from '@/components/overview/NextStepCard'
import { getLayoutUser } from '@/components/layout/layout-user'
import { getMyCrews } from '@/lib/crews/crew-read'
import { getNewFinds } from '@/lib/overview/finds-read'
import { getPlayerView } from '@/lib/players/player-view-read'

/** Overview: reads the facts for the one step that fits the shown player and crew. Never does anything by itself. */
export async function NextStep({ address }: { address?: string | string[] }) {
  const user = await getLayoutUser()
  if (!user) return null
  const [own, mine] = await Promise.all([getPlayerView(address), getMyCrews()])
  const view = own?.view ?? null
  const active = mine?.crews.find((crew) => crew.active) ?? null
  const joined = Boolean(view && active?.players.includes(view.handle))
  return <>
    {own && <PlayerScope player={view?.id ?? null} />}
    <NextStepCard
      key={user.id}
      userId={user.id}
      players={own?.players ?? null}
      view={view?.id ?? null}
      finds={view ? await getNewFinds(view.id) : []}
      invitations={mine?.invitations.length ?? null}
      crew={active && { name: active.name, joined }}
    />
    {own && view && active && !joined && <CrewAccessHint view={view} players={own.players} path="/vector" />}
  </>
}
