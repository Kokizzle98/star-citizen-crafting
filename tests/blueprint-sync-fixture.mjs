// Fixture for the player-bound blueprint sync (migration 002).
//
// `identityContractFixture` reproduces public.game_accounts as it exists in the
// hosted databases (columns, checks, indexes, one read policy, one grant); that
// table has no repository migration yet. It is used by the PGlite contract
// tests and by the local integration test in tests/integration/blueprint-sync.

import { readFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { createDb } from './blueprint-db-fixture.mjs'

export const syncMigration = await readFile(
  new URL('../database/migrations/blueprints/002_player_blueprint_sync_v1.sql', import.meta.url),
  'utf8',
)

export const syncSwitchMigration = await readFile(
  new URL('../database/migrations/blueprints/003_blueprint_sync_switch_v1.sql', import.meta.url),
  'utf8',
)

export const syncWindowMigration = await readFile(
  new URL('../database/migrations/blueprints/004_blueprint_sync_window_v1.sql', import.meta.url),
  'utf8',
)

export const syncWindowRollback = await readFile(
  new URL('../database/migrations/blueprints/004_blueprint_sync_window_v1.rollback.sql', import.meta.url),
  'utf8',
)

export const syncRollback = await readFile(
  new URL('../database/migrations/blueprints/002_player_blueprint_sync_v1.rollback.sql', import.meta.url),
  'utf8',
)

export const [createPlayerMigration, createPlayerRollback, createPlayerCheck] = await Promise.all(
  ['.sql', '.rollback.sql', '.check.sql'].map(end => readFile(
    new URL(`../database/migrations/blueprints/005_create_player_generated_handle${end}`, import.meta.url), 'utf8')))

export const [publicationMigration, publicationRollback] = await Promise.all(
  ['.sql', '.rollback.sql'].map(end => readFile(
    new URL(`../database/migrations/blueprints/006_live_catalog_publication_v1${end}`, import.meta.url), 'utf8')))

export const [hotfixMigration, hotfixRollback, hotfixCheck] = await Promise.all(
  ['.sql', '.rollback.sql', '.check.sql'].map(end => readFile(
    new URL(`../database/migrations/blueprints/007_live_hotfix_sources_v1${end}`, import.meta.url), 'utf8')))

export const [safeUpdateMigration, safeUpdateRollback, safeUpdateCheck] = await Promise.all(
  ['.sql', '.rollback.sql', '.check.sql'].map(end => readFile(
    new URL(`../database/migrations/blueprints/008_safeupdate_publication_v1${end}`, import.meta.url), 'utf8')))

export const [indexMigration, indexRollback, indexCheck] = await Promise.all(
  ['.sql', '.rollback.sql', '.check.sql'].map(end => readFile(
    new URL(`../database/migrations/blueprints/009_blueprint_index_v1${end}`, import.meta.url), 'utf8')))

export const [contentSessionMigration, contentSessionRollback, contentSessionCheck] = await Promise.all(
  ['.sql', '.rollback.sql', '.check.sql'].map(end => readFile(
    new URL(`../database/migrations/blueprints/010_content_session_v1${end}`, import.meta.url), 'utf8')))

export const [catalogReferenceMigration, catalogReferenceRollback, catalogReferenceCheck] = await Promise.all(
  ['.sql', '.rollback.sql', '.check.sql'].map(end => readFile(
    new URL(`../database/proposals/catalog-reference/catalog_reference_v1${end}`, import.meta.url), 'utf8')))

export const verificationMigration = await readFile(
  new URL('../database/migrations/identity/001_rsi_profile_verification.sql', import.meta.url),
  'utf8',
)

export const identityContractFixture = `
  CREATE SCHEMA private;
  CREATE TABLE public.game_accounts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    game_code text NOT NULL,
    provider_code text,
    provider_subject text,
    external_account_id text,
    handle text NOT NULL CHECK (btrim(handle) <> ''),
    normalized_handle text GENERATED ALWAYS AS (lower(btrim(handle))) STORED,
    display_name text,
    verification_status text NOT NULL DEFAULT 'UNVERIFIED'
      CHECK (verification_status IN ('UNVERIFIED', 'PENDING', 'VERIFIED', 'STALE', 'REVOKED', 'CONFLICT')),
    verification_method text NOT NULL DEFAULT 'NONE' CHECK (verification_method IN
      ('NONE', 'OIDC_CLAIM', 'OAUTH_PROFILE', 'RSI_PROFILE_VERIFICATION', 'MANUAL_ADMIN', 'MIGRATION')),
    is_primary boolean NOT NULL DEFAULT false,
    verified_at timestamptz,
    last_verified_at timestamptz,
    last_synced_at timestamptz,
    stale_after timestamptz,
    revoked_at timestamptz,
    metadata jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((verification_status = 'REVOKED') = (revoked_at IS NOT NULL)),
    CHECK (verification_status NOT IN ('VERIFIED', 'STALE') OR verified_at IS NOT NULL),
    CHECK (provider_subject IS NULL OR provider_code IS NOT NULL)
  );
  CREATE UNIQUE INDEX uq_game_accounts_primary ON public.game_accounts (user_id, game_code)
    WHERE is_primary AND revoked_at IS NULL;
  CREATE INDEX ix_game_accounts_handle ON public.game_accounts (game_code, normalized_handle)
    WHERE revoked_at IS NULL;
  ALTER TABLE public.game_accounts ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public.game_accounts FROM PUBLIC, anon, authenticated, service_role;
  GRANT SELECT ON public.game_accounts TO authenticated;
  CREATE POLICY game_accounts_read_own ON public.game_accounts
    FOR SELECT TO authenticated USING (auth.uid() = user_id);
  ALTER TABLE public.profiles ADD CONSTRAINT profiles_primary_game_account_fkey
    FOREIGN KEY (primary_game_account_id) REFERENCES public.game_accounts(id) ON DELETE SET NULL;
`

// Only for PGlite: the columns of Supabase Auth the migration reads.
export const authSessionFixture = `
  ALTER TABLE auth.users ADD COLUMN banned_until timestamptz;
  CREATE TABLE auth.sessions (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    created_at timestamptz,
    updated_at timestamptz,
    refreshed_at timestamp,
    not_after timestamptz,
    oauth_client_id uuid
  );
`

// Three synthetic blueprints X, Y, Z in one active LIVE dataset.
export const guids = {
  X: 'abcdef01-0000-4000-8000-000000000001',
  Y: 'abcdef01-0000-4000-8000-000000000002',
  Z: 'abcdef01-0000-4000-8000-000000000003',
}
export const liveVersion = '9.9.9-live.1'
/** What an operator does to allow the automatic takeover; here for synthetic data only. */
export const openWindow = `SELECT private.blueprint_window_open((SELECT version FROM public.scmdb_blueprint_datasets
  WHERE channel = 'LIVE' AND status = 'ACTIVE'), now() + interval '1 day', 'synthetic-test') AS status`
/**
 * Waits until the database itself reports this status for the current release.
 * A release begins at the next full millisecond, so for up to one millisecond
 * it is still PENDING, and a pin from that moment never becomes valid. Only the
 * status that comes before the expected one is waited for, and not for long.
 */
export async function releaseIs(sql, expected, limit = 5000) {
  const before = { OPEN: 'PENDING', EXPIRED: 'OPEN' }[expected]
  const deadline = performance.now() + limit
  for (;;) {
    const [{ status }] = await sql(`SELECT private.blueprint_window_status(
      private.blueprint_current_window(), clock_timestamp()) AS status`)
    if (status === expected) return
    if (status !== before || performance.now() > deadline) throw new Error(`release is ${status}, not ${expected}`)
    await new Promise(resolve => setTimeout(resolve, 1))
  }
}
/** Opens the synthetic release and returns once it has begun. */
export async function openRelease(sql) {
  await sql(openWindow)
  await releaseIs(sql, 'OPEN')
}
/**
 * Materials of the synthetic LIVE catalog: two in volume, one in pieces, and one
 * that is used in both ways and therefore has no clear unit.
 */
export const syntheticRecipe = {
  craftTimeSeconds: 1,
  slots: [{
    name: 'Synthetic',
    options: [['RESOURCE', 'Agricium'], ['RESOURCE', 'Beryl'], ['ITEM', 'Hadanite'], ['RESOURCE', 'Twofold'], ['ITEM', 'Twofold']]
      .map(([kind, name]) => ({ kind, name, quantity: 1, minQuality: 0 })),
  }],
}

export const catalogSeed = `
  INSERT INTO public.blueprints (source, source_guid) VALUES
    ${Object.values(guids).map(guid => `('SCMDB', '${guid}')`).join(', ')};
  WITH d AS (
    INSERT INTO public.scmdb_blueprint_datasets (source, channel, version, catalog_source_file, reward_source_file,
      status, blueprint_total, blueprint_valid, blueprint_review_required, reward_total, duplicate_source_rows)
    VALUES ('SCMDB', 'LIVE', '${liveVersion}', 'synthetic', 'synthetic', 'ACTIVE', 3, 3, 0, 0, 0)
    RETURNING id
  )
  INSERT INTO public.scmdb_blueprint_catalog (dataset_id, blueprint_id, source_tag, product_entity_class,
    product_name, gear, recipe, scmdb_is_default, cig_data_error, review_state, issues)
  SELECT d.id, b.id, 'synthetic', 'synthetic', 'Synthetic ' || right(b.source_guid, 1), 'Weapon',
    '${JSON.stringify(syntheticRecipe)}', false, false,
    'VALID', '{}'
  FROM d, public.blueprints b;
`

/** UUIDv7 whose time is `offsetMs` away from now. */
export function uuid7(offsetMs = 0) {
  const bytes = randomBytes(16)
  bytes.writeUIntBE(Date.now() + offsetMs, 0, 6)
  bytes[6] = 0x70 | (bytes[6] & 0x0f)
  bytes[8] = 0x80 | (bytes[8] & 0x3f)
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
}

/** The payload of one automatic acquisition, from LIVE unless another source is named. */
export const acquisition = (pin, target, guid = guids.X, op = uuid7(), source = 'GAME_LOG_LIVE') => ({
  p_contract_version: 1,
  p_operation_id: op,
  p_read_pin: pin,
  p_target_game_account_id: target,
  p_entries: [{
    source_guid: guid,
    recording_provenance: 'WATCHER',
    technical_source: source,
    acquisition_provenance: 'UNKNOWN',
    observed_at_client: null,
  }],
  p_readd_refs: [],
})

const argsOf = params => Object.keys(params).map((name, i) => `${name} => $${i + 1}::jsonb`).join(', ')

/** Database-only driver: the same shape as the HTTP driver of the integration test. */
export const withoutHotfix = [syncMigration, syncSwitchMigration, syncWindowMigration, verificationMigration, createPlayerMigration]
export async function createSyncDriver(migrations = [...withoutHotfix, hotfixMigration]) {
  const db = await createDb()
  await db.exec(authSessionFixture + identityContractFixture)
  for (const migration of migrations) await db.exec(migration)
  await db.exec(catalogSeed)
  const sql = async (text, params) => (await db.query(text, params)).rows
  if (migrations.includes(syncWindowMigration)) await openRelease(sql)
  return {
    db,
    sql,
    async createUser(nickname) {
      const id = crypto.randomUUID()
      await db.query('INSERT INTO auth.users (id) VALUES ($1)', [id])
      await db.query('INSERT INTO public.profiles (id, nickname) VALUES ($1, $2)', [id, nickname])
      return { id }
    },
    async login(user, oauthClientId = null) {
      const sessionId = crypto.randomUUID()
      await db.query(
        'INSERT INTO auth.sessions (id, user_id, created_at, updated_at, oauth_client_id) VALUES ($1, $2, now(), now(), $3)',
        [sessionId, user.id, oauthClientId])
      return { userId: user.id, sessionId }
    },
    /** A desktop session of the same account; `foreign`: of an OAuth client that is not registered here. */
    async desktop(session, { foreign = false } = {}) {
      const user = { id: session.userId }
      if (foreign) return this.login(user, crypto.randomUUID())
      await db.query('INSERT INTO private.blueprint_desktop_client (client_id) VALUES (gen_random_uuid()) ON CONFLICT DO NOTHING')
      return this.login(user, (await db.query('SELECT client_id FROM private.blueprint_desktop_client')).rows[0].client_id)
    },
    async logout(session) {
      await db.query('DELETE FROM auth.sessions WHERE id = $1', [session.sessionId])
    },
    /** Answers `{ data }` or `{ error: { code, hint, details } }`, like PostgREST. */
    async rpc(session, name, params = {}) {
      try {
        const data = await db.transaction(async tx => {
          const claims = session ? { sub: session.userId, session_id: session.sessionId, role: 'authenticated' } : {}
          await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)])
          await tx.exec(`SET LOCAL ROLE ${session ? 'authenticated' : 'anon'}`)
          // The three previous functions take a plain uuid or nothing, all others jsonb.
          const previous = !name.endsWith('_v1')
          const { rows } = await tx.query(
            `SELECT public.${name}(${previous ? Object.keys(params).map((_, i) => `$${i + 1}::uuid`) : argsOf(params)}) AS r`,
            Object.values(params).map(v => previous ? v : JSON.stringify(v)))
          return rows[0].r
        })
        return { data }
      } catch (error) {
        return { error: { code: error.message, hint: error.hint, details: error.detail, sqlstate: error.code } }
      }
    },
    /** Call as the web server; its functions take plain types. */
    async serverRpc(name, params) {
      try {
        const names = Object.keys(params)
        const { rows } = await db.transaction(async tx => {
          await tx.exec('SET LOCAL ROLE service_role')
          return tx.query(`SELECT public.${name}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) AS r`, Object.values(params))
        })
        return { data: rows[0].r }
      } catch (error) {
        return { error: { code: error.message, hint: error.hint, sqlstate: error.code } }
      }
    },
    /** Direct table write as the web server: `match` null inserts, `values` null deletes. */
    async serverWrite(table, match, values) {
      const where = Object.keys(match ?? {}).map(k => `t.${k} = r.${k}`).join(' AND ')
      const record = o => `jsonb_populate_record(NULL::public.${table}, $${o}::jsonb)`
      const [text, params] = !match ? [`INSERT INTO public.${table} SELECT * FROM ${record(1)}`, [values]]
        : !values ? [`DELETE FROM public.${table} t USING ${record(1)} r WHERE ${where}`, [match]]
          : [`UPDATE public.${table} t SET ${Object.keys(values).map(k => `${k} = v.${k}`).join(', ')} FROM ${record(1)} r, ${record(2)} v WHERE ${where}`, [match, values]]
      await db.transaction(async tx => {
        await tx.exec('SET LOCAL ROLE service_role')
        await tx.query(text, params.map(p => JSON.stringify(p)))
      })
    },
    /** Direct table read as the signed-in user. */
    async select(session, table) {
      try {
        const data = await db.transaction(async tx => {
          await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`,
            [JSON.stringify({ sub: session.userId, session_id: session.sessionId })])
          await tx.exec('SET LOCAL ROLE authenticated')
          return (await tx.query(`SELECT * FROM public.${table}`)).rows
        })
        return { data }
      } catch (error) {
        return { error: { sqlstate: error.code } }
      }
    },
    close: () => db.close(),
  }
}
