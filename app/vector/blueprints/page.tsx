import { requireUser } from '@/lib/auth/authorization'
import { CrewScope } from '@/components/crews/CrewScope'
import { getBlueprintPageData } from '@/lib/blueprints/blueprint-catalog-read'
import { BLUEPRINT_OWN_READ_ERROR } from '@/lib/blueprints/blueprint-messages'
import { UNASSIGNED, playerErrorText } from '@/lib/players/player-state'
import { blueprintDisplayName } from '@/lib/blueprints/blueprint-search-filter-sort'
import { requestedPlayer } from '@/lib/players/player-view-read'
import { uuid7 } from '@/lib/uuid7'
import { PlayerScope } from '@/components/players/PlayerScope'
import { BlueprintPlayerBar } from '@/components/blueprints/BlueprintPlayerBar'
import { UnassignedBlueprints } from '@/components/blueprints/UnassignedBlueprints'
import { BlueprintCatalogView } from '@/components/blueprints/BlueprintCatalogView'

export const metadata = {
  title: 'Blueprints',
}

type Param = string | string[]
type Props = { searchParams?: Promise<{ player?: Param; fehler?: Param; zugeordnet?: Param; offen?: Param }> }

const count = (value: Param | undefined) => typeof value === 'string' && /^\d{1,4}$/.test(value) ? Number(value) : null

export default async function BlueprintsPage({ searchParams: query }: Props) {
  const searchParams = await query
  const { user } = await requireUser()
  // Server time before the reads start; the view uses it to tell newer
  // confirmed ownership changes apart from this snapshot (PR4-OD-01).
  const loadedAt = Date.now()
  const wanted = await requestedPlayer(searchParams?.player)
  const { catalog, own, crew } = await getBlueprintPageData(wanted.id)
  const foreign = !wanted.remembered && own.status === 'success' && own.target !== wanted.id && own.target === null
  const failure = foreign ? playerErrorText('LINK_NOT_ALLOWED') : playerErrorText(searchParams?.fehler)

  const assigned = count(searchParams?.zugeordnet)
  const left = count(searchParams?.offen)
  const names = new Map(catalog.status === 'success' ? catalog.rows.map((row) => [row.blueprint_id, blueprintDisplayName(row)]) : [])

  return (
    <div className="vector-dashboard">
      <CrewScope />
      <PlayerScope player={own.status === 'success' && !foreign && own.target !== UNASSIGNED ? own.target : undefined} />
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
      {!failure && assigned !== null && (
        <p role="status" className="blueprint-notice">
          {assigned === 1 ? '1 Blueprint wurde zugeordnet.' : `${assigned} Blueprints wurden zugeordnet.`}
          {left ? ` ${left} nicht: Der Player hat dafür schon einen Eintrag, oder der Blueprint war nicht mehr offen.` : ''}
        </p>
      )}
      {catalog.status === 'success' && own.status === 'read_error' && (
        <p role="alert" className="blueprint-notice blueprint-notice--error">{BLUEPRINT_OWN_READ_ERROR}</p>
      )}
      {own.status === 'success' && !foreign && <BlueprintPlayerBar own={own} crew={crew} currentUserId={user.id} loadedAt={loadedAt} />}

      {catalog.status === 'success' && own.status === 'success' && own.target === UNASSIGNED &&
        own.players.length > 0 && own.unassigned > 0 && (
        <UnassignedBlueprints
          key={own.revision}
          entries={Object.entries(own.states).filter(([, state]) => state === 'OWNED')
            .map(([id]) => ({ id, name: names.get(id) ?? `Nicht im aktuellen Katalog (${id})` }))}
          players={own.players.map(({ id, handle }) => ({ id, handle, recorded: own.recordedByPlayer[id] ?? [] }))}
          operation={uuid7()}
          revision={own.revision}
        />
      )}

      {catalog.status === 'success' && (
        <div data-crew-data><BlueprintCatalogView
          key={own.status === 'success' ? `${own.target}:${own.revision}` : null}
          rows={catalog.rows}
          own={own.status === 'success' && own.target !== null
            ? { target: own.target, states: own.states, revision: own.revision,
              // Next to players, "Nicht zugeordnet" only holds what is already there.
              addable: own.target !== UNASSIGNED || own.players.length === 0 } : null}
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
