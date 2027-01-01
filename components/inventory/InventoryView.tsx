'use client'

import { useEffect, useRef, useState, useTransition, type MutableRefObject, type RefObject } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { submitInventoryLotDelete, submitInventoryLotPrivate } from '@/app/vector/inventory/actions'
import { useUnitPreference } from '@/components/layout/UnitPreference'
import { InventoryKpiStrip } from '@/components/inventory/InventoryKpiStrip'
import { InventoryCrewOverview } from '@/components/inventory/InventoryCrewOverview'
import { QualityChip, QualityLegend } from '@/components/quality/QualityChip'
import { EditInventoryLotForm } from '@/components/inventory/EditInventoryLotForm'
import { useInventoryKeys } from '@/components/inventory/useInventoryKeys'
import { KeyHelpDialog } from '@/components/inventory/KeyHelpDialog'
import { KeyHintBar } from '@/components/inventory/KeyHintBar'
import {
  CREW_PATH, buildReturnState, editLinkHref, parseEditMarker, parseReturnMarker, returnHref, saveReturnState, takeReturnState, withPlayer,
  type StorageLike,
} from '@/lib/inventory/inventory-return-state'
import { inventoryEditInitialValue } from '@/lib/inventory/inventory-edit-display'
import { INVENTORY_ERROR_MESSAGES, INVENTORY_SUCCESS_MESSAGES, type InventoryErrorCode, type InventorySuccessCode } from '@/lib/inventory/inventory-error-messages'
import type { InventoryLocationOption } from '@/lib/inventory/inventory-form-options'
import { formatQuantity, type UnitMode } from '@/lib/inventory/inventory-display'
import { materialPlayerCount, playerCountLabel } from '@/lib/inventory/inventory-crew-overview'
import type { InventoryRow } from '@/lib/inventory/inventory-result'
import {
  filterInventoryRows,
  sortInventoryRows,
  type InventorySort,
} from '@/lib/inventory/inventory-search-filter-sort'
import { depthLabel, materialAverageQuality, materialKindOf, qualityRange } from '@/lib/inventory/inventory-summary'
import { lotDrafts } from '@/lib/inventory/lot-drafts'
import { visibilityLabel, visibilityText } from '@/lib/inventory/inventory-visibility'
import { keptFilters } from '@/lib/players/player-view-store'
import type { MaterialUnits } from '@/lib/inventory/material-units'
import { createOperationMemory, isUnconfirmed } from '@/lib/inventory/operation-memory'

function groupBy(rows: InventoryRow[], key: (row: InventoryRow) => string) {
  const groups = new Map<string, InventoryRow[]>()
  for (const row of rows) {
    const id = key(row)
    const group = groups.get(id)
    if (group) group.push(row)
    else groups.set(id, [row])
  }
  return [...groups.values()].sort((a, b) => key(a[0]).localeCompare(key(b[0]), 'de'))
}

const materialKind = materialKindOf

/** Summary of the rows of ONE material (material row, or location row inside a material). */
function Summary({ rows, units, mode, showPlayers = false }: { rows: InventoryRow[]; units: MaterialUnits; mode: UnitMode; showPlayers?: boolean }) {
  const kind = materialKind(units, rows[0].material)
  const average = materialAverageQuality(rows, kind)
  const range = qualityRange(rows)
  const privateLots = rows.filter((row) => row.is_private).length
  return <span className="inventory-summary">
    <strong>{formatQuantity(rows, kind, mode)}</strong>
    <span><abbr title="Durchschnittsqualität, nach Menge gewichtet">Ø</abbr> {average === null ? '–' : <QualityChip quality={average} />}</span>
    {range && <span><QualityChip quality={range.min} /> – <QualityChip quality={range.max} /></span>}
    {showPlayers && <span>{playerCountLabel(materialPlayerCount(rows))}</span>}
    <span>{rows.length} {rows.length === 1 ? 'Lot' : 'Lots'}</span>
    {privateLots > 0 && <span>{privateLots} privat</span>}
  </span>
}

/** A collapsible group whose open state lives in the view (needed for the depth indicator and the anchor jump). */
function Group({ id, open, selected, onOpenChange, title, summary, children }: {
  id: string
  selected: boolean
  open: ReadonlySet<string>
  onOpenChange: (id: string, open: boolean) => void
  title: string
  summary: React.ReactNode
  children: React.ReactNode
}) {
  return <details className="inventory-group" open={open.has(id)} onToggle={(event) => onOpenChange(id, event.currentTarget.open)}>
    <summary data-key-selected={selected ? 'true' : undefined}><span>{title}</span>{summary}</summary>
    {children}
  </details>
}

type Editing = {
  page: 'own' | 'crew'
  locations: InventoryLocationOption[] | null
  editingLotId: string | null
  deletingLotId: string | null
  deleteCancelRef: RefObject<HTMLButtonElement | null>
  editTriggerRefs: MutableRefObject<Map<string, HTMLButtonElement>>
  deleteTriggerRefs: MutableRefObject<Map<string, HTMLButtonElement>>
  /** Lot to highlight briefly after an anchor jump. */
  highlightLotId: string | null
  /** Entry selected with the keys W / S (section 13.1); a lot key is `lot:<id>`. */
  selectedKey: string | null
  pending: boolean
  refreshing: boolean
  setPending: (pending: boolean) => void
  start: (id: string) => void
  /** The editor was opened through the edit symbol on Crew-Inventar: saving or cancelling it leads back to Crew-Inventar. */
  startFromCrew: (id: string) => void
  /** Crew page only: remember the position before the jump to Mein Inventar. */
  rememberPosition: (lotId: string) => void
  cancel: () => void
  success: (code: 'LOT_UPDATED' | 'LOT_MERGED') => void
  /** The lot on screen may be out of date: read it again. */
  reload: () => void
  startDelete: (id: string) => void
  cancelDelete: () => void
  confirmDelete: (row: InventoryRow) => void
  setPrivate: (row: InventoryRow, isPrivate: boolean) => void
}

const lotKey = (row: InventoryRow) => `lot:${row.inventory_id}`

/** sessionStorage can be missing or throw (private mode, blocked): then there is simply no saved position. */
function sessionStore(): StorageLike | null {
  try { return window.sessionStorage } catch { return null }
}

function Lots({ rows, units, mode, editing }: { rows: InventoryRow[]; units: MaterialUnits; mode: UnitMode; editing: Editing }) {
  const own = editing.page === 'own'
  return <div className="vector-inventory-table" role="region" aria-label="Lots" tabIndex={0}>
    {/* On small screens every lot is a card (CSS). The roles keep it a table for screen readers there. */}
    <table role="table">
      <thead role="rowgroup"><tr role="row">{['Lot', 'Spieler', 'Menge', 'Qualität', 'Lagerort', ...(own ? ['Sichtbarkeit'] : []), 'Aktion'].map((name) =>
        <th key={name} scope="col" role="columnheader">{name}</th>)}</tr></thead>
      <tbody role="rowgroup">{rows.map((row) => {
        const initial = inventoryEditInitialValue(row, materialKind(units, row.material))
        const canEdit = own && row.own && initial && editing.locations
        const canDelete = own && row.own
        const kind = materialKind(units, row.material)
        const quantity = kind ? formatQuantity([row], kind, mode) : `${row.amount} (Einheit unbekannt)`
        return <tr key={row.inventory_id} role="row" id={`lot-${row.inventory_id}`} className={editing.highlightLotId === row.inventory_id ? 'inventory-lot--highlight' : undefined}
          data-key-selected={editing.selectedKey === lotKey(row) ? 'true' : undefined}>
          {editing.editingLotId === row.inventory_id && canEdit && editing.locations
            ? <td role="cell" data-cell="editor" colSpan={own ? 7 : 6}><EditInventoryLotForm key={row.inventory_id} player={row.player_id ?? ''} row={row} initial={initial} locations={editing.locations}
                pending={editing.pending} setPending={editing.setPending} onCancel={editing.cancel} onSuccess={editing.success} onReload={editing.reload} /></td>
            : <>
              <td role="cell" data-cell="lot"><span className="inventory-lot__label" aria-hidden="true">Lot </span>#{row.inventory_id}</td><td role="cell" data-cell="player">{row.player_name}</td>
              <td role="cell" data-cell="amount">{quantity}</td>
              <td role="cell" data-cell="quality"><QualityChip quality={row.quality} /></td>
              <td role="cell" data-cell="location"><span className="inventory-lot__label" aria-hidden="true">Lagerort: </span>{row.location_name}</td>
              {own && <td role="cell" data-cell="private"><button type="button" role="switch" className="inventory-private" aria-checked={row.is_private === true}
                aria-label={`Lot #${row.inventory_id} (${row.material}) privat`} aria-disabled={editing.pending || editing.refreshing || undefined}
                title={visibilityText(row.is_private === true)}
                onClick={() => editing.setPrivate(row, row.is_private !== true)}>{visibilityLabel(row.is_private === true)}</button></td>}
              <td role="cell" data-cell="actions" data-asking={editing.deletingLotId === row.inventory_id || undefined}>{editing.deletingLotId === row.inventory_id && canDelete
                ? <div role="group" aria-labelledby={`delete-question-${row.inventory_id}`}>
                    <p id={`delete-question-${row.inventory_id}`}>Lot #{row.inventory_id} ({row.material}) löschen? {quantity}, Qualität {row.quality}, {row.location_name}</p>
                    <button type="button" ref={editing.deleteCancelRef} aria-describedby={`delete-question-${row.inventory_id}`} disabled={editing.pending} onClick={editing.cancelDelete}>Abbrechen</button>
                    <button type="button" aria-describedby={`delete-question-${row.inventory_id}`} disabled={editing.pending} onClick={() => editing.confirmDelete(row)}>Löschen</button>
                  </div>
                : <>
                    {canEdit && <button type="button" ref={(element) => {
                      if (element) editing.editTriggerRefs.current.set(row.inventory_id, element)
                      else editing.editTriggerRefs.current.delete(row.inventory_id)
                    }} disabled={editing.pending} onClick={() => editing.start(row.inventory_id)}>Bearbeiten</button>}
                    {canDelete && <button type="button" ref={(element) => {
                      if (element) editing.deleteTriggerRefs.current.set(row.inventory_id, element)
                      else editing.deleteTriggerRefs.current.delete(row.inventory_id)
                    }} disabled={editing.pending} onClick={() => editing.startDelete(row.inventory_id)}>Löschen</button>}
                    {!own && (row.own
                      ? <Link className="inventory-edit-link" href={editLinkHref(row.inventory_id, row.player_id)} aria-label="In Mein Inventar bearbeiten" title="In Mein Inventar bearbeiten"
                          onClick={() => editing.rememberPosition(row.inventory_id)}
                          onKeyDown={(event) => { if (event.key === ' ') event.preventDefault() }}
                          onKeyUp={(event) => { if (event.key === ' ') event.currentTarget.click() }}><span aria-hidden="true">✎</span></Link>
                      : <span>Nur ansehen</span>)}
                  </>}</td>
            </>}
        </tr>
      })}</tbody>
    </table>
  </div>
}

const NO_FILTERS: { view: 'GLOBAL' | 'LOCATION'; query: string; qualityMin: string; qualityMax: string; sort: InventorySort } =
  { view: 'GLOBAL', query: '', qualityMin: '', qualityMax: '', sort: 'MATERIAL_ASC' }

export function InventoryView({ rows, units, metadataAvailable, page, player, locations: locationOptions, label }: {
  rows: InventoryRow[]
  units: MaterialUnits
  metadataAvailable: boolean
  /** Mein Inventar changes own lots; Crew-Inventar is strictly read-only. */
  page: 'own' | 'crew'
  /** Player named in the address, kept on the way to the other page. */
  player: string | null
  locations: InventoryLocationOption[] | null
  /** Accessible name of the page section ("Mein Inventar" / "Crew-Inventar"). */
  label: string
}) {
  // A change of the player keeps search, quality, order and view. Names of players and places belong to the old list.
  const [kept] = useState(() => keptFilters.take(`inventory-${page}`, NO_FILTERS))
  const [view, setView] = useState(kept.view)
  const [query, setQuery] = useState(kept.query)
  const [playerFilter, setPlayerFilter] = useState('')
  const [locationFilter, setLocationFilter] = useState('')
  const [qualityMin, setQualityMin] = useState(kept.qualityMin)
  const [qualityMax, setQualityMax] = useState(kept.qualityMax)
  const [sort, setSort] = useState<InventorySort>(kept.sort)
  useEffect(() => {
    keptFilters.save(`inventory-${page}`, { view, query, qualityMin, qualityMax, sort })
  }, [page, view, query, qualityMin, qualityMax, sort])
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [editingLotId, setEditingLotId] = useState<string | null>(null)
  const [deletingLotId, setDeletingLotId] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set())
  const [highlightLotId, setHighlightLotId] = useState<string | null>(null)
  // Lot whose editor was opened through the Crew edit symbol; saving or cancelling it leads back to Crew-Inventar.
  const [returnLotId, setReturnLotId] = useState<string | null>(null)
  const [pendingScroll, setPendingScroll] = useState<number | null>(null)
  const [success, setSuccess] = useState<InventorySuccessCode | null>(null)
  const [error, setError] = useState<InventoryErrorCode | null>(null)
  const changePending = useRef(false)
  const [operations] = useState(() => createOperationMemory())
  // Until the changed list is on screen the switch still shows the old visibility and must not be used.
  const [refreshing, startRefresh] = useTransition()
  const deleteCancelRef = useRef<HTMLButtonElement>(null)
  const editTriggerRefs = useRef(new Map<string, HTMLButtonElement>())
  const restoreEditFocusId = useRef<string | null>(null)
  const deleteTriggerRefs = useRef(new Map<string, HTMLButtonElement>())
  const restoreDeleteFocusId = useRef<string | null>(null)
  const router = useRouter()
  useEffect(() => {
    if (editingLotId === null && restoreEditFocusId.current !== null) {
      editTriggerRefs.current.get(restoreEditFocusId.current)?.focus()
      restoreEditFocusId.current = null
    }
  }, [editingLotId])
  useEffect(() => {
    if (deletingLotId !== null) {
      deleteCancelRef.current?.focus()
    } else if (restoreDeleteFocusId.current !== null) {
      deleteTriggerRefs.current.get(restoreDeleteFocusId.current)?.focus()
      restoreDeleteFocusId.current = null
    }
  }, [deletingLotId])
  // The lot being edited or deleted is gone (deleted or joined elsewhere): end that state, or the keys stay blocked.
  useEffect(() => {
    if (pending) return
    const gone = (id: string | null) => id !== null && !rows.some((row) => row.inventory_id === id)
    if (!gone(editingLotId) && !gone(deletingLotId)) return
    setReturnLotId(null)
    setEditingLotId(null)
    setDeletingLotId(null)
    setError('LOT_NOT_FOUND')
    if (editingLotId !== null && rows[0]?.player_id) lotDrafts.closeEdit(rows[0].player_id, editingLotId)
  }, [rows, editingLotId, deletingLotId, pending])
  /** One change of one lot at a time, based on the revision on screen. */
  async function change(
    row: InventoryRow, fields: Record<string, string>, failed: InventoryErrorCode,
    send: (data: FormData) => Promise<{ ok: true; code: InventorySuccessCode } | { ok: false; code: InventoryErrorCode }>,
  ) {
    if (pending || refreshing || changePending.current) return
    changePending.current = true
    setPending(true)
    setSuccess(null)
    setError(null)
    const values = { inventoryId: row.inventory_id, revision: row.revision ?? '', ...fields }
    const data = new FormData()
    for (const [name, value] of Object.entries(values)) data.set(name, value)
    data.set('operation', operations.idFor(JSON.stringify([failed, values])))
    try {
      const result = await send(data)
      if (result.ok) {
        setDeletingLotId(null)
        setSuccess(result.code)
      } else setError(result.code)
      if (result.ok || !isUnconfirmed(result.code)) operations.answered()
    } catch (error) {
      console.error('Inventory lot change failed', error)
      setError(failed)
    } finally {
      changePending.current = false
      setPending(false)
    }
    startRefresh(() => router.refresh())
  }
  const confirmDelete = (row: InventoryRow) => {
    if (deletingLotId === row.inventory_id) void change(row, {}, 'DELETE_FAILED', submitInventoryLotDelete)
  }
  const setPrivate = (row: InventoryRow, isPrivate: boolean) =>
    void change(row, { private: String(isPrivate) }, 'UPDATE_FAILED', submitInventoryLotPrivate)
  const setGroupOpen = (id: string, open: boolean) => setOpenGroups((previous) => {
    if (previous.has(id) === open) return previous
    const next = new Set(previous)
    if (open) next.add(id)
    else next.delete(id)
    return next
  })
  // Anchor jump (/vector/inventory#lot-<id>): open the groups that contain the
  // lot in both views, then scroll to it and highlight it briefly. A hash for
  // an unknown lot does nothing.
  const anchorHandled = useRef(false)
  const [anchorLotId, setAnchorLotId] = useState<string | null>(null)
  useEffect(() => {
    if (anchorHandled.current) return
    anchorHandled.current = true
    const match = /^#lot-([1-9]\d*)$/.exec(window.location.hash)
    const row = match ? rows.find((candidate) => candidate.inventory_id === match[1]) : undefined
    if (!row) return
    setOpenGroups(new Set([
      `G:m:${row.material}`,
      `L:m:${row.material}`,
      `L:l:${row.material}|${row.location_id}`,
    ]))
    setAnchorLotId(row.inventory_id)
  }, [rows])
  useEffect(() => {
    if (anchorLotId === null) return
    document.getElementById(`lot-${anchorLotId}`)?.scrollIntoView({ block: 'center' })
    setHighlightLotId(anchorLotId) // the highlight fades out by CSS animation, no timer
  }, [anchorLotId])
  const { mode } = useUnitPreference()
  const materials = (entries: InventoryRow[]) => groupBy(entries, (row) => row.material)
  const locations = (entries: InventoryRow[]) => groupBy(entries, (row) => row.location_id)
  const players = [...new Set(rows.map((row) => row.player_name))]
    .sort((a, b) => a.localeCompare(b, 'de', { sensitivity: 'base' }))
  const filterLocations = [...new Map(
    rows.map((row) => [row.location_id, row.location_name] as const),
  ).entries()].sort((a, b) => a[1].localeCompare(b[1], 'de', { sensitivity: 'base' }))
  const parsedQualityMin = /^(?:0|[1-9]\d{0,2}|1000)$/.test(qualityMin) ? Number(qualityMin) : null
  const parsedQualityMax = /^(?:0|[1-9]\d{0,2}|1000)$/.test(qualityMax) ? Number(qualityMax) : null
  const visibleRows = sortInventoryRows(filterInventoryRows(rows, {
    query,
    player: playerFilter,
    locationId: locationFilter,
    qualityMin: parsedQualityMin,
    qualityMax: parsedQualityMax,
  }), sort)
  const materialGroups = materials(visibleRows)
  const materialOpen = materialGroups.some((group) => openGroups.has(`${view === 'GLOBAL' ? 'G' : 'L'}:m:${group[0].material}`))
  const locationOpen = view === 'LOCATION' && materialGroups.some((group) =>
    openGroups.has(`L:m:${group[0].material}`) &&
    locations(group).some((locationRows) => openGroups.has(`L:l:${group[0].material}|${locationRows[0].location_id}`)))

  // Named on the folded filters, so a shortened list is never a surprise.
  const activeFilters = [playerFilter, locationFilter, qualityMin, qualityMax, sort === 'MATERIAL_ASC' ? '' : sort]
    .filter((value) => value !== '').length

  const resetFilters = () => {
    setQuery('')
    setPlayerFilter('')
    setLocationFilter('')
    setQualityMin('')
    setQualityMax('')
    setSort('MATERIAL_ASC')
  }
  // Entries of the list below a path of entered groups, in the order they are drawn (keys W / S / D / F / A).
  const groupPrefix = view === 'GLOBAL' ? 'G' : 'L'
  const materialKey = (rowsOfMaterial: InventoryRow[]) => `${groupPrefix}:m:${rowsOfMaterial[0].material}`
  const locationKey = (rowsOfLocation: InventoryRow[]) => `L:l:${rowsOfLocation[0].material}|${rowsOfLocation[0].location_id}`
  const childKeys = (path: readonly string[]): string[] | null => {
    if (path.length === 0) return materialGroups.map(materialKey)
    const material = materialGroups.find((group) => materialKey(group) === path[0])
    if (!material) return null
    if (path.length === 1) return view === 'GLOBAL' ? material.map(lotKey) : locations(material).map(locationKey)
    if (view === 'GLOBAL' || path.length > 2) return null
    const location = locations(material).find((group) => locationKey(group) === path[1])
    return location ? location.map(lotKey) : null
  }
  // The lot an edit may start on: own lot, same condition as the "Bearbeiten" button (canEdit). Never on the Crew page.
  const editableLotId = (key: string | null): string | null => {
    if (key === null || page !== 'own' || !locationOptions) return null
    const row = visibleRows.find((candidate) => lotKey(candidate) === key)
    if (!row?.own) return null
    return inventoryEditInitialValue(row, materialKind(units, row.material)) ? row.inventory_id : null
  }
  const { selectedKey, path: keyPath, reveal } = useInventoryKeys({
    childKeys,
    openGroups,
    setGroupOpen,
    inlineEditActive: editingLotId !== null,
    transientActive: deletingLotId !== null,
    cancelEdit: () => editing.cancel(),
    cancelTransient: () => editing.cancelDelete(),
    blocked: pending,
    resetFilters,
    onEdit: (key) => {
      const id = editableLotId(key)
      if (id === null) return false
      editing.start(id)
      return true
    },
  })

  // The player whose lots can be edited here; unsaved values are kept for them.
  const owner = page === 'own' ? rows[0]?.player_id ?? null : null
  const dropEdit = (exceptLotId?: string) => {
    const waiting = owner === null ? null : lotDrafts.edit(owner)
    if (owner !== null && waiting && waiting.lotId !== exceptLotId) lotDrafts.closeEdit(owner)
  }

  const editing: Editing = {
    page, locations: locationOptions, highlightLotId, selectedKey, editingLotId, deletingLotId, deleteCancelRef, editTriggerRefs, deleteTriggerRefs, pending, refreshing, setPending,
    start: (id) => { dropEdit(id); setSuccess(null); setError(null); setDeletingLotId(null); setReturnLotId(null); setEditingLotId(id) },
    startFromCrew: (id) => { editing.start(id); setReturnLotId(id) },
    rememberPosition: (lotId) => {
      saveReturnState(sessionStore(), lotId, buildReturnState({
        view, open: [...openGroups], path: keyPath, selected: selectedKey, scrollY: window.scrollY,
      }, Date.now()))
    },
    cancel: () => { dropEdit(); restoreEditFocusId.current = editingLotId; setEditingLotId(null) },
    success: (code) => { setEditingLotId(null); setSuccess(code); router.refresh() },
    reload: () => router.refresh(),
    startDelete: (id) => { dropEdit(); setSuccess(null); setError(null); setEditingLotId(null); setReturnLotId(null); setDeletingLotId(id) },
    cancelDelete: () => { restoreDeleteFocusId.current = deletingLotId; setDeletingLotId(null); setError(null) },
    confirmDelete,
    setPrivate,
  }
  // On mount, once: the two ways a page is entered through the Crew round trip. The latest closure is kept in a ref
  // so the mount effect needs no dependency list.
  const onMount = useRef<() => void>(() => {})
  useEffect(() => {
    onMount.current = () => {
      if (page === 'own') {
        // Mein Inventar, opened through the Crew symbol: select the lot and open its editor (same start as the button).
        // Only with the marker and an own, editable lot; otherwise nothing opens.
        const lotId = parseEditMarker(window.location.search, window.location.hash)
        const row = lotId === null ? undefined : rows.find((candidate) => candidate.inventory_id === lotId)
        if (lotId !== null && row && editableLotId(lotKey(row)) !== null) {
          reveal([`G:m:${row.material}`], lotKey(row))
          editing.startFromCrew(lotId)
          return
        }
        // Coming back to a player with a paused change: open it again.
        const waiting = owner === null ? null : lotDrafts.edit(owner)
        const paused = waiting && rows.find((candidate) => candidate.inventory_id === waiting.lotId)
        if (paused && editableLotId(lotKey(paused)) !== null) {
          setOpenGroups(new Set([`G:m:${paused.material}`]))
          reveal([`G:m:${paused.material}`], lotKey(paused))
          editing.start(paused.inventory_id)
        } else if (waiting && owner !== null) {
          lotDrafts.closeEdit(owner)
          setError('LOT_NOT_FOUND')
        }
      }
      if (page === 'crew') {
        // Crew-Inventar, coming back: restore open groups, selection and scroll once; then forget the saved position.
        const lotId = parseReturnMarker(window.location.search)
        if (lotId === null) return
        try { window.history.replaceState(window.history.state, '', withPlayer(CREW_PATH, player)) } catch { /* the marker may stay in the URL */ }
        const state = takeReturnState(sessionStore(), lotId, Date.now())
        if (state === null) return
        setView(state.view)
        setOpenGroups(new Set(state.open))
        reveal(state.path, state.selected)
        setPendingScroll(state.scrollY)
      }
    }
  })
  const mounted = useRef(false)
  useEffect(() => {
    if (mounted.current) return // React strict mode runs mount effects twice in development
    mounted.current = true
    onMount.current()
  }, [])
  // Way back: the editor opened through the Crew symbol ends by saving or cancelling (every other way to end an
  // edit clears `returnLotId` first). Then Crew-Inventar restores the saved position (once, see above).
  const previousEditingLotId = useRef<string | null>(null)
  useEffect(() => {
    const previous = previousEditingLotId.current
    previousEditingLotId.current = editingLotId
    if (previous !== null && editingLotId === null && returnLotId === previous) {
      setReturnLotId(null)
      router.replace(returnHref(previous, player))
    }
  }, [editingLotId, returnLotId, player, router])
  // The groups are open in the DOM after the render that set `pendingScroll`.
  useEffect(() => {
    if (pendingScroll === null) return
    window.scrollTo(0, pendingScroll)
    setPendingScroll(null)
  }, [pendingScroll])

  return <section className="inventory-view" aria-label={label}>
    <div role="status">{success ? INVENTORY_SUCCESS_MESSAGES[success] : null}</div>
    {error && <div role="alert">{INVENTORY_ERROR_MESSAGES[error]}</div>}
    <div className="inventory-view__controls" role="group" aria-label="Inventar-Ansicht">
      <button type="button" disabled={pending} aria-pressed={view === 'GLOBAL'} onClick={() => { setEditingLotId(null); setReturnLotId(null); setDeletingLotId(null); setError(null); setView('GLOBAL') }}>GLOBAL</button>
      <button type="button" disabled={pending} aria-pressed={view === 'LOCATION'} onClick={() => { setEditingLotId(null); setReturnLotId(null); setDeletingLotId(null); setError(null); setView('LOCATION') }}>LAGERORT</button>
    </div>
    {!metadataAvailable && <p role="status">LIVE Materialdaten nicht verfügbar; Einheiten sind unbekannt.</p>}
    <InventoryKpiStrip rows={visibleRows} units={units} crew={page === 'crew'} />
    {page === 'crew' && <InventoryCrewOverview rows={visibleRows} units={units} />}
    <div className="inventory-filter-controls" role="group" data-expanded={filtersOpen} aria-label="Inventar durchsuchen, filtern und sortieren">
      <div className="inventory-filter-controls__field inventory-filter-controls__search">
        <label htmlFor="inventory-search">Suche</label>
        <input
          id="inventory-search"
          type="search"
          value={query}
          placeholder="Material, Spieler oder Lagerort"
          disabled={pending}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      {/* Small screens only: everything but the search is folded away until asked for. */}
      <button type="button" className="inventory-filter-controls__toggle" aria-expanded={filtersOpen}
        onClick={() => setFiltersOpen((open) => !open)}>
        Filter und Sortierung{activeFilters > 0 ? ` (${activeFilters} aktiv)` : ''}
      </button>

      <div className="inventory-filter-controls__field">
        <label htmlFor="inventory-player-filter">Spieler</label>
        <select
          id="inventory-player-filter"
          value={playerFilter}
          disabled={pending}
          onChange={(event) => setPlayerFilter(event.target.value)}
        >
          <option value="">Alle Spieler</option>
          {players.map((player) => <option key={player} value={player}>{player}</option>)}
        </select>
      </div>

      <div className="inventory-filter-controls__field">
        <label htmlFor="inventory-location-filter">Lagerort</label>
        <select
          id="inventory-location-filter"
          value={locationFilter}
          disabled={pending}
          onChange={(event) => setLocationFilter(event.target.value)}
        >
          <option value="">Alle Lagerorte</option>
          {filterLocations.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </div>

      <div className="inventory-filter-controls__field">
        <label htmlFor="inventory-quality-min">Qualität von</label>
        <input
          id="inventory-quality-min"
          inputMode="numeric"
          value={qualityMin}
          placeholder="0"
          disabled={pending}
          aria-invalid={qualityMin !== '' && parsedQualityMin === null}
          onChange={(event) => setQualityMin(event.target.value)}
        />
      </div>

      <div className="inventory-filter-controls__field">
        <label htmlFor="inventory-quality-max">Qualität bis</label>
        <input
          id="inventory-quality-max"
          inputMode="numeric"
          value={qualityMax}
          placeholder="1000"
          disabled={pending}
          aria-invalid={qualityMax !== '' && parsedQualityMax === null}
          onChange={(event) => setQualityMax(event.target.value)}
        />
      </div>

      <div className="inventory-filter-controls__field">
        <label htmlFor="inventory-sort">Sortierung</label>
        <select
          id="inventory-sort"
          value={sort}
          disabled={pending}
          onChange={(event) => setSort(event.target.value as InventorySort)}
        >
          <option value="MATERIAL_ASC">Material A–Z</option>
          <option value="MATERIAL_DESC">Material Z–A</option>
          <option value="LOCATION_ASC">Lagerort A–Z</option>
          <option value="LOCATION_DESC">Lagerort Z–A</option>
          <option value="QUALITY_ASC">Qualität aufsteigend</option>
          <option value="QUALITY_DESC">Qualität absteigend</option>
          <option value="UPDATED_DESC">Zuletzt aktualisiert</option>
          <option value="UPDATED_ASC">Älteste Aktualisierung</option>
        </select>
      </div>

      <button
        type="button"
        disabled={pending}
        onClick={resetFilters}
      >
        Filter zurücksetzen
      </button>
      <KeyHelpDialog />
    </div>

    <p className="inventory-filter-result" role="status">
      {visibleRows.length} von {rows.length} {rows.length === 1 ? 'Lot' : 'Lots'}
    </p>
    <QualityLegend />

    {visibleRows.length === 0
      ? <p className="inventory-filter-empty">Keine Treffer für diesen Filter. Mit „Filter zurücksetzen“ (Taste R) siehst du wieder alle Lots.</p>
      : null}

    {view === 'LOCATION' && rows.length > 0 && rows.every((row) => row.location_name === 'Unbekannt') &&
      <p className="inventory-filter-empty" role="status">
        Alle Lots liegen in „Unbekannt“, deshalb zeigt die Ansicht „Lagerort“ nichts anderes als „Global“.
        {page === 'own' && locationOptions ? ' Wähle bei deinen Lots über „Bearbeiten“ einen Lagerort.' : ' Die Besitzer können den Lagerort in „Mein Inventar“ ändern.'}
      </p>}

    {visibleRows.length > 0 && <p className="inventory-depth" role="status">{depthLabel(view, materialOpen, locationOpen)}</p>}

    {view === 'GLOBAL'
      ? materialGroups.map((materialRows) => <Group key={materialRows[0].material} id={`G:m:${materialRows[0].material}`} selected={selectedKey === materialKey(materialRows)}
          open={openGroups} onOpenChange={setGroupOpen} title={materialRows[0].material}
          summary={<Summary rows={materialRows} units={units} mode={mode} showPlayers={page === 'crew'} />}>
          <Lots rows={materialRows} units={units} mode={mode} editing={editing} />
        </Group>)
      : materialGroups.map((materialRows) => <Group key={materialRows[0].material} id={`L:m:${materialRows[0].material}`} selected={selectedKey === materialKey(materialRows)}
          open={openGroups} onOpenChange={setGroupOpen} title={materialRows[0].material}
          summary={<Summary rows={materialRows} units={units} mode={mode} showPlayers={page === 'crew'} />}>
          <div className="inventory-group__children">
            {locations(materialRows).map((locationRows) => <Group key={locationRows[0].location_id}
              id={`L:l:${materialRows[0].material}|${locationRows[0].location_id}`} selected={selectedKey === locationKey(locationRows)}
              open={openGroups} onOpenChange={setGroupOpen} title={locationRows[0].location_name}
              summary={<Summary rows={locationRows} units={units} mode={mode} />}>
              <Lots rows={locationRows} units={units} mode={mode} editing={editing} />
            </Group>)}
          </div>
        </Group>)}
    <KeyHintBar page={page} inlineEditorActive={editingLotId !== null} deleteConfirmOpen={deletingLotId !== null} ownLotSelected={editableLotId(selectedKey) !== null}
      groupSelected={selectedKey !== null && !selectedKey.startsWith('lot:') && page === 'own' && locationOptions !== null} />
  </section>
}
