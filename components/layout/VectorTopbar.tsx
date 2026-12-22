import Link from 'next/link'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { getLayoutUser } from '@/components/layout/layout-user'
import { AccountDrawer } from '@/components/account/AccountDrawer'
import { getCrewContext } from '@/lib/groups/crew-context'
import { getMyCrews } from '@/lib/crews/crew-read'
import { CrewEntry } from '@/components/crews/CrewEntry'
import { CrewSelector } from '@/components/layout/CrewSelector'
import { UnitControl } from '@/components/layout/UnitPreference'
import { liveDatasetLabel } from '@/components/layout/dataset-label'
import { HelpCenter } from '@/components/help/HelpCenter'

type AppRole = 'USER' | 'ONTOLOGY_ADMIN' | 'SYSTEM_ADMIN'

export async function VectorTopbar() {
  const supabase = createSupabaseServerClient()

  const user = await getLayoutUser()

  if (!user) {
    return (
      <header className="vector-topbar vector-topbar--anonymous">
        <Link className="vector-topbar__login" href="/login">
          Anmelden
        </Link>
      </header>
    )
  }

  const [
    { data: profile },
    { data: games, error: gamesError },
    { data: appRole },
    crewContext,
    myCrews,
    { data: liveDataset },
  ] = await Promise.all([
    supabase
      .from('profiles')
      .select('nickname')
      .eq('id', user.id)
      .maybeSingle(),

    supabase
      .from('game_accounts')
      .select('id, handle, verification_status, is_primary')
      .eq('user_id', user.id)
      .eq('game_code', 'STAR_CITIZEN')
      .is('revoked_at', null),

    supabase.rpc('get_my_app_role'),
    getCrewContext(user.id),
    getMyCrews(),
    // The active catalog, not a version in the code: it changes without a release of the web.
    supabase
      .from('scmdb_blueprint_datasets')
      .select('version')
      .eq('source', 'SCMDB')
      .eq('channel', 'LIVE')
      .eq('status', 'ACTIVE')
      .maybeSingle(),
  ])

  // Only a crew that is stored as active counts; the fallback crew has no data behind it.
  const activeGroup = crewContext.status === 'active' ? crewContext.activeGroup : null
  // Without a main player several players are only counted, never guessed.
  const shownPlayer = games?.find((game) => game.is_primary) ?? (games?.length === 1 ? games[0] : null)
  const recheck = games?.some((game) => game.verification_status === 'CONFLICT') ?? false
  const playerText = gamesError
    ? 'Nicht geladen'
    : shownPlayer?.handle ?? (games?.length ? `${games.length} Player` : 'Kein Player')
  const playerState = shownPlayer?.handle
    ? shownPlayer.verification_status === 'VERIFIED' ? 'bestätigt' : 'unbestätigt'
    : null
  const dataset = liveDatasetLabel(liveDataset?.version ?? '')
  const datasetText = dataset.gameVersion ? `LIVE · ${dataset.gameVersion}` : 'LIVE'

  const nickname =
    profile?.nickname ??
    'VECTOR Account'

  return (
    <header className="vector-topbar">
      <div className="vector-topbar__context">
        <Link
          href="/account/security"
          className="vector-topbar__control vector-topbar__player"
          title="Dein Spielcharakter. Öffnet Account &amp; Sicherheit."
        >
          <span className="vector-topbar__control-text">
            <span>PLAYER</span>
            <strong>{playerText}</strong>
            {playerState && <span className="vector-topbar__player-state">{playerState}</span>}
          </span>
        </Link>

        <CrewSelector
          key={user.id}
          userId={user.id}
          activeGroupId={activeGroup?.id ?? null}
          failed={crewContext.status === 'error'}
          availableGroups={crewContext.availableGroups}
        />
        <CrewEntry invitations={myCrews ? myCrews.invitations.length : null} />

        <button
          type="button"
          className="vector-topbar__control"
          aria-disabled="true"
          aria-label={`Dataset: ${datasetText.replace(' · ', ', Spielversion ')}. Dataset-Auswahl folgt später.`}
          title={`Aktiver LIVE-Datensatz ${dataset.build} · Dataset-Auswahl (LIVE/PTU) folgt in einer späteren Version`}
        >
          <span className="vector-topbar__control-text">
            <span>DATASET</span>
            <strong className="vector-topbar__live">● {datasetText}</strong>
          </span>
          <span aria-hidden="true">▾</span>
        </button>
        <UnitControl />
      </div>

      {recheck && (
        <Link className="vector-topbar__login" href="/account/security#spielkonten">RSI-Bestätigung prüfen</Link>
      )}

      <HelpCenter key={user.id} userId={user.id} crewStatus={crewContext.status} />

      <AccountDrawer
        nickname={nickname}
        groupName={activeGroup?.name}
        groupRole={activeGroup?.role}
        isAdmin={(appRole as AppRole) === 'SYSTEM_ADMIN'}
        recheckNeeded={recheck}
      />
    </header>
  )
}
