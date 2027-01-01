import Link from 'next/link'
import { requireUser } from '@/lib/auth/authorization'
import { PlayerScope } from '@/components/players/PlayerScope'
import { AddInventoryLotForm } from '@/components/inventory/AddInventoryLotForm'
import { AssignInventoryLots } from '@/components/inventory/AssignInventoryLots'
import { InventorySwitch } from '@/components/inventory/InventorySwitch'
import { StockChannel } from '@/components/inventory/StockChannel'
import { InventoryView } from '@/components/inventory/InventoryView'
import { TermHelp } from '@/components/help/TermHelp'
import { getInventoryLocationOptions } from '@/lib/inventory/inventory-form-options'
import { getShownInventory } from '@/lib/inventory/inventory-read'
import { getLiveMaterialUnits } from '@/lib/inventory/material-units'
import { confirmationText } from '@/lib/players/player-state'
import { requestedPlayer } from '@/lib/players/player-view-read'

export const metadata = {
  title: 'Mein Inventar',
}

type Props = { searchParams?: Promise<{ player?: string | string[]; from?: string | string[] }> }

// Mein Inventar: the stock of one own player. Needs no crew, no main player and
// no RSI confirmation. The header chooses the player for all pages; an address
// may name another own one. None is ever guessed. Authorization stays in the database functions.
export default async function InventoryPage({ searchParams: query }: Props) {
  const searchParams = await query
  await requireUser()
  const [result, metadata, locations] = await Promise.all([
    requestedPlayer(searchParams?.player).then(getShownInventory), getLiveMaterialUnits(), getInventoryLocationOptions(),
  ])
  const own = result.status === 'success' ? result : null
  const player = own?.player ?? null
  // With a single player the address stays short. Opened through the edit symbol of
  // Crew-Inventar, the way back leads to the player the person had chosen.
  const named = own && own.players.length > 1 && searchParams?.from !== 'crew' ? player?.id ?? null : null

  return (
    <div className="vector-dashboard">
      <header className="vector-page-header">
        <div>
          <p className="eyebrow">VECTOR · USABLE ALPHA</p>
          <h1>Mein Inventar</h1>
        </div>
      </header>

      <PlayerScope player={own ? player?.id ?? null : undefined} />
      <InventorySwitch active="own" player={named} />
      <StockChannel />

      <TermHelp ids={['player', 'lot', 'private']} />

      {own && (
        <section className="inventory-player" aria-label="Player" data-crew-data>
          {own.players.length === 0 && (
            <p>Du hast noch keinen Player angelegt. Jedes Inventar gehört zu einem Player, erkennbar am RSI-Handle. Eine Bestätigung oder Crew brauchst du nicht.{' '}
              <Link href="/account/security#spielkonten">Player anlegen</Link></p>
          )}
          {player && <p>Player: <strong>{player.handle}</strong> ({confirmationText(player.verified)})</p>}
          {own.players.length > 1 && !player && <p role="status">Wähle oben deinen Player. Danach siehst du hier sein Inventar.</p>}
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
