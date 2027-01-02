'use server'

import { redirect } from 'next/navigation'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { isDesktopCallback, parseAuthorizationId } from '@/lib/desktop/desktop-consent'

// Supabase Auth binds the request to the signed-in user, checks PKCE and the
// registered address and issues the code. Two separate actions, so approval is
// never the default of an incomplete form.

async function decide(data: FormData, decision: 'approve' | 'deny') {
  const id = parseAuthorizationId(data.get('authorization'))
  let target: unknown
  if (id) {
    const { oauth } = createSupabaseServerClient().auth
    const options = { skipBrowserRedirect: true }
    const { data: answer } = decision === 'approve'
      ? await oauth.approveAuthorization(id, options)
      : await oauth.denyAuthorization(id, options)
    target = answer?.redirect_url
  }
  redirect(isDesktopCallback(target) ? target : '/oauth/consent')
}

export async function approveDesktop(data: FormData) {
  await decide(data, 'approve')
}

export async function denyDesktop(data: FormData) {
  await decide(data, 'deny')
}
