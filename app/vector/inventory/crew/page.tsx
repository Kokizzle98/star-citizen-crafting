import { requireUser } from '@/lib/auth/authorization'
import { CrewScope } from '@/components/crews/CrewScope'
import { getActiveGroupInventory } from '@/lib/inventory/inventory-read'
import { getLiveMaterialUnits } from '@/lib/inventory/material-units'
import { InventoryView } from '@/components/inventory/InventoryView'
import { CrewStateHint } from '@/components/help/CrewStateHint'
import { TermHelp } from '@/components/help/TermHelp'
import { InventorySwitch } from '@/components/inventory/InventorySwitch'
import { createSupabaseServerClient } from '@/lib/supabase/server'

export const metadata = {
  title: 'Crew-Inventar',
}

// Crew-Inventar: overview of all lots of the active crew, strictly read-only.
// No Quick Add, no edit, no delete (not even for own lots). Authorization stays
// in RLS/RPC; this separation is presentation only (INVENTORY_UX_V1_1 3, 16).
export default async function CrewInventoryPage() {
  const result = await getActiveGroupInventory()
  // Without a login the read fails; send visitors to the login like Blueprints and Fabricator do, not to an error text.
  if (result.status !== 'success') await requireUser()
  const [metadata, auth] = result.status === 'success'
    ? await Promise.all([getLiveMaterialUnits(), createSupabaseServerClient().auth.getUser()])
    : [null, null]
  const viewerUserId = auth && !auth.error ? auth.data.user?.id ?? null : null

  return (
    <div className="vector-dashboard" data-crew-data>
      <CrewScope />
      <header className="vector-page-header">
        <div>
          <p className="eyebrow">VECTOR · USABLE ALPHA</p>
          <h1>Crew-Inventar</h1>
        </div>
      </header>

      <InventorySwitch active="crew" />

      <TermHelp ids={['lot', 'private', 'crew']} />

      {result.status === 'success' && (
        result.rows.length === 0 ? (
          <p>Für diese Crew ist noch kein Inventar vorhanden. Sobald Crew-Mitglieder unter „Mein Inventar“ Lots hinzufügen, erscheinen sie hier.</p>
        ) : (
          <InventoryView rows={result.rows} units={metadata?.units ?? {}} metadataAvailable={metadata?.available ?? false}
            currentUserId={null} crewViewerUserId={viewerUserId} locations={null} label="Crew-Inventar" />
        )
      )}
      {result.status === 'no_active_crew' && <CrewStateHint />}
      {result.status === 'unauthorized' && <p role="alert">Das Inventar ist gerade nicht verfügbar. Melde dich ab und wieder an oder wähle oben deine Crew neu.</p>}
      {result.status === 'read_error' && <p role="alert">Das Inventar konnte nicht geladen werden. Lade die Seite neu. Das heißt nicht, dass Lots fehlen.</p>}
    </div>
  )
}
