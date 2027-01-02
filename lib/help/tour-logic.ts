// Pure rules of the guided tour: when it is offered, what counts as unsaved
// input and where the card goes. No React here, so the rules are testable.

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>
export type TourDecision = 'later' | 'closed'

const HALF_DAY_MS = 12 * 60 * 60 * 1000

/** Short one-way mark per user, so no account id is left in the browser. */
export function accountMark(userId: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < userId.length; i += 1) hash = Math.imul(hash ^ userId.charCodeAt(i), 0x01000193)
  return (hash >>> 0).toString(36)
}

export const tourStorageKey = (userId: string): string => `vector.tour.v1.${accountMark(userId)}`

function read(storage: StorageLike | null, key: string): string | null {
  try { return storage?.getItem(key) ?? null } catch { return null }
}

function write(storage: StorageLike | null, key: string, value: string) {
  try { storage?.setItem(key, value) } catch { /* blocked or full: the decision lasts until the page is reloaded */ }
}

// Used when the browser storage is blocked.
const remembered = new Map<string, TourDecision>()

export function rememberDecision(
  userId: string, decision: TourDecision, now: number, local: StorageLike | null, session: StorageLike | null,
) {
  const key = tourStorageKey(userId)
  remembered.set(key, decision)
  write(local, key, decision === 'closed' ? 'closed' : `later:${now}`)
  write(session, key, decision)
}

/** "Später" holds for this browser session and for at least half a day (a new tab is not a new visit). */
export function shouldOffer(
  userId: string, now: number, local: StorageLike | null, session: StorageLike | null,
): boolean {
  const key = tourStorageKey(userId)
  if (remembered.has(key) || read(session, key) !== null) return false
  const stored = read(local, key)
  if (stored === null) return true
  const later = /^later:(\d+)$/.exec(stored)
  return later !== null && now - Number(later[1]) >= HALF_DAY_MS
}

type FieldLike = {
  tagName: string
  type: string
  value: string
  selectedIndex?: number
  /** Part of an open form, e.g. "Lot hinzufügen". */
  inForm: boolean
}

const KEPT_TYPES = new Set(['text', 'search', 'number', 'textarea'])

/**
 * Something that leaving the page would drop: any open form, a used search
 * field, a filter that is not on its first option. Asking once too often is
 * harmless, losing an entry is not.
 */
export function isTouched(field: FieldLike): boolean {
  if (field.inForm) return field.type !== 'hidden'
  if (field.tagName === 'SELECT') return (field.selectedIndex ?? 0) > 0
  return KEPT_TYPES.has(field.type) && field.value !== ''
}

export function hasUserInput(root: ParentNode | null): boolean {
  if (!root) return false
  return [...root.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')]
    .some((field) => isTouched({
      tagName: field.tagName,
      type: field.type,
      value: field.value,
      selectedIndex: 'selectedIndex' in field ? field.selectedIndex : undefined,
      inForm: field.closest('form') !== null,
    }))
}

export type Box = { top: number; left: number; width: number; height: number }

/** Smallest box around all given boxes; invisible ones (no size) are ignored. */
export function unionBox(boxes: readonly Box[]): Box | null {
  const visible = boxes.filter((box) => box.width > 0 && box.height > 0)
  if (visible.length === 0) return null
  const top = Math.min(...visible.map((box) => box.top))
  const left = Math.min(...visible.map((box) => box.left))
  return {
    top, left,
    width: Math.max(...visible.map((box) => box.left + box.width)) - left,
    height: Math.max(...visible.map((box) => box.top + box.height)) - top,
  }
}

const GAP = 14
/** Up to this window width the card goes below the element instead of beside it. */
export const NARROW_WIDTH = 620

/**
 * Card position: beside the target if there is room, otherwise below, then
 * above, then at the bottom of the window. Always inside the window.
 */
export function placeCard(target: Box | null, card: { width: number; height: number }, view: { width: number; height: number }) {
  const maxLeft = Math.max(GAP, view.width - card.width - GAP)
  const maxTop = Math.max(GAP, view.height - card.height - GAP)
  const clampLeft = (left: number) => Math.min(Math.max(GAP, left), maxLeft)
  const clampTop = (top: number) => Math.min(Math.max(GAP, top), maxTop)
  if (!target) return { left: clampLeft((view.width - card.width) / 2), top: clampTop((view.height - card.height) / 2) }

  const right = target.left + target.width
  const bottom = target.top + target.height
  if (view.width > NARROW_WIDTH) {
    if (right + GAP + card.width + GAP <= view.width) return { left: right + GAP, top: clampTop(target.top) }
    if (target.left - GAP - card.width >= GAP) return { left: target.left - GAP - card.width, top: clampTop(target.top) }
  }
  if (bottom + GAP + card.height + GAP <= view.height) return { left: clampLeft(target.left), top: clampTop(bottom + GAP) }
  if (target.top - GAP - card.height >= GAP) return { left: clampLeft(target.left), top: clampTop(target.top - GAP - card.height) }
  return { left: clampLeft(target.left), top: maxTop }
}
