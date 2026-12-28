import { NextResponse } from 'next/server'
import { getContextStamp } from '@/lib/players/player-view-read'

export const dynamic = 'force-dynamic'

/** Asked when a tab becomes visible again: is what it shows still based on the same account, players and crews? */
export async function GET() {
  const stamp = await getContextStamp()
  return NextResponse.json({ stamp }, { status: stamp ? 200 : 401, headers: { 'Cache-Control': 'no-store' } })
}
