import { requireUser } from '@/lib/auth/authorization'
import { CrewScope } from '@/components/crews/CrewScope'
import { getActiveGroupInventory } from '@/lib/inventory/inventory-read'
import { getLiveMaterialUnits } from '@/lib/inventory/material-units'
import { InventoryView } from '@/components/inventory/InventoryView'
import { CrewStateHint } from '@/components/help/CrewStateHint'
import { TermHelp } from '@/components/help/TermHelp'
import { InventorySwitch } from '@/components/inventory/InventorySwitch'
import { AddInventoryLotForm } from '@/components/inventory/AddInventoryLotForm'
import { getInventoryLocationOptions } from '@/lib/inventory/inventory-form-options'
import { createSupabaseServerClient } from '@/lib/supabase/server'

export const metadata = {
  title: 'Mein Inventar',
}

// Mein Inventar: management page, shows only the signed-in user's own lots.
// The filter is presentation; authorization stays in RLS/RPC (INVENTORY_UX_V1_1 16).
export default async function InventoryPage() {
  const result = await getActiveGroupInventory()
  // Without a login the read fails; send visitors to the login like Blueprints and Fabricator do, not to an error text.
  if (result.status !== 'success') await requireUser()
  const [metadata, locations, auth] = result.status === 'success'
    ? await Promise.all([getLiveMaterialUnits(), getInventoryLocationOptions(), createSupabaseServerClient().auth.getUser()])
    : [null, null, null]
  const currentUserId = auth && !auth.error ? auth.data.user?.id ?? null : null
  const ownRows = result.status === 'success' && currentUserId !== null
    ? result.rows.filter(row => row.owner_user_id === currentUserId)
    : []

  return (
    <div className="vector-dashboard">
      <CrewScope />
      <header className="vector-page-header">
        <div>
          <p className="eyebrow">VECTOR · USABLE ALPHA</p>
          <h1>Mein Inventar</h1>
        </div>
      </header>

      <InventorySwitch active="own" />

      <TermHelp ids={['lot', 'private']} />

      {result.status === 'success' && currentUserId !== null && metadata?.available && locations?.ok &&
        <AddInventoryLotForm units={metadata.units} locations={locations.locations} fallbackLocationId={locations.fallbackLocationId} />}
      {result.status === 'success' && (!metadata?.available || !locations?.ok) &&
        <p role="status">Materialien oder Locations konnten nicht geladen werden. Lot hinzufügen ist gerade nicht verfügbar. Lade die Seite neu.</p>}
      {result.status === 'success' && currentUserId === null && <p role="alert">Dein Konto konnte nicht zugeordnet werden. Lade die Seite neu.</p>}
      {result.status === 'success' && currentUserId !== null && (
        ownRows.length === 0 ? (
          <p>Du hast noch kein Material im Inventar. Lege mit „Lot hinzufügen“ das erste an.</p>
        ) : (
          <InventoryView rows={ownRows} units={metadata?.units ?? {}} metadataAvailable={metadata?.available ?? false}
            currentUserId={currentUserId} locations={locations?.ok ? locations.locations : null} label="Mein Inventar" />
        )
      )}
      {result.status === 'no_active_crew' && <CrewStateHint />}
      {result.status === 'unauthorized' && <p role="alert">Das Inventar ist gerade nicht verfügbar. Melde dich ab und wieder an oder wähle oben deine Crew neu.</p>}
      {result.status === 'read_error' && <p role="alert">Das Inventar konnte nicht geladen werden. Lade die Seite neu. Das heißt nicht, dass Lots fehlen.</p>}
    </div>
  )
}
