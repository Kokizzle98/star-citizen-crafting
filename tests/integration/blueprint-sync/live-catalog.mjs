// Puts the LIVE catalog of the repository mirror into the local stack, through
// the same function the hosted sync uses. Needed by the Fabricator page, which
// opens only when the database catalog and the mirror match. A new dataset has no
// release, so a synthetic one is opened for the local stack.

import assert from 'node:assert/strict'
import { openRelease } from '../../blueprint-sync-fixture.mjs'
import { buildPinnedLivePayload } from '../../../scripts/sync-scmdb-blueprint-catalog.mjs'

export async function loadLiveCatalog(stack, admin) {
  assert.match(stack.url, /^http:\/\/127\.0\.0\.1:\d+$/, 'only the local stack')
  const { payload } = await buildPinnedLivePayload()
  const { error } = await admin.rpc('sync_scmdb_blueprint_catalog', payload)
  assert.equal(error, null, error?.message)
  await openRelease(stack.sql)
  const [{ n }] = await stack.sql(`SELECT blueprint_total AS n FROM public.scmdb_blueprint_datasets
    WHERE channel = 'LIVE' AND status = 'ACTIVE'`)
  return n
}
