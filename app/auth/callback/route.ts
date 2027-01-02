import { NextResponse, type NextRequest } from 'next/server'
import { seeOther } from '@/lib/auth/origin'
import { AUTH_PROVIDERS, getAuthProvider } from '@/lib/auth/providers'
import { safeRelativePath } from '@/lib/auth/redirect'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { createSupabaseServerClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Return address of linking a game identity (Citizen iD), not of the sign-in
// and not of Vector Desktop. While every provider is off it ends at once: no
// database, no service key, no request to another service.

function fail(reason: string, cid?: string) {
  return seeOther(`/auth/error?${new URLSearchParams({ reason, ...(cid && { cid }) })}`)
}

export async function GET(req: NextRequest) {
  if (!Object.values(AUTH_PROVIDERS).some((provider) => provider.enabled)) return fail('provider_disabled')

  const code = req.nextUrl.searchParams.get('code')
  const flowId = req.nextUrl.searchParams.get('flow')
  if (req.nextUrl.searchParams.get('error')) return fail('provider')
  if (!code) return fail('missing_code')
  if (!flowId || flowId !== req.cookies.get('vector_oauth_flow')?.value) return fail('flow_mismatch')

  let admin: ReturnType<typeof createSupabaseAdminClient>
  try { admin = createSupabaseAdminClient() } catch { return fail('not_configured', flowId) }

  const { data: flow } = await admin.from('identity_oauth_flows').select('*')
    .eq('id', flowId).is('consumed_at', null).is('failed_at', null).maybeSingle()
  if (!flow || new Date(flow.expires_at).getTime() <= Date.now()) return fail('flow_expired', flowId)
  const provider = getAuthProvider(flow.expected_provider)
  if (!provider?.enabled) return fail('provider_disabled', flowId)

  const supabase = createSupabaseServerClient()
  const exchanged = await supabase.auth.exchangeCodeForSession(code)
  if (exchanged.error) return fail('exchange_failed', flowId)
  const { data: { user } } = await supabase.auth.getUser()
  if (!user || user.id !== flow.user_id) {
    await supabase.auth.signOut()
    return fail('identity_mismatch', flowId)
  }

  const before = new Set<string>(flow.pre_link_identity_keys ?? [])
  const added = (user.identities ?? []).filter((i) => !before.has(`${i.provider}:${i.id}`))
  if (added.length !== 1 || added[0].provider !== flow.expected_provider) return fail('unexpected_identity_result', flowId)
  const identity = added[0]
  const finalized = await admin.rpc('identity_finalize_link_server', {
    p_user_id: user.id,
    p_provider_code: provider.vectorCode,
    p_provider_subject: String(identity.identity_data?.sub ?? identity.id),
    p_handle: identity.identity_data?.preferred_username ?? null,
    p_display_name: identity.identity_data?.name ?? null,
    p_make_primary: false,
    p_flow_id: flowId,
  })
  if (finalized.error) return fail('mirror_finalize_failed', flowId)

  const res = new NextResponse(null, seeOther(safeRelativePath(flow.return_path)))
  res.cookies.set('vector_oauth_flow', '', { httpOnly: true, expires: new Date(0), path: '/auth/callback' })
  res.headers.set('Cache-Control', 'no-store')
  res.headers.set('Referrer-Policy', 'no-referrer')
  return res
}
