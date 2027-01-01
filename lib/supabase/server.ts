import { createServerClient, type CookieOptions } from '@supabase/ssr'
import { cookies } from 'next/headers'

type CookieToSet = { name: string; value: string; options: CookieOptions }

export function createSupabaseServerClient() {
  // Asked for here and not inside the client: it would swallow the signal that
  // makes a page dynamic, and a signed-out copy of it could be built.
  const store = cookies()
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  if (!url || !key) throw new Error('SUPABASE_PUBLIC_ENV_MISSING')

  return createServerClient(url, key, {
    cookies: {
      getAll: async () => (await store).getAll(),
      setAll: async (items: CookieToSet[]) => {
        try {
          const jar = await store
          items.forEach(({ name, value, options }) => jar.set(name, value, options))
        } catch {
          // Server Components cannot write cookies. Middleware refreshes sessions.
        }
      },
    },
  })
}
