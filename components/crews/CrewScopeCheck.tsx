'use client'

import { useRouter } from 'next/navigation'
import { useEffect } from 'react'

/**
 * The header stays mounted while pages change. If the active crew changed
 * elsewhere (removed, left or switched in another tab), a newly opened page
 * already belongs to another crew than the header names; then all is read again.
 */
export function CrewScopeCheck({ groupId }: { groupId: string }) {
  const router = useRouter()
  useEffect(() => {
    const header = document.querySelector<HTMLElement>('[data-active-crew]')
    if (header && header.dataset.activeCrew !== groupId) router.refresh()
  }, [groupId, router])
  return null
}
