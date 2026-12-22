'use client'

import { useEffect, useState, type MouseEvent } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { VectorSidebar } from '@/components/layout/VectorSidebar'
import { UnitPreference } from '@/components/layout/UnitPreference'
import { NAVIGATION } from '@/components/layout/navigation'
import { useKeySet } from '@/components/layout/useKeySet'
import { routeForDigit } from '@/lib/keyboard/key-set'

const SIDEBAR_KEY = 'vector.sidebar.collapsed'
const NARROW_SCREEN = '(max-width: 620px)'

// Browser storage can be blocked; the navigation must work without it.
function readSidebarChoice(): string | null {
  try { return window.localStorage.getItem(SIDEBAR_KEY) } catch { return null }
}
function storeSidebarChoice(value: string) {
  try { window.localStorage.setItem(SIDEBAR_KEY, value) } catch { /* lasts until the page is reloaded */ }
}

export function VectorShellClient({
  children,
  signedIn,
}: {
  children: React.ReactNode
  signedIn: boolean
}) {
  const pathname = usePathname()
  const router = useRouter()
  const [collapsed, setCollapsed] = useState(false)
  const [navigating, setNavigating] = useState(false)

  const publicSurface =
    pathname === '/login' ||
    pathname.startsWith('/auth/')

  useEffect(() => {
    const choice = readSidebarChoice()
    // Without an own choice the rail leaves room for the content on phones.
    setCollapsed(choice === null ? window.matchMedia(NARROW_SCREEN).matches : choice === 'true')
  }, [])

  useEffect(() => {
    setNavigating(false)
  }, [pathname])

  // next/link prevents the default of the clicks it handles itself. Everything
  // else (new tab, external link) must not show the loading note.
  function noteNavigation(event: MouseEvent<HTMLElement>) {
    if (!event.defaultPrevented || !(event.target instanceof Element)) return
    const link = event.target.closest('a')
    if (link && link.origin === window.location.origin && link.pathname !== pathname) setNavigating(true)
  }

  // Keys 1 to 6 jump to the area at that position in NAVIGATION (section 13.1).
  // Entries that are not built yet ignore their key.
  useKeySet((event) => {
    if (event.type !== 'action' || event.action.type !== 'goto') return false
    const href = routeForDigit(event.action.digit, NAVIGATION)
    if (href === null) return false
    if (href !== pathname) {
      setNavigating(true)
      router.push(href)
    }
    return true
  }, !publicSurface && signedIn)

  function toggleSidebar() {
    setCollapsed((current) => {
      const next = !current

      storeSidebarChoice(String(next))

      return next
    })
  }

  if (publicSurface) {
    return <>{children}</>
  }

  return (
    <UnitPreference>
    <div
      className="vector-shell"
      data-sidebar-collapsed={collapsed ? 'true' : 'false'}
      onClick={noteNavigation}
    >
      <VectorSidebar
        collapsed={collapsed}
        onToggle={toggleSidebar}
        visitor={!signedIn}
      />

      <div className="vector-shell__loading" role="status">
        {navigating ? 'Seite wird geladen …' : null}
      </div>

      <div className="vector-shell__workspace">
        {children}
      </div>
    </div>
    </UnitPreference>
  )
}
