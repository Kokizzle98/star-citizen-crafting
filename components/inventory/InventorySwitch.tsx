'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useKeySet } from '@/components/layout/useKeySet'
import { CREW_PATH, OWN_PATH, withPlayer } from '@/lib/inventory/inventory-return-state'

const PAGES = [OWN_PATH, CREW_PATH] as const

// Switch between the two inventory pages (INVENTORY_UX_V1_1 section 2).
// Keys Q / E (section 13.1): Q = Mein Inventar, E = Crew-Inventar.
export function InventorySwitch({ active, player }: {
  active: 'own' | 'crew'
  /** Player chosen on Mein Inventar, so that coming back does not ask again. */
  player: string | null
}) {
  const router = useRouter()
  useKeySet((event) => {
    if (event.type !== 'action') return false
    if (event.action.type !== 'view-prev' && event.action.type !== 'view-next') return false
    const target = PAGES[event.action.type === 'view-prev' ? 0 : 1]
    if (target !== PAGES[active === 'own' ? 0 : 1]) router.push(withPlayer(target, player))
    return true
  })

  return (
    <nav className="inventory-switch" aria-label="Inventar-Seiten">
      <Link href={withPlayer(OWN_PATH, player)} aria-current={active === 'own' ? 'page' : undefined}>Mein Inventar</Link>
      <Link href={withPlayer(CREW_PATH, player)} aria-current={active === 'crew' ? 'page' : undefined}>Crew-Inventar</Link>
    </nav>
  )
}
