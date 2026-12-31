import { createOperationMemory } from './operation-memory'

// Unsaved lot entries. They live in the memory of this tab and belong to one
// account and one player: another player never sees them, another account
// discards them. An answer of the server changes the entry it was sent from,
// also when the person has moved on to another player in the meantime.

export type LotFields = {
  material: string; amount: string; unit: string; quality: string; locationId: string; isPrivate: boolean
}
export type LotResult = { ok: boolean; code: string }

export type LotDraft = {
  kind: 'add'
  fields: LotFields
  pending: boolean
  result: LotResult | null
  /** Ids of the changes sent from this entry: sending it again cannot book twice. */
  operations: ReturnType<typeof createOperationMemory>
}

/** Changed but unsaved values of one existing lot. */
export type EditDraft = {
  kind: 'edit'
  lotId: string
  material: string
  /** State of the lot the person was looking at. */
  revision: string | null
  values: { rawAmount: string; inputUnit: string; quality: string; locationId: string }
  pending: boolean
  failed: boolean
}

type Entry = { add?: LotDraft; edit?: EditDraft; saved?: boolean }
export type PausedDraft = { player: string; text: string; pending: boolean; failed: boolean }

let account: string | null = null
let entries = new Map<string, Entry>()
let version = 0
const listeners = new Set<() => void>()
/** Players whose inventory is on screen, with the number of pages showing it. */
const onScreen = new Map<string, number>()

function changed() {
  version += 1
  for (const listener of [...listeners]) listener()
}

export const hasContent = (fields: LotFields) => fields.material.trim() !== '' || fields.amount.trim() !== '' || fields.quality.trim() !== ''

function put(player: string, entry: Entry) {
  if (entry.add || entry.edit || entry.saved) entries.set(player, entry)
  else entries.delete(player)
  changed()
}

export const lotDrafts = {
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
  version: () => version,
  /** Another account starts empty; players that are no longer own ones lose their entries. */
  keepOnly(userId: string | null, players: readonly string[]) {
    const before = entries.size
    if (userId !== account) { entries = new Map(); account = userId }
    for (const player of [...entries.keys()]) if (!players.includes(player)) entries.delete(player)
    if (before !== entries.size) changed()
  },

  add: (player: string) => entries.get(player)?.add ?? null,
  openAdd(player: string, fields: LotFields) {
    put(player, { ...entries.get(player), saved: false, add: { kind: 'add', fields, pending: false, result: null, operations: createOperationMemory() } })
  },
  changeAdd(player: string, change: Partial<Omit<LotDraft, 'fields' | 'kind'>> & { fields?: Partial<LotFields> }) {
    const entry = entries.get(player)
    if (!entry?.add) return
    put(player, { ...entry, add: { ...entry.add, ...change, fields: { ...entry.add.fields, ...change.fields } } })
  },
  closeAdd(player: string) { put(player, { ...entries.get(player), add: undefined }) },

  edit: (player: string) => entries.get(player)?.edit ?? null,
  setEdit(player: string, edit: EditDraft) { put(player, { ...entries.get(player), saved: false, edit }) },
  changeEdit(player: string, lotId: string, change: Partial<Pick<EditDraft, 'pending' | 'failed'>>) {
    const entry = entries.get(player)
    if (entry?.edit?.lotId === lotId) put(player, { ...entry, edit: { ...entry.edit, ...change } })
  },
  closeEdit(player: string, lotId?: string) {
    const entry = entries.get(player)
    if (entry?.edit && (lotId === undefined || entry.edit.lotId === lotId)) put(player, { ...entry, edit: undefined })
  },

  /** The inventory of this player is shown until the returned function is called. An empty form is no draft and closes then. */
  show(player: string) {
    onScreen.set(player, (onScreen.get(player) ?? 0) + 1)
    lotDrafts.forgetSaved(player)
    return () => {
      onScreen.set(player, (onScreen.get(player) ?? 1) - 1)
      const add = entries.get(player)?.add
      if (!onScreen.get(player) && add && !add.pending && !hasContent(add.fields)) lotDrafts.closeAdd(player)
    }
  },
  isOnScreen: (player: string) => (onScreen.get(player) ?? 0) > 0,
  /** Saved after the person had left: nothing stays open, but it is said. */
  savedElsewhere(player: string) { put(player, { saved: true }) },
  forgetSaved(player: string) {
    const entry = entries.get(player)
    if (entry?.saved) put(player, { ...entry, saved: false })
  },
  discard(player: string) { put(player, {}) },
  hasOpen: (player: string | null) => {
    const entry = player === null ? undefined : entries.get(player)
    return Boolean(entry?.edit || (entry?.add && (entry.add.pending || hasContent(entry.add.fields))))
  },
  /** Everything that waits for another player than the one shown. */
  paused(shown: string | null): { drafts: PausedDraft[]; saved: string[] } {
    const drafts: PausedDraft[] = []
    const saved: string[] = []
    for (const [player, { add, edit, saved: done }] of entries) {
      if (player === shown) continue
      if (done) saved.push(player)
      if (add && (add.pending || hasContent(add.fields))) {
        const { material, amount, unit } = add.fields
        drafts.push({
          player, pending: add.pending, failed: add.result?.ok === false,
          text: [material.trim() || 'Neues Lot', [amount.trim(), amount.trim() && unit].filter(Boolean).join(' ')].filter(Boolean).join(', '),
        })
      }
      if (edit) drafts.push({ player, pending: edit.pending, failed: edit.failed, text: `Lot #${edit.lotId}, ${edit.material}` })
    }
    return { drafts, saved }
  },
}
