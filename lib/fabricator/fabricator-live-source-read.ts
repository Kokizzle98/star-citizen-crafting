import 'server-only'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { guardFabricatorDataset, type FabricatorDatasetGuardResult } from './fabricator-dataset-guard'
import { createFabricatorDocumentCache, createFabricatorLiveSourceLoader, type FabricatorPreparedSource } from './fabricator-live-source-cache'

// Server read boundary of the Fabricator foundation (F1, owner decision D3 = A).
//
// Reads the SCMDB documents published together with the ACTIVE LIVE blueprint
// dataset. Without published documents it reads the mirror in data/scmdb. Both
// are accepted only when version and total equal the ACTIVE dataset. The
// database read uses the signed-in user's session; RLS decides. No admin
// client, no service_role, no write of any kind.

const SCMDB_DIRECTORY = path.join(process.cwd(), 'data', 'scmdb')

const preparedDocuments = createFabricatorDocumentCache()
const loadMirror = createFabricatorLiveSourceLoader(
  fileName => readFile(path.join(SCMDB_DIRECTORY, fileName), 'utf8'),
)

export type FabricatorSourceResult =
  | ({ status: 'ready'; datasetId: string } & FabricatorPreparedSource)
  | { status: 'guard_failed'; guard: Exclude<FabricatorDatasetGuardResult, { status: 'MATCH' }> }
  | { status: 'read_error' }

// Before migration blueprints/006 the table does not exist; that is the case
// "no published source", every other error is a failed read.
const NO_TABLE = new Set(['42P01', 'PGRST205'])

export async function getFabricatorLiveSource(): Promise<FabricatorSourceResult> {
  try {
    const supabase = createSupabaseServerClient()
    const { data, error } = await supabase
      .from('scmdb_blueprint_datasets')
      .select('id,source,channel,version,status,blueprint_total')
      .eq('source', 'SCMDB')
      .eq('channel', 'LIVE')
      .eq('status', 'ACTIVE')
    if (error) return { status: 'read_error' }

    let prepared: FabricatorPreparedSource | null = null
    if (data.length === 1) {
      const { id, version } = data[0]
      const published = await supabase
        .from('scmdb_fabricator_sources').select('content_id').eq('dataset_id', id).maybeSingle()
      if (published.error && !NO_TABLE.has(published.error.code)) return { status: 'read_error' }
      const contentId: string | undefined = published.data?.content_id
      if (contentId) {
        prepared = await preparedDocuments(contentId, version, async () => {
          const documents = await supabase
            .from('scmdb_fabricator_sources').select('blueprint_document,item_document').eq('content_id', contentId).single()
          if (documents.error) throw new Error(`Fabricator source not readable: ${documents.error.code}`)
          return { blueprints: documents.data.blueprint_document, items: documents.data.item_document }
        })
      }
    }
    prepared ??= await loadMirror()

    const guard = guardFabricatorDataset(
      { channel: prepared.source.channel, version: prepared.source.version, blueprintTotal: prepared.source.blueprints.length },
      data,
    )
    if (guard.status !== 'MATCH') return { status: 'guard_failed', guard }
    return { status: 'ready', datasetId: guard.datasetId, ...prepared }
  } catch (error) {
    console.error('Fabricator LIVE source unavailable', error)
    return { status: 'read_error' }
  }
}
