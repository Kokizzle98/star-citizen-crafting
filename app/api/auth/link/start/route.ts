import { randomUUID } from 'node:crypto'
import { NextResponse, type NextRequest } from 'next/server'
import { appOrigin } from '@/lib/auth/origin'
import { getAuthProvider } from '@/lib/auth/providers'
import { safeRelativePath } from '@/lib/auth/redirect'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { createSupabaseServerClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'

export async function POST(req: NextRequest) {
  const supabase = createSupabaseServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'AUTH_REQUIRED' }, { status: 401 })

  const body = await req.json().catch(() => null) ?? {}
  const providerId = String(body.provider ?? '')
  const provider = getAuthProvider(providerId)
  if (!provider?.enabled) return NextResponse.json({ error: 'PROVIDER_DISABLED' }, { status: 503 })

  // Everything the way back needs is checked before anything is written.
  const origin = appOrigin()
  if (!origin) return NextResponse.json({ error: 'APP_ORIGIN_MISSING' }, { status: 503 })
  let admin: ReturnType<typeof createSupabaseAdminClient>
  try { admin = createSupabaseAdminClient() } catch { return NextResponse.json({ error: 'NOT_CONFIGURED' }, { status: 503 }) }

  const id = randomUUID()
  const { error } = await admin.from('identity_oauth_flows').insert({
    id,
    user_id: user.id,
    operation: 'LINK_LOGIN',
    expected_provider: providerId,
    pre_link_identity_keys: (user.identities ?? []).map((i) => `${i.provider}:${i.id}`).sort(),
    return_path: safeRelativePath(body.next),
    expires_at: new Date(Date.now() + 600000).toISOString(),
  })
  if (error) return NextResponse.json({ error: 'FLOW_CREATE_FAILED' }, { status: 500 })

  const callback = new URL('/auth/callback', origin)
  callback.searchParams.set('flow', id)
  const linked = await supabase.auth.linkIdentity({ provider: providerId as never, options: { redirectTo: callback.toString() } })
  if (linked.error || !linked.data?.url) {
    await admin.from('identity_oauth_flows').update({ failed_at: new Date().toISOString() }).eq('id', id)
    return NextResponse.json({ error: 'LINK_START_FAILED' }, { status: 400 })
  }

  const res = NextResponse.json({ url: linked.data.url })
  res.cookies.set('vector_oauth_flow', id, {
    httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/auth/callback', maxAge: 600,
  })
  res.headers.set('Cache-Control', 'no-store')
  return res
}
