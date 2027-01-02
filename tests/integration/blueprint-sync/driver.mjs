// The driver of the shared scenarios for the running stack: real password
// sign-ins, real access tokens, real HTTP. Same shape as createSyncDriver.

import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { callback, desktopAuth, desktopCallbacks } from './desktop.mjs'

const claims = token => JSON.parse(Buffer.from(token.split('.')[1], 'base64url'))

export function httpDriver(stack) {
  const password = randomBytes(18).toString('base64url')
  const client = key => createClient(stack.url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  const admin = client(stack.serviceKey)
  const oauth = desktopAuth(stack, admin)
  let foreignClient

  async function post(path, body, token, extra = {}) {
    const response = await fetch(stack.url + path, {
      method: 'POST', redirect: 'manual',
      headers: { apikey: stack.anonKey, authorization: `Bearer ${token ?? stack.anonKey}`, 'content-type': 'application/json', ...extra },
      body: JSON.stringify(body),
    })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : null }
  }

  const d = {
    sql: stack.sql,
    /** `nickname` null: the account has no profile yet, like after a sign-up. */
    async createUser(nickname, email = `${nickname}@example.invalid`) {
      const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
      assert.equal(error, null)
      if (nickname) await stack.sql('INSERT INTO public.profiles (id, nickname) VALUES ($1, $2)', [data.user.id, nickname])
      return { id: data.user.id, email }
    },
    async login(user) {
      const supabase = client(stack.anonKey)
      const { data, error } = await supabase.auth.signInWithPassword({ email: user.email, password })
      assert.equal(error, null)
      return { supabase, token: data.session.access_token, refresh: data.session.refresh_token, sessionId: claims(data.session.access_token).session_id }
    },
    /** The real OAuth sign-in of the desktop client from this web session; `foreign`: of a client that is not registered here. */
    async desktop(session, { foreign = false } = {}) {
      if (foreign) return oauth.signIn(session, foreignClient ??= await oauth.register('Foreign', [callback]))
      const registered = () => stack.sql('SELECT client_id FROM private.blueprint_desktop_client')
      if (!(await registered()).length) {
        await stack.sql('INSERT INTO private.blueprint_desktop_client (client_id) VALUES ($1)',
          [await oauth.register('VECTOR Desktop', desktopCallbacks)])
      }
      return oauth.signIn(session, (await registered())[0].client_id)
    },
    async logout(session) {
      const { error } = await session.supabase.auth.signOut({ scope: 'local' })
      assert.equal(error, null)
    },
    async rpc(session, name, params = {}) {
      const { status, body } = await post(`/rest/v1/rpc/${name}`, params, session?.token)
      return status < 300 ? { data: body }
        : { error: { code: body.message, hint: body.hint, details: body.details, sqlstate: body.code, status } }
    },
    async serverRpc(name, params) {
      const { data, error } = await admin.rpc(name, params)
      return error ? { error: { code: error.message, hint: error.hint, sqlstate: error.code } } : { data }
    },
    async serverWrite(table, match, values) {
      const rows = admin.from(table)
      const { error } = await (!match ? rows.insert(values) : (values ? rows.update(values) : rows.delete()).match(match))
      assert.equal(error, null)
    },
    async select(session, table) {
      const response = await fetch(`${stack.url}/rest/v1/${table}?select=*`,
        { headers: { apikey: stack.anonKey, authorization: `Bearer ${session.token}` } })
      const body = await response.json()
      return response.ok ? { data: body } : { error: { sqlstate: body.code, status: response.status } }
    },
  }
  return { d, admin, post, claims, password }
}
