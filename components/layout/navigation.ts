// Main navigation: the ONE place for order, numbers and availability.
//
// The order follows INVENTORY_UX_V1_2 section 13.1 (positions 1 to 6). Changing
// it requires an amendment of that document. The labels Übersicht and Inventar
// are the owner's German names for its Dashboard and Inventory. The numbers are
// display only; key handling is a later work package. Entries with `soon: true`
// are not built yet: they are shown with "BALD", are not links and cannot be focused.

export type NavigationItem = {
  number: string
  label: string
  icon: string
  /** Route; `null` for entries that are not built yet. */
  href: string | null
  soon: boolean
}

export const NAVIGATION: readonly NavigationItem[] = [
  { number: '01', label: 'Übersicht', icon: '⌂', href: '/vector', soon: false },
  { number: '02', label: 'Inventar', icon: '▤', href: '/vector/inventory', soon: false },
  { number: '03', label: 'Blueprints', icon: '▱', href: '/vector/blueprints', soon: false },
  { number: '04', label: 'Fabricator', icon: '◇', href: '/vector/fabricator', soon: false },
  { number: '05', label: 'Fleet', icon: '△', href: null, soon: true },
  { number: '06', label: 'Trading', icon: '↔', href: null, soon: true },
]

// Visitors without a login see no area of the app (all of them need a login):
// only the public start page and the login. Nothing "BALD", no dead ends.
export type VisitorNavigationItem = {
  label: string
  icon: string
  href: string
}

export const VISITOR_NAVIGATION: readonly VisitorNavigationItem[] = [
  { label: 'Start', icon: '⌂', href: '/' },
  { label: 'Anmelden', icon: '→', href: '/login' },
]

export const BRAND = { name: 'VECTOR', tagline: 'Group Terminal by Kokizzle98' } as const

export const FAN_PROJECT_NOTICE =
  'Inoffizielles Fan-Projekt, nicht mit Cloud Imperium Games verbunden.'

export const OFFICIAL_SITE = {
  url: 'https://robertsspaceindustries.com',
  label: 'Star Citizen (offizielle Seite)',
} as const
