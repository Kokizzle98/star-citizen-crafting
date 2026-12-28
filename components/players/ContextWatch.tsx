'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, useTransition } from 'react'
import { useScopeChange } from '@/components/layout/useScopeChange'
import { accountMark } from '@/lib/help/tour-logic'
import { createLatest } from '@/lib/players/player-view'

const KEY = 'vector.account.v1'

function browserStorage(): Storage | null {
  try { return window.localStorage } catch { return null }
}

/**
 * Checks what this tab shows when the person comes back to it. Signing out or
 * changing the account in another tab hides the page at once; changed players,
 * crews or rights load it again. `stamp` null: nobody is signed in here.
 */
export function ContextWatch({ userId, stamp }: { userId: string | null; stamp: string | null }) {
  const router = useRouter()
  const [left, setLeft] = useState(false)
  const [stale, setStale] = useState(false)
  const [refreshing, startTransition] = useTransition()
  const [latest] = useState(createLatest)
  const current = useRef(stamp)
  const mark = userId === null ? '' : accountMark(userId)
  useScopeChange(stale && refreshing)
  useScopeChange(left, 'account')

  useEffect(() => {
    current.current = stamp
    setStale(false)
    setLeft(false)
  }, [stamp, mark])

  useEffect(() => {
    const storage = browserStorage()
    try { if (storage?.getItem(KEY) !== mark) storage?.setItem(KEY, mark) } catch { /* the check on return remains */ }
    const onStorage = (event: StorageEvent) => {
      if (event.key !== KEY || event.newValue === mark) return
      setLeft(true)
      startTransition(() => router.refresh())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [mark, router])

  useEffect(() => {
    if (userId === null) return
    async function check(hide: boolean) {
      const isLatest = latest.start()
      if (hide) setLeft(true)
      try {
        const response = await fetch('/vector/context', { cache: 'no-store' })
        if (!isLatest()) return
        if (response.status === 401) {
          setLeft(true)
          startTransition(() => router.refresh())
          return
        }
        const answer = response.ok ? await response.json() as { stamp?: unknown } : null
        if (!isLatest() || !answer) return
        if (answer.stamp !== current.current) {
          setStale(true)
          startTransition(() => router.refresh())
        } else if (hide) setLeft(false)
      } catch {
        // Offline: what is shown stays, and every change is checked by the server anyway.
      }
    }
    const onVisible = () => { if (document.visibilityState === 'visible') void check(false) }
    // A page the browser kept for "back" may belong to somebody who has signed out.
    const onShow = (event: PageTransitionEvent) => { if (event.persisted) void check(true) }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('pageshow', onShow)
    return () => {
      latest.cancel()
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('pageshow', onShow)
    }
  }, [userId, router, latest])
  return null
}
