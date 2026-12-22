'use server'

import { revalidatePath } from 'next/cache'
import { notFound, redirect } from 'next/navigation'
import { requireUser } from '@/lib/auth/authorization'
import { verificationResult } from '@/lib/players/rsi-verification'

export async function decideVerification(data: FormData) {
  if (process.env.RSI_VERIFICATION_ENABLED !== 'true') notFound()
  const { supabase } = await requireUser()
  const { data: answer, error } = await supabase.rpc('decide_manual_verification_v1', {
    p_contract_version: 1, p_request_id: data.get('request'),
    p_profile_handle: data.get('handle'), p_line: data.get('line'),
  })
  revalidatePath('/account/verification-review')
  redirect(`/account/verification-review?ergebnis=${verificationResult(error ? error.message : answer.result)}`)
}
