import { NextResponse } from 'next/server'
import { createSupabaseServerClient } from '@/lib/supabase/server'

// "Abmelden" ends this browser session only; "Auf allen Geräten abmelden"
// (scope=global) also ends every other browser and Vector Desktop.
export async function POST(req: Request) {
  const form = await req.formData().catch(() => null)
  const supabase = createSupabaseServerClient()
  await supabase.auth.signOut({ scope: form?.get('scope') === 'global' ? 'global' : 'local' })
  const origin = process.env.APP_ORIGIN || new URL(req.url).origin
  return NextResponse.redirect(new URL('/login', origin), 303)
}
