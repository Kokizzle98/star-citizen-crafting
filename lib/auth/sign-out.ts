import type { AuthError, SupabaseClient } from '@supabase/supabase-js'

export type SignOutScope = 'local' | 'global'

/**
 * DONE   the server confirmed the end, or no session was left to end;
 * ENDED  this session had already ended, so the other devices were not reached;
 * FAILED nothing is confirmed; the browser keeps its session for another try.
 */
export type SignOutResult = 'DONE' | 'ENDED' | 'FAILED'

// supabase.auth.signOut() drops the cookies even when the server did not answer
// and reports a session the server no longer knows as success. So the server is
// asked first, and the cookies go only after its answer.
export async function signOut(supabase: SupabaseClient, scope: SignOutScope): Promise<SignOutResult> {
  const alreadyEnded: SignOutResult = scope === 'global' ? 'ENDED' : 'DONE'
  try {
    const { data: { session }, error } = await supabase.auth.getSession()
    if (error && !sessionEnded(error)) return 'FAILED'
    if (!session) return alreadyEnded

    const { error: refusal } = await supabase.auth.admin.signOut(session.access_token, scope)
    if (refusal && !sessionEnded(refusal)) return 'FAILED'
    await supabase.auth.signOut({ scope: 'local' }) // removes the cookies
    return refusal ? alreadyEnded : 'DONE'
  } catch {
    return 'FAILED'
  }
}

/** The server itself said that this session is over. Any other refusal proves nothing. */
function sessionEnded(error: AuthError): boolean {
  // The client library turns session_not_found into an error of its own without a code.
  return error.name === 'AuthSessionMissingError' || ['session_not_found', 'session_expired', 'refresh_token_not_found',
    'refresh_token_already_used', 'user_not_found'].includes(error.code ?? '')
}
