import 'server-only'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { UNASSIGNED, parseAccountState, parseCrewView, selectTarget } from '@/lib/players/player-state'
import { fabricatorOwnership, type FabricatorOwnership } from '@/lib/fabricator/fabricator-ownership'
import {
  BLUEPRINT_READ_PAGE_SIZE,
  BLUEPRINT_UI_CHANNEL,
  BLUEPRINT_UI_SOURCE,
  activeBlueprintDatasetResult,
  blueprintCatalogResult,
  readAllPages,
  type BlueprintCatalogResult,
  type CrewBlueprintResult,
  type OwnBlueprintResult,
} from './blueprint-catalog-result'

// Read boundary of /vector/blueprints. Uses only the signed-in user's session
// (publishable key + cookies); RLS decides what is visible. No admin client and
// no service_role. The recipe column is deliberately not read.

export const BLUEPRINT_CATALOG_COLUMNS =
  'blueprint_id,source_tag,product_name,gear,type,subtype,manufacturer,review_state,issues,scmdb_suggested_name'

export type BlueprintPageData = {
  catalog: BlueprintCatalogResult
  own: OwnBlueprintResult
  crew: CrewBlueprintResult
}

const unavailable: BlueprintPageData = {
  catalog: { status: 'read_error' },
  own: { status: 'read_error' },
  crew: { status: 'read_error' },
}

type Supabase = ReturnType<typeof createSupabaseServerClient>

async function readOwn(supabase: Supabase, requestedPlayer: unknown): Promise<OwnBlueprintResult> {
  const { data, error } = await supabase.rpc('get_blueprint_state_v1', { p_contract_version: 1 })
  const account = error ? null : parseAccountState(data)
  if (!account) return { status: 'read_error' }
  const unassigned = account.entries.filter((entry) => entry.target === UNASSIGNED && entry.state === 'OWNED')
  const target = selectTarget(account.players, requestedPlayer, unassigned.length > 0)
  return {
    status: 'success',
    revision: account.revision,
    players: account.players.filter((player) => player.active).map(({ id, handle, verified }) => ({ id, handle, verified })),
    target,
    unassigned: unassigned.length,
    // Only the assignment preview needs the other targets.
    recordedByPlayer: target === UNASSIGNED ? Object.fromEntries(
      account.players.filter((player) => player.active).map((player) => [player.id,
        account.entries.filter((entry) => entry.target === player.id).map((entry) => entry.blueprintId)])) : {},
    states: Object.fromEntries(
      account.entries.filter((entry) => entry.target === target).map((entry) => [entry.blueprintId, entry.state])),
  }
}

async function readCrew(
  supabase: Supabase, own: OwnBlueprintResult, datasetVersion: string,
): Promise<CrewBlueprintResult> {
  if (own.status !== 'success') return { status: 'read_error' }
  if (own.target === null || own.target === UNASSIGNED) return { status: 'no_player' }
  // RLS returns only the caller's own settings row.
  const settings = await supabase.from('user_settings').select('active_group_id').maybeSingle()
  if (settings.error) return { status: 'read_error' }
  const groupId = settings.data?.active_group_id
  if (!groupId) return { status: 'no_active_crew' }

  const [group, view] = await Promise.all([
    supabase.from('groups').select('name').eq('id', groupId).is('archived_at', null).maybeSingle(),
    supabase.rpc('get_crew_blueprint_view_v1', {
      p_contract_version: 1, p_group_id: groupId, p_game_account_id: own.target,
    }),
  ])
  if (group.error) return { status: 'read_error' }
  if (!group.data) return { status: 'no_active_crew' }
  const crewName = String(group.data.name)
  if (view.error?.message === 'CREW_ACCESS_DENIED') return { status: 'not_joined', crewName, groupId }
  const known = view.error ? null : parseCrewView(view.data, datasetVersion)
  return known
    ? { status: 'success', crewName, groupId, crewOwners: known.holders, complete: known.complete }
    : { status: 'read_error' }
}

async function readActiveDataset(supabase: Supabase) {
  const { data, error } = await supabase
    .from('scmdb_blueprint_datasets')
    .select('id,source,channel,version,status,blueprint_total')
    .eq('source', BLUEPRINT_UI_SOURCE)
    .eq('channel', BLUEPRINT_UI_CHANNEL)
    .eq('status', 'ACTIVE')
  return activeBlueprintDatasetResult(data, error)
}

/** Only who has which blueprint, by its tag, for the Fabricator. */
export async function getFabricatorOwnership(requestedPlayer: unknown): Promise<FabricatorOwnership> {
  try {
    const supabase = createSupabaseServerClient()
    const active = await readActiveDataset(supabase)
    if (active.status !== 'success') return { status: 'read_error' }
    const { dataset } = active
    const [pages, own] = await Promise.all([
      readAllPages(
        (from, to) => supabase
          .from('scmdb_blueprint_catalog')
          .select('blueprint_id,source_tag')
          .eq('dataset_id', dataset.id)
          .order('blueprint_id', { ascending: true })
          .range(from, to),
        BLUEPRINT_READ_PAGE_SIZE,
        Math.ceil(dataset.blueprintTotal / BLUEPRINT_READ_PAGE_SIZE) + 1,
      ),
      readOwn(supabase, requestedPlayer),
    ])
    if (!pages.ok) return { status: 'read_error' }
    return fabricatorOwnership(pages.rows as { blueprint_id: string; source_tag: string }[], own, await readCrew(supabase, own, dataset.version))
  } catch {
    return { status: 'read_error' }
  }
}

export async function getBlueprintPageData(requestedPlayer?: unknown): Promise<BlueprintPageData> {
  try {
    const supabase = createSupabaseServerClient()

    const datasetResult = await readActiveDataset(supabase)
    if (datasetResult.status !== 'success') {
      return { ...unavailable, catalog: datasetResult }
    }
    const { dataset } = datasetResult

    const [catalogPages, { own, crew }] = await Promise.all([
      readAllPages(
        (from, to) => supabase
          .from('scmdb_blueprint_catalog')
          .select(BLUEPRINT_CATALOG_COLUMNS)
          .eq('dataset_id', dataset.id)
          .order('blueprint_id', { ascending: true })
          .range(from, to),
        BLUEPRINT_READ_PAGE_SIZE,
        Math.ceil(dataset.blueprintTotal / BLUEPRINT_READ_PAGE_SIZE) + 1,
      ),
      readOwn(supabase, requestedPlayer).then(async (own) => ({
        own, crew: await readCrew(supabase, own, dataset.version),
      })),
    ])

    return {
      catalog: catalogPages.ok ? blueprintCatalogResult(dataset, catalogPages.rows) : { status: 'read_error' },
      own,
      crew,
    }
  } catch {
    return unavailable
  }
}
