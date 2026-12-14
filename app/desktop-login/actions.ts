'use server'

import { redirect } from 'next/navigation'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { buildDesktopCallbackUrl, desktopLoginPath, parseDesktopLoginParams } from '@/lib/desktop/desktop-login'

function text(formData: FormData, key: string): string | null {
  const value = formData.get(key)
  return typeof value === 'string' ? value : null
}

// Creates the one-time link code through the Edge Function desktop-link-create (with the
// signed-in user's JWT) and sends the browser back to Vector Desktop on 127.0.0.1.
// Approval and block state are checked in the database, not here.
export async function connectDesktop(formData: FormData): Promise<void> {
  const params = parseDesktopLoginParams({
    state: text(formData, 'state'), port: text(formData, 'port'), geraet: text(formData, 'geraet'),
  })
  if (!params) redirect('/desktop-login')

  const supabase = createSupabaseServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect(`/login?next=${encodeURIComponent(desktopLoginPath(params))}`)
  const { data: { session } } = await supabase.auth.getSession()
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  if (!session?.access_token || !url || !key) redirect(desktopLoginPath(params, { fehler: 'nicht_angemeldet' }))

  let code: string | null = null
  let failure = 'intern'
  try {
    const res = await fetch(`${url}/functions/v1/desktop-link-create`, {
      method: 'POST',
      cache: 'no-store',
      headers: { apikey: key, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: params.state, geraet: params.geraet }),
    })
    const body = await res.json().catch(() => null)
    if (res.ok && typeof body?.code === 'string') code = body.code
    else if (typeof body?.fehler === 'string') failure = body.fehler
  } catch {
    failure = 'intern'
  }
  if (!code) redirect(desktopLoginPath(params, { fehler: failure }))
  redirect(buildDesktopCallbackUrl(params, code))
}
