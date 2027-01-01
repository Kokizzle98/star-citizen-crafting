import { requireUser } from '@/lib/auth/authorization'
import { CrewScope } from '@/components/crews/CrewScope'
import { getFabricatorWorkspaceData } from '@/lib/fabricator/fabricator-workspace-read'
import { getFabricatorOwnership } from '@/lib/blueprints/blueprint-catalog-read'
import { getPlayerView } from '@/lib/players/player-view-read'
import { CrewAccessHint } from '@/components/players/CrewAccessHint'
import { PlayerScope } from '@/components/players/PlayerScope'
import { TermHelp } from '@/components/help/TermHelp'
import { FabricatorWorkspace } from '@/components/fabricator/FabricatorWorkspace'

export const metadata = {
  title: 'Fabricator',
}

const GUARD_MESSAGES: Record<string, string> = {
  VERSION_MISMATCH: 'Die Fabricator-Daten passen nicht zum aktiven LIVE Blueprint-Katalog.',
  BLUEPRINT_TOTAL_MISMATCH: 'Die Fabricator-Daten passen nicht zum aktiven LIVE Blueprint-Katalog.',
  CHANNEL_MISMATCH: 'Der aktive Blueprint-Katalog ist kein LIVE-Katalog.',
  DATASET_UNAVAILABLE: 'Es ist kein aktiver LIVE Blueprint-Katalog verfügbar.',
  DATASET_AMBIGUOUS: 'Der aktive LIVE Blueprint-Katalog ist nicht eindeutig.',
}

type Props = { searchParams?: Promise<{ player?: string | string[]; blueprint?: string | string[] }> }

export default async function FabricatorPage({ searchParams: query }: Props) {
  const searchParams = await query
  await requireUser()
  const own = await getPlayerView(searchParams?.player)
  const [data, ownership] = await Promise.all([getFabricatorWorkspaceData(searchParams?.blueprint), getFabricatorOwnership(own?.view?.id ?? null)])

  return (
    <div className="vector-dashboard fabricator-page" data-crew-data>
      <CrewScope />
      <PlayerScope player={own ? own.view?.id ?? null : undefined} />
      <header className="vector-page-header">
        <div>
          <p className="eyebrow">VECTOR · USABLE ALPHA{data.status === 'ready' ? ` · LIVE ${data.catalog.version}` : ''}</p>
          <h1>Fabricator</h1>
          <p className="vector-page-header__description">
            Produkt wählen, Rezept prüfen und mit dem Materialbestand deiner aktiven Crew vergleichen.
            Der Fabricator verändert, reserviert oder verbraucht keine Lots.
          </p>
        </div>
      </header>

      <TermHelp ids={['craftable', 'usable', 'quality']} />

      {own?.view && ownership.status === 'success' && ownership.crew.status === 'not_joined' &&
        <CrewAccessHint view={own.view} players={own.players} path="/vector/fabricator" />}

      {data.status === 'ready' && <FabricatorWorkspace catalog={data.catalog} crew={data.crew} ownership={ownership} linked={data.linked} />}
      {data.status === 'guard_failed' && (
        <p role="alert" className="fabricator-notice fabricator-notice--error">
          Fabricator nicht verfügbar: {GUARD_MESSAGES[data.guard.status] ?? 'Der LIVE-Datensatz konnte nicht bestätigt werden.'}
          {' '}Es wird kein anderer Datensatz ersatzweise verwendet.
        </p>
      )}
      {data.status === 'read_error' && (
        <p role="alert" className="fabricator-notice fabricator-notice--error">Der Fabricator konnte nicht geladen werden.</p>
      )}
    </div>
  )
}
