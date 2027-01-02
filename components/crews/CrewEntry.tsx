'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useRef } from 'react'
import { invitationCountText } from '@/lib/crews/crew-state'

export const CREWS_HREF = '/vector/crews'

/** Entry next to the crew selection. `invitations` null: could not be loaded. */
export function CrewEntry({ invitations }: { invitations: number | null }) {
  const pathname = usePathname()
  const router = useRouter()
  const before = useRef(pathname)

  // The topbar stays mounted while pages change; opening the crews reads the
  // number again, so it always matches the list.
  useEffect(() => {
    if (before.current !== pathname && pathname === CREWS_HREF) router.refresh()
    before.current = pathname
  }, [pathname, router])

  const state = invitations === null ? 'Einladungen nicht geladen' : invitations > 0 ? invitationCountText(invitations) : null
  return (
    <Link href={CREWS_HREF} prefetch={false} data-tour="meine-crews" className="vector-topbar__crews"
      aria-current={pathname.startsWith(CREWS_HREF) ? 'page' : undefined}
      aria-label={state ? `Meine Crews, ${state}` : 'Meine Crews'}>
      Meine Crews
      {state && <span className={`vector-topbar__crews-count${invitations === null ? ' vector-topbar__crews-count--error' : ''}`}
        title={state}>{invitations ?? '!'}</span>}
    </Link>
  )
}
