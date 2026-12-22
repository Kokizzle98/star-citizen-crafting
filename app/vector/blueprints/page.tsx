import { requireUser } from '@/lib/auth/authorization'
import { CrewScope } from '@/components/crews/CrewScope'
import { getBlueprintPageData } from '@/lib/blueprints/blueprint-catalog-read'
import { BLUEPRINT_OWN_READ_ERROR } from '@/lib/blueprints/blueprint-messages'
import { playerErrorText } from '@/lib/players/player-state'
import { BlueprintPlayerBar } from '@/components/blueprints/BlueprintPlayerBar'
import { BlueprintCatalogView } from '@/components/blueprints/BlueprintCatalogView'

export const metadata = {
  title: 'Blueprints',
}

type Props = { searchParams?: { player?: string | string[]; fehler?: string | string[] } }

export default async function BlueprintsPage({ searchParams }: Props) {
  const { user } = await requireUser()
  // Server time before the reads start; the view uses it to tell newer
  // confirmed ownership changes apart from this snapshot (PR4-OD-01).
  const loadedAt = Date.now()
  const { catalog, own, crew } = await getBlueprintPageData(searchParams?.player)
  const failure = playerErrorText(searchParams?.fehler)

  return (
    <div className="vector-dashboard">
      <CrewScope />
      <header className="vector-page-header">
        <div>
          <p className="eyebrow blueprint-eyebrow">
            VECTOR · USABLE ALPHA{catalog.status === 'success' ? ` · LIVE ${catalog.dataset.version}` : ''}
          </p>
          <h1>Blueprints</h1>
          <p className="vector-page-header__description">
            LIVE Blueprint-Katalog. Jeder Player hat seinen eigenen Bestand. Ohne Eintrag ist der Besitz
            nicht bekannt.
          </p>
        </div>
      </header>

      {failure && <p role="alert" className="blueprint-notice blueprint-notice--error">{failure}</p>}
      {catalog.status === 'success' && own.status === 'read_error' && (
        <p role="alert" className="blueprint-notice blueprint-notice--error">{BLUEPRINT_OWN_READ_ERROR}</p>
      )}
      {own.status === 'success' && <BlueprintPlayerBar own={own} crew={crew} currentUserId={user.id} loadedAt={loadedAt} />}

      {catalog.status === 'success' && (
        <div data-crew-data><BlueprintCatalogView
          key={own.status === 'success' ? `${own.target}:${own.revision}` : null}
          rows={catalog.rows}
          own={own.status === 'success' && own.target !== null
            ? { target: own.target, states: own.states, revision: own.revision } : null}
          crew={crew}
          currentUserId={user.id}
          loadedAt={loadedAt}
        /></div>
      )}
      {catalog.status === 'no_active_dataset' && <p role="status">Es ist kein aktiver LIVE Blueprint-Katalog verfügbar.</p>}
      {catalog.status === 'read_error' && <p role="alert">Der Blueprint-Katalog konnte nicht geladen werden.</p>}
    </div>
  )
}
