import Link from 'next/link'
import { requireUser } from '@/lib/auth/authorization'
import { PlayerChoice } from '@/components/blueprints/PlayerChoice'
import { AddInventoryLotForm } from '@/components/inventory/AddInventoryLotForm'
import { AssignInventoryLots } from '@/components/inventory/AssignInventoryLots'
import { InventorySwitch } from '@/components/inventory/InventorySwitch'
import { StockChannel } from '@/components/inventory/StockChannel'
import { InventoryView } from '@/components/inventory/InventoryView'
import { TermHelp } from '@/components/help/TermHelp'
import { getInventoryLocationOptions } from '@/lib/inventory/inventory-form-options'
import { getOwnInventory } from '@/lib/inventory/inventory-read'
import { playerParam } from '@/lib/inventory/inventory-return-state'
import { getLiveMaterialUnits } from '@/lib/inventory/material-units'
import { confirmationText } from '@/lib/players/player-state'

export const metadata = {
  title: 'Mein Inventar',
}

type Props = { searchParams?: { player?: string | string[] } }

// Mein Inventar: the stock of one own player. Needs no crew, no main player and
// no RSI confirmation. With several players the address names the chosen one;
// none is ever preselected. Authorization stays in the database functions.
export default async function InventoryPage({ searchParams }: Props) {
  await requireUser()
  const [result, metadata, locations] = await Promise.all([
    getOwnInventory(playerParam(searchParams?.player)), getLiveMaterialUnits(), getInventoryLocationOptions(),
  ])
  const own = result.status === 'success' ? result : null
  const player = own?.player ?? null
  // With a single player the address stays short.
  const named = own && own.players.length > 1 ? player?.id ?? null : null

  return (
    <div className="vector-dashboard">
      <header className="vector-page-header">
        <div>
          <p className="eyebrow">VECTOR · USABLE ALPHA</p>
          <h1>Mein Inventar</h1>
        </div>
      </header>

      <InventorySwitch active="own" player={named} />
      <StockChannel />

      <TermHelp ids={['player', 'lot', 'private']} />

      {own && (
        <section className="inventory-player" aria-label="Player">
          {own.players.length === 0 && (
            <p>Du hast noch keinen Player angelegt. Jedes Inventar gehört zu einem Player, erkennbar am RSI-Handle. Eine Bestätigung oder Crew brauchst du nicht.{' '}
              <Link href="/account/security#spielkonten">Player anlegen</Link></p>
          )}
          {own.players.length === 1 && <p>Player: <strong>{own.players[0].handle}</strong> ({confirmationText(own.players[0].verified)})</p>}
          {own.players.length > 1 && <PlayerChoice path="/vector/inventory" players={own.players} selected={player?.id ?? null} />}
          {own.players.length > 1 && !player && <p role="status">Wähle zuerst den Player, dessen Inventar du sehen möchtest.</p>}
          {!player && own.unassigned.length > 0 && (
            <p role="status">Es gibt {own.unassigned.length === 1 ? 'ein Lot, das' : `${own.unassigned.length} Lots, die`} noch keinem Player zugeordnet {own.unassigned.length === 1 ? 'ist' : 'sind'}. Nur du kannst {own.unassigned.length === 1 ? 'es' : 'sie'} sehen. {own.players.length > 0 ? 'Wähle' : 'Lege'} zuerst einen Player {own.players.length > 0 ? 'aus' : 'an'}, dann kannst du {own.unassigned.length === 1 ? 'es' : 'sie'} zuordnen.</p>
          )}
          {own.removedPlayerLots > 0 && (
            <p role="status">{own.removedPlayerLots === 1 ? 'Ein Lot gehört' : `${own.removedPlayerLots} Lots gehören`} zu einem Player, den du entfernt hast. Niemand sieht {own.removedPlayerLots === 1 ? 'es' : 'sie'}, und VECTOR verschiebt nichts von selbst.</p>
          )}
        </section>
      )}

      {own && player && (
        <div data-crew-data key={player.id}>
          {metadata.available && locations.ok
            ? <AddInventoryLotForm player={player} units={metadata.units} locations={locations.locations} fallbackLocationId={locations.fallbackLocationId} />
            : <p role="status">Materialien oder Lagerorte konnten nicht geladen werden. Lot hinzufügen ist gerade nicht verfügbar. Lade die Seite neu.</p>}
          <AssignInventoryLots rows={own.unassigned} player={player} units={metadata.units} />
          {own.rows.length === 0
            ? <p>{player.handle} hat noch kein Material im Inventar. Lege mit „Lot hinzufügen“ das erste an.</p>
            : <InventoryView rows={own.rows} units={metadata.units} metadataAvailable={metadata.available}
                page="own" player={named} locations={locations.ok ? locations.locations : null} label="Mein Inventar" />}
        </div>
      )}
      {result.status === 'player_not_allowed' && <p role="alert">Dieser Player gehört nicht zu deinem Konto oder wurde entfernt. <Link href="/vector/inventory">Mein Inventar neu öffnen</Link></p>}
      {result.status === 'unauthorized' && <p role="alert">Das Inventar ist gerade nicht verfügbar. Melde dich ab und wieder an.</p>}
      {result.status === 'read_error' && <p role="alert">Das Inventar konnte nicht geladen werden. Lade die Seite neu. Das heißt nicht, dass Lots fehlen.</p>}
    </div>
  )
}
