import { catalogReferenceResponse } from '@/lib/catalog/reference'

export const dynamic = 'force-dynamic'

/** Public, without a session: which sources and check values belong to the active catalog of this environment. No game data. */
export const GET = (request: Request) => catalogReferenceResponse(request, {
  url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
})
