import { NextResponse } from 'next/server'
import { signOut } from '@/lib/auth/sign-out'
import { createSupabaseServerClient } from '@/lib/supabase/server'

// "Abmelden" ends this browser session only; "Auf allen Geräten abmelden"
// (scope=global) also ends every other browser and Vector Desktop. Only a
// confirmed end leads to the sign-in page. The device links for desktop assets
// are separate and not touched here.
export async function POST(req: Request) {
  const form = await req.formData().catch(() => null)
  const scope = form?.get('scope') === 'global' ? 'global' : 'local'
  const result = await signOut(createSupabaseServerClient(), scope)
  const origin = process.env.APP_ORIGIN || new URL(req.url).origin
  const target = result === 'DONE' ? '/login'
    : result === 'ENDED' ? '/abmeldung?status=beendet'
      : `/abmeldung?status=fehler${scope === 'global' ? '&scope=global' : ''}`
  return NextResponse.redirect(new URL(target, origin), 303)
}
