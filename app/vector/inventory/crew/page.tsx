import { requireUser } from '@/lib/auth/authorization'
import { CrewScope } from '@/components/crews/CrewScope'
import { getCrewInventory } from '@/lib/inventory/inventory-read'
import { playerParam } from '@/lib/inventory/inventory-return-state'
import { getLiveMaterialUnits } from '@/lib/inventory/material-units'
import { InventoryView } from '@/components/inventory/InventoryView'
import { CrewStateHint } from '@/components/help/CrewStateHint'
import { TermHelp } from '@/components/help/TermHelp'
import { InventorySwitch } from '@/components/inventory/InventorySwitch'
import { StockChannel } from '@/components/inventory/StockChannel'

export const metadata = {
  title: 'Crew-Inventar',
}

type Props = { searchParams?: { player?: string | string[] } }

// Crew-Inventar: the shared lots of the active crew, strictly read-only (no
// entry, edit, delete or private switch, not even for own lots). The database
// leaves out private lots; crew name and lots come from the same answer.
export default async function CrewInventoryPage({ searchParams }: Props) {
  await requireUser()
  const [result, metadata] = await Promise.all([getCrewInventory(), getLiveMaterialUnits()])
  const player = playerParam(searchParams?.player)

  return (
    <div className="vector-dashboard" data-crew-data>
      <CrewScope />
      <header className="vector-page-header">
        <div>
          <p className="eyebrow">VECTOR · USABLE ALPHA</p>
          <h1>Crew-Inventar</h1>
          {result.status === 'success' && <p className="vector-page-header__description">
            Crew: <strong>{result.crew.name}</strong>. Alle geteilten Lots ihrer Mitglieder, nur zum Ansehen. Private Lots fehlen hier, auch deine eigenen.
          </p>}
        </div>
      </header>

      <InventorySwitch active="crew" player={player} />
      <StockChannel />

      <TermHelp ids={['lot', 'private', 'crew']} />

      {result.status === 'success' && (
        result.rows.length === 0 ? (
          <p>In dieser Crew gibt es noch keine geteilten Lots. Sobald Mitglieder unter „Mein Inventar“ Lots eintragen, die nicht privat sind, erscheinen sie hier.</p>
        ) : (
          <InventoryView key={result.crew.id} rows={result.rows} units={metadata.units} metadataAvailable={metadata.available}
            page="crew" player={player} locations={null} label="Crew-Inventar" />
        )
      )}
      {result.status === 'no_active_crew' && <CrewStateHint />}
      {result.status === 'player_not_in_crew' && <p role="alert">Keiner deiner Player nimmt an dieser Crew teil. Unter „Meine Crews“ kannst du einen Player hinzufügen. Dein eigenes Inventar bleibt unter „Mein Inventar“ erreichbar.</p>}
      {result.status === 'unauthorized' && <p role="alert">Das Inventar ist gerade nicht verfügbar. Melde dich ab und wieder an oder wähle oben deine Crew neu.</p>}
      {result.status === 'read_error' && <p role="alert">Das Inventar konnte nicht geladen werden. Lade die Seite neu. Das heißt nicht, dass Lots fehlen.</p>}
    </div>
  )
}
