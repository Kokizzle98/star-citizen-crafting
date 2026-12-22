'use client'

import { useRef, useState, type FormEvent } from 'react'
import { submitInventoryLotUpdate } from '@/app/vector/inventory/actions'
import { INVENTORY_ERROR_MESSAGES, type InventoryErrorCode } from '@/lib/inventory/inventory-error-messages'
import type { InventoryLocationOption } from '@/lib/inventory/inventory-form-options'
import type { InventoryRow } from '@/lib/inventory/inventory-result'
import type { InventoryInputUnit } from '@/lib/inventory/inventory-quantity'
import type { UpdateInventoryLotResult } from '@/lib/inventory/inventory-update-write'
import { visibilityLabel, visibilityText } from '@/lib/inventory/inventory-visibility'
import { createOperationMemory, isUnconfirmed } from '@/lib/inventory/operation-memory'

function errorField(code: InventoryErrorCode): string | null {
  if (code.startsWith('AMOUNT_')) return 'rawAmount'
  if (code.startsWith('UNIT_')) return 'inputUnit'
  if (code.startsWith('QUALITY_')) return 'quality'
  if (code.startsWith('LOCATION_')) return 'locationId'
  return null
}

export function EditInventoryLotForm({ row, initial, locations, pending, setPending, onCancel, onSuccess, onReload }: {
  row: InventoryRow
  initial: { rawAmount: string; inputUnit: InventoryInputUnit }
  locations: InventoryLocationOption[]
  pending: boolean
  setPending: (pending: boolean) => void
  onCancel: () => void
  onSuccess: (code: 'LOT_UPDATED' | 'LOT_MERGED') => void
  /** The lot may have changed elsewhere: read it again, the inputs stay. */
  onReload: () => void
}) {
  const [result, setResult] = useState<UpdateInventoryLotResult | null>(null)
  const [operations] = useState(() => createOperationMemory())
  const sending = useRef(false)
  // The lot changed elsewhere while it was open here. Its current state is
  // shown; only saving on purpose replaces it.
  const [openedRevision] = useState(row.revision)
  const changed = row.revision !== openedRevision
  const ambiguous = result && !result.ok && result.code === 'LOT_TARGET_AMBIGUOUS'
  const field = result && !result.ok ? errorField(result.code) : null
  const message = result && !result.ok ? INVENTORY_ERROR_MESSAGES[result.code] : null
  const id = (name: string) => `edit-${row.inventory_id}-${name}`
  const errorProps = (name: string) => ({
    'aria-invalid': field === name || undefined,
    'aria-describedby': field === name ? id(`${name}-error`) : undefined,
  })
  const fieldError = (name: string) => field === name
    ? <span id={id(`${name}-error`)}>{message}</span> : null
  const currentLocationAvailable = locations.some((location) => location.id === row.location_id)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || sending.current) return
    sending.current = true
    const data = new FormData(event.currentTarget)
    const submitter = (event.nativeEvent as SubmitEvent).submitter
    data.set('separate', String(submitter?.getAttribute('name') === 'separate'))
    data.set('revision', row.revision ?? '')
    data.set('operation', operations.idFor(JSON.stringify([...data.entries()])))
    setPending(true)
    try {
      const next = await submitInventoryLotUpdate(data)
      if (next.ok) onSuccess(next.code)
      else {
        setResult(next)
        if (!isUnconfirmed(next.code)) operations.answered()
        if (next.code === 'LOT_CHANGED' || next.code === 'LOT_NOT_FOUND' || isUnconfirmed(next.code)) onReload()
      }
    } catch (error) {
      console.error('Inventory lot update failed', error)
      setResult({ ok: false, code: 'UPDATE_FAILED' })
      onReload()
    } finally {
      sending.current = false
      setPending(false)
    }
  }

  return <form onSubmit={submit} noValidate data-inline-editor="active" onKeyDown={(event) => {
    if (event.key === 'Escape' && !pending) { event.stopPropagation(); onCancel() }
  }}>
    <p>{row.material} <span className="inventory-private-note">{visibilityLabel(row.is_private === true)}: {visibilityText(row.is_private === true)}</span></p>
    {changed && <p role="alert">Dieses Lot wurde inzwischen an anderer Stelle geändert. Aktueller Stand: {initial.rawAmount} {initial.inputUnit === 'COUNT' ? 'Stück' : initial.inputUnit},
      Qualität {row.quality}, {row.location_name}. Mit „Trotzdem speichern“ ersetzt du ihn durch deine Eingaben.</p>}
    <input type="hidden" name="inventoryId" value={row.inventory_id} />
    <label htmlFor={id('amount')}>Menge</label>
    <input id={id('amount')} name="rawAmount" inputMode="decimal" defaultValue={initial.rawAmount} autoFocus {...errorProps('rawAmount')} />
    {fieldError('rawAmount')}
    <label htmlFor={id('unit')}>Einheit</label>
    <select id={id('unit')} name="inputUnit" defaultValue={initial.inputUnit} {...errorProps('inputUnit')}>
      {initial.inputUnit === 'COUNT'
        ? <option value="COUNT">Stück</option>
        : ['SCU', 'cSCU', 'mSCU', 'µSCU'].map((unit) => <option key={unit} value={unit}>{unit}</option>)}
    </select>
    {fieldError('inputUnit')}
    <label htmlFor={id('quality')}>Qualität</label>
    <input id={id('quality')} name="quality" inputMode="numeric" defaultValue={row.quality} {...errorProps('quality')} />
    {fieldError('quality')}
    <label htmlFor={id('location')}>Lagerort</label>
    <select id={id('location')} name="locationId" defaultValue={row.location_id} {...errorProps('locationId')}>
      <option value="">Lagerort auswählen</option>
      {!currentLocationAvailable && <option value={row.location_id}>{row.location_name} (aktueller Lagerort, nicht verfügbar)</option>}
      {locations.map((location) => <option key={location.id} value={location.id}>{location.canonical_name}</option>)}
    </select>
    {fieldError('locationId')}
    <button type="submit" disabled={pending}>{changed ? 'Trotzdem speichern' : 'Speichern'}</button>
    {ambiguous && <button type="submit" name="separate" disabled={pending}>Als eigenes Lot behalten</button>}
    <button type="button" disabled={pending} onClick={onCancel}>Abbrechen</button>
    {result && !result.ok && !(changed && result.code === 'LOT_CHANGED') && <div role="alert">{message}</div>}
    <div role="status">{pending ? 'Speichern …' : null}</div>
  </form>
}
