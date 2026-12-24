import { functionalFingerprint } from './fabricator-fingerprint'
import { liveFilesFromManifest, prepareFabricatorLiveSource } from './fabricator-live-source'
import { buildFabricatorProductHierarchy, type FabricatorProductHierarchy } from './fabricator-product-family'
import type { FabricatorLiveSource } from './fabricator-types'

// Caches of the prepared LIVE source (Fabricator F1).
//
// Regular source: the two SCMDB documents published with the active catalog.
// They change without a deployment, so the prepared model is kept per
// content_id and only for the newest one. The mirror in the repository is read
// only while the database has no published source; it is immutable for the
// lifetime of one server process. The raw documents are never kept and a failed
// load is not cached.

export type FabricatorPreparedSource = {
  source: FabricatorLiveSource
  hierarchy: FabricatorProductHierarchy
}

/** Reads one file from `data/scmdb/` as text. Injected so the cache stays testable. */
export type ScmdbTextReader = (fileName: string) => Promise<string>

const SAFE_FILE = /^[A-Za-z0-9_.-]+\.json$/

function prepare(manifest: unknown, blueprintDocument: unknown, itemDocument: unknown): FabricatorPreparedSource {
  const source = prepareFabricatorLiveSource(manifest, blueprintDocument, itemDocument)
  const hierarchy = buildFabricatorProductHierarchy(source.blueprints, source.items, {
    fingerprint: (blueprint, item) => functionalFingerprint(source, blueprint, item),
  })
  return { source, hierarchy }
}

export type FabricatorDocuments = { blueprints: unknown; items: unknown }

/** The published documents of one LIVE version; both must carry exactly that version. */
export function prepareFabricatorDocuments(version: string, documents: FabricatorDocuments): FabricatorPreparedSource {
  const files = { crafting_blueprints: `crafting_blueprints-${version}.json`, crafting_items: `crafting_items-${version}.json` }
  return prepare({ channels: { live: { version, files } } }, documents.blueprints, documents.items)
}

/** Keeps the prepared source of the newest content_id; `read` runs once per content. */
export function createFabricatorDocumentCache() {
  let current: { contentId: string; pending: Promise<FabricatorPreparedSource> } | null = null
  return (contentId: string, version: string, read: () => Promise<FabricatorDocuments>): Promise<FabricatorPreparedSource> => {
    if (current?.contentId !== contentId) {
      const entry = { contentId, pending: read().then(documents => prepareFabricatorDocuments(version, documents)) }
      current = entry
      entry.pending.catch(() => {
        if (current === entry) current = null
      })
    }
    return current!.pending
  }
}

export function createFabricatorLiveSourceLoader(readText: ScmdbTextReader): () => Promise<FabricatorPreparedSource> {
  let pending: Promise<FabricatorPreparedSource> | null = null

  const read = async (fileName: string): Promise<unknown> => {
    if (!SAFE_FILE.test(fileName)) throw new Error('FABRICATOR_SOURCE_FILE_NAME_INVALID')
    return JSON.parse(await readText(fileName))
  }

  const load = async (): Promise<FabricatorPreparedSource> => {
    const manifest = await read('latest.json')
    const files = liveFilesFromManifest(manifest)
    const [blueprintDocument, itemDocument] = await Promise.all([read(files.blueprintFile), read(files.itemFile)])
    return prepare(manifest, blueprintDocument, itemDocument)
  }

  return () => {
    if (!pending) {
      pending = load().catch(error => {
        pending = null
        throw error
      })
    }
    return pending
  }
}
