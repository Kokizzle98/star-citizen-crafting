'use server'

import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { fetchRsiProfile } from '@/lib/players/rsi-profile'
import { verificationResult, type VerificationCode, type VerificationResult } from '@/lib/players/rsi-verification'

// The clear code travels only in the answer of startVerification. It is never
// put into an address, a log or an error. RSI_VERIFICATION_ENABLED only saves
// calls: the database has its own switch and refuses every step while it is off.

const enabled = () => process.env.RSI_VERIFICATION_ENABLED === 'true'

export async function startVerification(
  player: string,
): Promise<{ code: VerificationCode } | { error: VerificationResult }> {
  if (!enabled()) return { error: 'VERIFICATION_DISABLED' }
  const { data, error } = await createSupabaseServerClient().rpc('start_player_verification_v1', {
    p_contract_version: 1, p_game_account_id: player,
  })
  if (error) return { error: verificationResult(error.message) }
  return {
    code: {
      requestId: data.request_id, handle: data.handle, code: data.code,
      validForMs: Date.parse(data.expires_at) - Date.parse(data.server_time),
    },
  }
}

export async function cancelVerification(requestId: string): Promise<void> {
  await createSupabaseServerClient().rpc('cancel_player_verification_v1', {
    p_contract_version: 1, p_request_id: requestId,
  })
}

export async function requestManualVerification(requestId: string): Promise<VerificationResult | 'REQUESTED'> {
  if (!enabled()) return 'VERIFICATION_DISABLED'
  const { error } = await createSupabaseServerClient().rpc('request_manual_verification_v1', {
    p_contract_version: 1, p_request_id: requestId,
  })
  return error ? verificationResult(error.message) : 'REQUESTED'
}

/** One click, one read of the public profile. The database decides. */
export async function checkVerification(requestId: string): Promise<VerificationResult> {
  if (!enabled()) return 'VERIFICATION_DISABLED'
  try {
    const supabase = createSupabaseServerClient()
    const { data: { user } } = await supabase.auth.getUser() // verifies the access token
    const { data: { session } } = await supabase.auth.getSession()
    if (!user || !session) return 'AUTH_REQUIRED'
    const claims = JSON.parse(Buffer.from(session.access_token.split('.')[1], 'base64url').toString())
    const caller = { p_user_id: user.id, p_session_id: claims.session_id, p_request_id: requestId }

    const admin = createSupabaseAdminClient()
    const begin = await admin.rpc('begin_rsi_profile_check_v1', caller)
    if (begin.error) return verificationResult(begin.error.message)
    if (begin.data.result !== 'READ_PROFILE') return verificationResult(begin.data.result)

    const profile = await fetchRsiProfile(begin.data.handle)
    const finish = await admin.rpc('finish_rsi_profile_check_v1', {
      ...caller,
      p_outcome: profile.outcome,
      p_profile_handle: profile.outcome === 'PROFILE' ? profile.handle : null,
      p_line_hashes: profile.outcome === 'PROFILE' ? profile.lineHashes : null,
    })
    return verificationResult(finish.error ? finish.error.message : finish.data.result)
  } catch {
    return 'FAILED'
  }
}
