'use client'

import { useEffect, useRef, useSyncExternalStore, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { submitInventoryLot } from '@/app/vector/inventory/actions'
import { INVENTORY_ERROR_MESSAGES, INVENTORY_SUCCESS_MESSAGES, type InventoryErrorCode } from '@/lib/inventory/inventory-error-messages'
import type { InventoryLocationOption } from '@/lib/inventory/inventory-form-options'
import { lotDrafts, type LotFields } from '@/lib/inventory/lot-drafts'
import { visibilityText } from '@/lib/inventory/inventory-visibility'
import type { AddInventoryLotResult } from '@/lib/inventory/inventory-write'
import { findMaterial, type MaterialUnits } from '@/lib/inventory/material-search'
import { isUnconfirmed } from '@/lib/inventory/operation-memory'

function errorField(code: InventoryErrorCode): string | null {
  if (code.startsWith('MATERIAL_')) return 'material'
  if (code.startsWith('AMOUNT_')) return 'rawAmount'
  if (code.startsWith('UNIT_')) return 'inputUnit'
  if (code.startsWith('QUALITY_')) return 'quality'
  if (code.startsWith('LOCATION_')) return 'locationId'
  return null
}

const VOLUME_UNITS = ['SCU', 'cSCU', 'mSCU', 'µSCU']
const emptyFields = (locationId: string): LotFields =>
  ({ material: '', amount: '', unit: '', quality: '', locationId, isPrivate: false })

/** The chosen unit if it fits the material, otherwise the first one that does. */
function unitFor(units: MaterialUnits, material: string, unit: string) {
  const known = findMaterial(units, material)
  const kind = known === null ? undefined : units[known]
  const choices = kind === 'count' ? ['COUNT'] : kind === 'volume' ? VOLUME_UNITS : []
  return choices.includes(unit) ? unit : choices[0] ?? ''
}

/**
 * Quick entry for ONE player. The page gives it that player's id as key, and
 * the entry belongs to that player: it never moves to another one. It stays
 * open after saving: material, amount and quality are cleared for the next
 * entry, location and visibility stay.
 */
export function AddInventoryLotForm({ player, units, locations, fallbackLocationId }: {
  player: { id: string; handle: string }
  units: MaterialUnits
  locations: InventoryLocationOption[]
  fallbackLocationId: string
}) {
  // The entry is kept outside the form, bound to this player: it waits while the
  // person looks at another player, and an answer that arrives then still reaches it.
  const draft = useSyncExternalStore(lotDrafts.subscribe, () => lotDrafts.add(player.id), () => null)
  const open = draft !== null
  const { material, amount, unit, quality, locationId, isPrivate } = draft?.fields ?? emptyFields(fallbackLocationId)
  const pending = draft?.pending ?? false
  const result = draft?.result as AddInventoryLotResult | null | undefined
  const change = (fields: Partial<LotFields>) => lotDrafts.changeAdd(player.id, { fields })
  const addTriggerRef = useRef<HTMLButtonElement>(null)
  const materialRef = useRef<HTMLInputElement>(null)
  const router = useRouter()
  const known = findMaterial(units, material)
  const kind = known === null ? undefined : units[known]
  const chosenUnit = unitFor(units, material, unit)
  const field = result && !result.ok ? errorField(result.code) : null
  const message = result ? (result.ok ? INVENTORY_SUCCESS_MESSAGES[result.code] : INVENTORY_ERROR_MESSAGES[result.code]) : null
  const ambiguous = result && !result.ok && result.code === 'LOT_TARGET_AMBIGUOUS'
  const errorProps = (name: string) => ({
    'aria-invalid': field === name || undefined,
    'aria-describedby': field === name ? `lot-${name}-error` : undefined,
  })
  const fieldError = (name: string) => field === name
    ? <span id={`lot-${name}-error`}>{message}</span>
    : null

  useEffect(() => lotDrafts.show(player.id), [player.id])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const current = lotDrafts.add(player.id)
    if (!current || current.pending) return
    if (known === null) {
      lotDrafts.changeAdd(player.id, { result: { ok: false, code: material.trim() ? 'MATERIAL_UNKNOWN' : 'MATERIAL_REQUIRED' } })
      materialRef.current?.focus()
      return
    }
    const { operations } = current
    const data = new FormData(event.currentTarget)
    const submitter = (event.nativeEvent as SubmitEvent).submitter
    data.set('player', player.id)
    data.set('material', known)
    data.set('private', String(isPrivate))
    data.set('separate', String(submitter?.getAttribute('name') === 'separate'))
    data.set('operation', operations.idFor(JSON.stringify([...data.entries()])))
    lotDrafts.changeAdd(player.id, { pending: true })
    try {
      const next = await submitInventoryLot(data)
      if (next.ok || !isUnconfirmed(next.code)) operations.answered()
      if (next.ok) {
        lotDrafts.changeAdd(player.id, { pending: false, result: next, fields: { material: '', amount: '', quality: '' } })
        if (lotDrafts.isOnScreen(player.id)) requestAnimationFrame(() => document.getElementById('lot-material')?.focus())
        else lotDrafts.savedElsewhere(player.id)
      } else {
        lotDrafts.changeAdd(player.id, { pending: false, result: next })
        // The player is no longer an own one: header and page are read again.
        if (isUnconfirmed(next.code) || next.code === 'PLAYER_NOT_ALLOWED') router.refresh()
      }
    } catch (error) {
      console.error('Inventory lot submission failed', error)
      lotDrafts.changeAdd(player.id, { pending: false, result: { ok: false, code: 'INSERT_FAILED' } })
      router.refresh()
    }
  }

  return <section className="inventory-add" aria-label="Lot zum Inventar hinzufügen">
    {!open && <button type="button" ref={addTriggerRef} onClick={() => {
      lotDrafts.openAdd(player.id, emptyFields(fallbackLocationId))
      requestAnimationFrame(() => materialRef.current?.focus())
    }}>Lot hinzufügen</button>}
    {open && <form onSubmit={submit} noValidate>
      <p className="inventory-add__target">Neues Lot für <strong>{player.handle}</strong></p>
      <div>
        <label htmlFor="lot-material">Material</label>
        <input ref={materialRef} id="lot-material" list="lot-materials" value={material} autoComplete="off"
          placeholder="Name suchen" {...errorProps('material')} onChange={(event) => change({ material: event.target.value, unit: unitFor(units, event.target.value, unit) })} />
        <datalist id="lot-materials">
          {Object.keys(units).sort((a, b) => a.localeCompare(b, 'de')).map((name) => <option key={name} value={name} />)}
        </datalist>
        {fieldError('material')}
      </div>
      <div>
        <label htmlFor="lot-amount">Menge</label>
        <input id="lot-amount" name="rawAmount" inputMode="decimal" autoComplete="off" value={amount}
          onChange={(event) => change({ amount: event.target.value })} {...errorProps('rawAmount')} />
        {fieldError('rawAmount')}
      </div>
      <div>
        <label htmlFor="lot-unit">Einheit</label>
        <select id="lot-unit" name="inputUnit" value={chosenUnit} onChange={(event) => change({ unit: event.target.value })} {...errorProps('inputUnit')}>
          {!kind && <option value="">Erst Material wählen</option>}
          {kind === 'count' && <option value="COUNT">Stück</option>}
          {kind === 'volume' && VOLUME_UNITS.map((name) =>
            <option key={name} value={name}>{name}</option>)}
        </select>
        {fieldError('inputUnit')}
      </div>
      <div>
        <label htmlFor="lot-quality">Qualität</label>
        <input id="lot-quality" name="quality" inputMode="numeric" autoComplete="off" value={quality}
          onChange={(event) => change({ quality: event.target.value })} {...errorProps('quality')} />
        {fieldError('quality')}
      </div>
      <div>
        <label htmlFor="lot-location">Lagerort</label>
        <select id="lot-location" name="locationId" value={locationId} onChange={(event) => change({ locationId: event.target.value })} {...errorProps('locationId')}>
          <option value="">Lagerort auswählen</option>
          {locations.map((location) =>
            <option key={location.id} value={location.id}>{location.canonical_name}</option>)}
        </select>
        {fieldError('locationId')}
      </div>
      <div className="inventory-add__private">
        <label htmlFor="lot-private">
          <input id="lot-private" type="checkbox" role="switch" checked={isPrivate} aria-describedby="lot-private-text"
            onChange={(event) => change({ isPrivate: event.target.checked })} />
          Privat
        </label>
        <span id="lot-private-text" aria-live="polite">{visibilityText(isPrivate)}</span>
      </div>
      <div className="inventory-add__actions">
        <button type="submit" disabled={pending}>Speichern</button>
        {ambiguous && <button type="submit" name="separate" disabled={pending}>Als eigenes Lot speichern</button>}
        <button type="button" disabled={pending} onClick={() => {
          lotDrafts.closeAdd(player.id)
          requestAnimationFrame(() => addTriggerRef.current?.focus())
        }}>Schließen</button>
        <span role="status">{pending ? 'Speichern …' : null}</span>
      </div>
    </form>}
    <div role={result && !result.ok ? 'alert' : 'status'} aria-live="polite">
      {field ? null : message}
    </div>
    {field && <div role="alert">{message}</div>}
  </section>
}
