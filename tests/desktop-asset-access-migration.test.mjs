// Contract and behaviour tests for database/migrations/desktop/001_desktop_asset_access.sql
// (ASSET_FREIGABE v1: desktop approval, device tokens, link codes, limits, access log).
//
// The fixture reproduces only what the migration depends on: the Supabase roles, auth.users,
// auth.uid(), public.profiles, public.user_app_roles and public.is_current_user_admin().
// Default privileges are deliberately wide so that the migration's explicit REVOKE/GRANT decide.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

const sql = await readFile(
  new URL('../database/migrations/desktop/001_desktop_asset_access.sql', import.meta.url),
  'utf8',
)
const code = sql.replace(/^--.*$/gm, '').replace(/--[^\n]*/g, '')

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const h = value => createHash('sha256').update(value).digest('hex')

const ADMIN = uuid(1)
const FRIEND = uuid(2)
const STRANGER = uuid(3)

const fixture = `
  CREATE ROLE anon NOLOGIN;
  CREATE ROLE authenticated NOLOGIN;
  CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE SCHEMA auth;
  CREATE TABLE auth.users (id uuid PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now());
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
  $$;
  GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
  GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
  CREATE TABLE public.profiles (
    id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    nickname text NOT NULL
  );
  CREATE TABLE public.user_app_roles (
    user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    role text NOT NULL DEFAULT 'USER'
  );
  CREATE FUNCTION public.is_current_user_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = '' AS $$
    SELECT coalesce((SELECT r.role = 'SYSTEM_ADMIN' FROM public.user_app_roles r WHERE r.user_id = auth.uid()), false)
  $$;
  GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
  INSERT INTO auth.users (id) VALUES ('${ADMIN}'), ('${FRIEND}'), ('${STRANGER}');
  INSERT INTO public.profiles VALUES ('${ADMIN}', 'Kommandant'), ('${FRIEND}', 'Freund');
  INSERT INTO public.user_app_roles VALUES ('${ADMIN}', 'SYSTEM_ADMIN');
`

async function freshDb() {
  const db = new PGlite()
  await db.exec(fixture)
  await db.exec(sql)
  return db
}

// Runs one statement as an application role, optionally as a signed-in user.
async function as(db, role, userId, query, params = []) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [userId ? JSON.stringify({ sub: userId }) : ''])
  await db.exec(`SET ROLE ${role}`)
  try {
    return await db.query(query, params)
  } finally {
    await db.exec('RESET ROLE')
  }
}

const one = async (...args) => (await as(...args)).rows[0]

async function linkDevice(db, user, n = 1) {
  const state = `state-${user}-${n}`
  const codeValue = `code-${user}-${n}`
  const token = `token-${user}-${n}`
  const created = await one(db, 'authenticated', user,
    'SELECT public.desktop_link_create($1, $2, $3) AS r', [h(state), h(codeValue), `PC ${n}`])
  const redeemed = await one(db, 'service_role', null,
    'SELECT public.desktop_link_redeem_server($1, $2, $3, $4, $5, $6) AS r',
    [h(codeValue), h(state), h(token), 'ignored', '1.0.0', h(`client-${n}`)])
  return { created: created.r, redeemed: redeemed.r, token }
}

const check = async (db, token, action = 'desktop-status', assetId = null, bytes = null) =>
  (await one(db, 'service_role', null, 'SELECT public.desktop_device_check_server($1, $2, $3, $4) AS r',
    [h(token), action, assetId, bytes])).r

// --- static contract -------------------------------------------------------

test('migration is one transaction with local timeouts and no environment specifics', () => {
  assert.equal((code.match(/^\s*begin;/gm) ?? []).length, 1)
  assert.match(code, /commit;\s*$/)
  assert.match(code, /set local lock_timeout/)
  assert.match(code, /set local statement_timeout/)
  assert.doesNotMatch(sql, /[A-Za-z]:\\|OneDrive|supabase\.co|github_pat_|ghp_/)
  assert.doesNotMatch(code, /\b(insert|update|delete)\s+(into\s+)?auth\./i)
  assert.doesNotMatch(code, /create (or replace )?policy|create role|alter role|drop (table|function|schema)/i)
  assert.doesNotMatch(code, /storage\./i)
})

test('every SECURITY DEFINER function pins an empty search_path', () => {
  const blocks = code.split(/create function /i).slice(1)
  assert.ok(blocks.length >= 13)
  for (const block of blocks) {
    if (/security definer/i.test(block)) assert.match(block, /set search_path = ''/, block.slice(0, 60))
  }
})

// --- privileges ------------------------------------------------------------

test('no application role reads desktop tables directly', async () => {
  const db = await freshDb()
  for (const role of ['anon', 'authenticated', 'service_role']) {
    for (const table of ['desktop_access', 'desktop_devices', 'desktop_link_codes', 'desktop_access_log', 'desktop_rate_events']) {
      await assert.rejects(as(db, role, FRIEND, `SELECT * FROM public.${table}`), /permission denied/, `${role} ${table}`)
    }
  }
})

test('server functions are service_role only, user functions are not anon', async () => {
  const db = await freshDb()
  await assert.rejects(as(db, 'authenticated', FRIEND,
    `SELECT public.desktop_device_check_server($1, 'desktop-status')`, [h('x')]), /permission denied/)
  await assert.rejects(as(db, 'anon', null, `SELECT public.desktop_logout_server($1)`, [h('x')]), /permission denied/)
  await assert.rejects(as(db, 'anon', null, 'SELECT public.desktop_my_access()'), /permission denied/)
  await assert.rejects(as(db, 'service_role', null, 'SELECT * FROM public.desktop_admin_list_users()'), /permission denied/)
})

test('admin functions refuse a signed-in non-admin', async () => {
  const db = await freshDb()
  await assert.rejects(as(db, 'authenticated', FRIEND, 'SELECT * FROM public.desktop_admin_list_users()'), /ADMIN_REQUIRED/)
  await assert.rejects(as(db, 'authenticated', FRIEND,
    'SELECT public.desktop_admin_set_access($1, true, false)', [FRIEND]), /ADMIN_REQUIRED/)
  await assert.rejects(as(db, 'authenticated', FRIEND, 'SELECT * FROM public.desktop_admin_access_log(10)'), /ADMIN_REQUIRED/)
})

// --- flow ------------------------------------------------------------------

test('an unapproved user gets no link code', async () => {
  const db = await freshDb()
  const access = (await one(db, 'authenticated', FRIEND, 'SELECT public.desktop_my_access() AS r')).r
  assert.deepEqual(access, { freigegeben: false, gesperrt: false, anzeigename: 'Freund' })
  const { created } = await linkDevice(db, FRIEND)
  assert.equal(created.fehler, 'nicht_freigegeben')
})

test('approve, link, use, block and unblock', async () => {
  const db = await freshDb()
  await as(db, 'authenticated', ADMIN, 'SELECT public.desktop_admin_set_access($1, true, false)', [FRIEND])
  const users = (await as(db, 'authenticated', ADMIN, 'SELECT * FROM public.desktop_admin_list_users()')).rows
  assert.equal(users.find(u => u.user_id === FRIEND).freigegeben, true)
  assert.ok(users.find(u => u.user_id === FRIEND).freigegeben_am)

  const { created, redeemed, token } = await linkDevice(db, FRIEND)
  assert.equal(created.ok, true)
  assert.equal(redeemed.ok, true)
  assert.equal(redeemed.anzeigename, 'Freund')

  const status = await check(db, token)
  assert.equal(status.ok, true)
  assert.equal(status.geraet_id, redeemed.geraet_id)

  await as(db, 'authenticated', ADMIN, 'SELECT public.desktop_admin_set_access($1, true, true)', [FRIEND])
  assert.equal((await check(db, token)).fehler, 'gesperrt')
  assert.equal((await check(db, token, 'asset-link', 5, 10)).fehler, 'gesperrt')

  await as(db, 'authenticated', ADMIN, 'SELECT public.desktop_admin_set_access($1, false, false)', [FRIEND])
  assert.equal((await check(db, token)).fehler, 'nicht_freigegeben')

  await as(db, 'authenticated', ADMIN, 'SELECT public.desktop_admin_set_access($1, true, false)', [FRIEND])
  assert.equal((await check(db, token)).ok, true)

  const log = (await as(db, 'authenticated', ADMIN, 'SELECT * FROM public.desktop_admin_access_log(100)')).rows
  assert.ok(log.some(r => r.aktion === 'desktop-status' && r.ergebnis === 'gesperrt'))
  assert.ok(log.some(r => r.aktion === 'desktop-link-redeem' && r.ergebnis === 'ok'))
})

test('only hashes are stored', async () => {
  const db = await freshDb()
  await as(db, 'authenticated', ADMIN, 'SELECT public.desktop_admin_set_access($1, true, false)', [FRIEND])
  const { token } = await linkDevice(db, FRIEND)
  const stored = (await db.query('SELECT token_hash FROM public.desktop_devices')).rows[0].token_hash
  assert.equal(stored, h(token))
  await assert.rejects(as(db, 'authenticated', FRIEND,
    'SELECT public.desktop_link_create($1, $2, $3)', ['not-a-hash', h('c'), 'PC']), /INVALID_INPUT/)
})

test('a link code works once, only with its state and only for 120 s', async () => {
  const db = await freshDb()
  await as(db, 'authenticated', ADMIN, 'SELECT public.desktop_admin_set_access($1, true, false)', [FRIEND])
  const redeem = (c, s, t, client = 'c') => one(db, 'service_role', null,
    'SELECT public.desktop_link_redeem_server($1, $2, $3, $4, $5, $6) AS r', [h(c), h(s), h(t), 'PC', '1', h(client)])

  await as(db, 'authenticated', FRIEND, 'SELECT public.desktop_link_create($1, $2, $3)', [h('s1'), h('c1'), 'PC'])
  assert.equal((await redeem('c1', 'wrong', 't1')).r.fehler, 'code_abgelaufen')
  assert.equal((await redeem('c1', 's1', 't1')).r.fehler, 'code_abgelaufen', 'burnt after a state mismatch')

  await as(db, 'authenticated', FRIEND, 'SELECT public.desktop_link_create($1, $2, $3)', [h('s2'), h('c2'), 'PC'])
  assert.equal((await redeem('c2', 's2', 't2')).r.ok, true)
  assert.equal((await redeem('c2', 's2', 't3')).r.fehler, 'code_abgelaufen', 'second use')

  await as(db, 'authenticated', FRIEND, 'SELECT public.desktop_link_create($1, $2, $3)', [h('s4'), h('c4'), 'PC'])
  await db.query(`UPDATE public.desktop_link_codes SET expires_at = now() - interval '1 second' WHERE code_hash = $1`, [h('c4')])
  assert.equal((await redeem('c4', 's4', 't4')).r.fehler, 'code_abgelaufen', 'expired')
  assert.equal((await redeem('unknown', 's', 't5')).r.fehler, 'code_abgelaufen', 'unknown')
})

test('blocking burns open link codes', async () => {
  const db = await freshDb()
  await as(db, 'authenticated', ADMIN, 'SELECT public.desktop_admin_set_access($1, true, false)', [FRIEND])
  await as(db, 'authenticated', FRIEND, 'SELECT public.desktop_link_create($1, $2, $3)', [h('s'), h('c'), 'PC'])
  await as(db, 'authenticated', ADMIN, 'SELECT public.desktop_admin_set_access($1, true, true)', [FRIEND])
  await as(db, 'authenticated', ADMIN, 'SELECT public.desktop_admin_set_access($1, true, false)', [FRIEND])
  const r = await one(db, 'service_role', null,
    'SELECT public.desktop_link_redeem_server($1, $2, $3, $4, $5, $6) AS r', [h('c'), h('s'), h('t'), 'PC', '1', h('ip')])
  assert.equal(r.r.fehler, 'code_abgelaufen')
})

test('redeem is limited to 10 attempts per hour and client', async () => {
  const db = await freshDb()
  for (let i = 0; i < 10; i++) {
    const r = await one(db, 'service_role', null,
      'SELECT public.desktop_link_redeem_server($1, $2, $3, $4, $5, $6) AS r', [h(`c${i}`), h('s'), h(`t${i}`), 'PC', '1', h('ip')])
    assert.equal(r.r.fehler, 'code_abgelaufen')
  }
  const r = await one(db, 'service_role', null,
    'SELECT public.desktop_link_redeem_server($1, $2, $3, $4, $5, $6) AS r', [h('c'), h('s'), h('t'), 'PC', '1', h('ip')])
  assert.equal(r.r.fehler, 'limit')
  assert.ok(r.r.retry_after_s > 0 && r.r.retry_after_s <= 3600)
})

test('at most three active devices, the least recently used is revoked', async () => {
  const db = await freshDb()
  await as(db, 'authenticated', ADMIN, 'SELECT public.desktop_admin_set_access($1, true, false)', [FRIEND])
  const tokens = []
  for (let n = 1; n <= 4; n++) {
    const { redeemed, token } = await linkDevice(db, FRIEND, n)
    assert.equal(redeemed.ok, true)
    tokens.push(token)
    await db.query(`UPDATE public.desktop_devices SET last_seen_at = now() - make_interval(mins => $1) WHERE token_hash = $2`, [10 - n, h(token)])
  }
  assert.equal((await check(db, tokens[0])).fehler, 'token_ungueltig')
  for (const t of tokens.slice(1)) assert.equal((await check(db, t)).ok, true)
})

test('logout revokes the device; unknown tokens are rejected', async () => {
  const db = await freshDb()
  await as(db, 'authenticated', ADMIN, 'SELECT public.desktop_admin_set_access($1, true, false)', [FRIEND])
  const { token } = await linkDevice(db, FRIEND)
  const out = await one(db, 'service_role', null, 'SELECT public.desktop_logout_server($1) AS r', [h(token)])
  assert.deepEqual(out.r, { ok: true })
  assert.equal((await check(db, token)).fehler, 'token_ungueltig')
  assert.equal((await check(db, 'never-issued')).fehler, 'token_ungueltig')
})

test('admin can revoke a device', async () => {
  const db = await freshDb()
  await as(db, 'authenticated', ADMIN, 'SELECT public.desktop_admin_set_access($1, true, false)', [FRIEND])
  const { token, redeemed } = await linkDevice(db, FRIEND)
  const devices = (await as(db, 'authenticated', ADMIN, 'SELECT * FROM public.desktop_admin_list_devices()')).rows
  assert.equal(devices.length, 1)
  assert.equal(devices[0].geraet, 'PC 1', 'the name confirmed on the web page wins')
  await as(db, 'authenticated', ADMIN, 'SELECT public.desktop_admin_revoke_device($1)', [redeemed.geraet_id])
  assert.equal((await check(db, token)).fehler, 'token_ungueltig')
})

test('asset-link enforces the daily byte limit per user', async () => {
  const db = await freshDb()
  await as(db, 'authenticated', ADMIN, 'SELECT public.desktop_admin_set_access($1, true, false)', [FRIEND])
  const { token } = await linkDevice(db, FRIEND)
  const fiveGiB = 5 * 1024 ** 3
  assert.equal((await check(db, token, 'asset-link', 1, fiveGiB)).ok, true)
  assert.equal((await check(db, token, 'asset-link', 2, fiveGiB)).ok, true)
  const third = await check(db, token, 'asset-link', 3, 1)
  assert.equal(third.fehler, 'limit')
  assert.ok(third.retry_after_s > 0 && third.retry_after_s <= 86400)
})

test('asset-link enforces 300 links per device and day', async () => {
  const db = await freshDb()
  await as(db, 'authenticated', ADMIN, 'SELECT public.desktop_admin_set_access($1, true, false)', [FRIEND])
  const { token, redeemed } = await linkDevice(db, FRIEND)
  await db.query(`INSERT INTO public.desktop_access_log (user_id, device_id, action, asset_id, bytes, outcome)
    SELECT $1, $2, 'asset-link', g, 1, 'ok' FROM generate_series(1, 300) g`, [FRIEND, redeemed.geraet_id])
  assert.equal((await check(db, token, 'asset-link', 9, 1)).fehler, 'limit')
  assert.equal((await check(db, token, 'asset-manifest')).ok, true, 'manifest is not limited by the link count')
})

test('the asset-link pre-check validates the device without writing an ok log entry', async () => {
  const db = await freshDb()
  await as(db, 'authenticated', ADMIN, 'SELECT public.desktop_admin_set_access($1, true, false)', [FRIEND])
  const { token } = await linkDevice(db, FRIEND)
  const before = (await db.query('SELECT count(*)::int AS n FROM public.desktop_access_log')).rows[0].n
  assert.equal((await check(db, token, 'asset-link-pre', 7)).ok, true)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.desktop_access_log')).rows[0].n, before)
  await as(db, 'authenticated', ADMIN, 'SELECT public.desktop_admin_set_access($1, true, true)', [FRIEND])
  assert.equal((await check(db, token, 'asset-link-pre', 7)).fehler, 'gesperrt')
  const last = (await db.query('SELECT action, outcome FROM public.desktop_access_log ORDER BY id DESC LIMIT 1')).rows[0]
  assert.deepEqual(last, { action: 'asset-link', outcome: 'gesperrt' })
})
