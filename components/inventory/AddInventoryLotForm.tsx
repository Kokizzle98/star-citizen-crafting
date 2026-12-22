'use client'

import { useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { submitInventoryLot } from '@/app/vector/inventory/actions'
import { INVENTORY_ERROR_MESSAGES, INVENTORY_SUCCESS_MESSAGES, type InventoryErrorCode } from '@/lib/inventory/inventory-error-messages'
import type { InventoryLocationOption } from '@/lib/inventory/inventory-form-options'
import { visibilityText } from '@/lib/inventory/inventory-visibility'
import type { AddInventoryLotResult } from '@/lib/inventory/inventory-write'
import { findMaterial, type MaterialUnits } from '@/lib/inventory/material-search'
import { createOperationMemory, isUnconfirmed } from '@/lib/inventory/operation-memory'

function errorField(code: InventoryErrorCode): string | null {
  if (code.startsWith('MATERIAL_')) return 'material'
  if (code.startsWith('AMOUNT_')) return 'rawAmount'
  if (code.startsWith('UNIT_')) return 'inputUnit'
  if (code.startsWith('QUALITY_')) return 'quality'
  if (code.startsWith('LOCATION_')) return 'locationId'
  return null
}

/**
 * Quick entry for ONE player. The page gives it that player's id as key, so a
 * draft never moves to another player. It stays open after saving: material,
 * amount and quality are cleared for the next entry, location and visibility stay.
 */
export function AddInventoryLotForm({ player, units, locations, fallbackLocationId }: {
  player: { id: string; handle: string }
  units: MaterialUnits
  locations: InventoryLocationOption[]
  fallbackLocationId: string
}) {
  const [open, setOpen] = useState(false)
  const [material, setMaterial] = useState('')
  const [amount, setAmount] = useState('')
  const [quality, setQuality] = useState('')
  const [isPrivate, setIsPrivate] = useState(false)
  const [result, setResult] = useState<AddInventoryLotResult | null>(null)
  const [pending, setPending] = useState(false)
  const [operations] = useState(() => createOperationMemory())
  const sending = useRef(false)
  const addTriggerRef = useRef<HTMLButtonElement>(null)
  const materialRef = useRef<HTMLInputElement>(null)
  const router = useRouter()
  const known = findMaterial(units, material)
  const kind = known === null ? undefined : units[known]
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

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || sending.current) return
    if (known === null) {
      setResult({ ok: false, code: material.trim() ? 'MATERIAL_UNKNOWN' : 'MATERIAL_REQUIRED' })
      materialRef.current?.focus()
      return
    }
    sending.current = true
    const data = new FormData(event.currentTarget)
    const submitter = (event.nativeEvent as SubmitEvent).submitter
    data.set('player', player.id)
    data.set('material', known)
    data.set('private', String(isPrivate))
    data.set('separate', String(submitter?.getAttribute('name') === 'separate'))
    data.set('operation', operations.idFor(JSON.stringify([...data.entries()])))
    setPending(true)
    try {
      const next = await submitInventoryLot(data)
      setResult(next)
      if (next.ok || !isUnconfirmed(next.code)) operations.answered()
      else router.refresh()
      if (next.ok) {
        setMaterial('')
        setAmount('')
        setQuality('')
        requestAnimationFrame(() => materialRef.current?.focus())
      }
    } catch (error) {
      console.error('Inventory lot submission failed', error)
      setResult({ ok: false, code: 'INSERT_FAILED' })
      router.refresh()
    } finally {
      sending.current = false
      setPending(false)
    }
  }

  return <section className="inventory-add" aria-label="Lot zum Inventar hinzufügen">
    {!open && <button type="button" ref={addTriggerRef} onClick={() => {
      setResult(null)
      setOpen(true)
      requestAnimationFrame(() => materialRef.current?.focus())
    }}>Lot hinzufügen</button>}
    {open && <form onSubmit={submit} noValidate>
      <p className="inventory-add__target">Neues Lot für <strong>{player.handle}</strong></p>
      <div>
        <label htmlFor="lot-material">Material</label>
        <input ref={materialRef} id="lot-material" list="lot-materials" value={material} autoComplete="off"
          placeholder="Name suchen" {...errorProps('material')} onChange={(event) => setMaterial(event.target.value)} />
        <datalist id="lot-materials">
          {Object.keys(units).sort((a, b) => a.localeCompare(b, 'de')).map((name) => <option key={name} value={name} />)}
        </datalist>
        {fieldError('material')}
      </div>
      <div>
        <label htmlFor="lot-amount">Menge</label>
        <input id="lot-amount" name="rawAmount" inputMode="decimal" autoComplete="off" value={amount}
          onChange={(event) => setAmount(event.target.value)} {...errorProps('rawAmount')} />
        {fieldError('rawAmount')}
      </div>
      <div>
        <label htmlFor="lot-unit">Einheit</label>
        <select id="lot-unit" name="inputUnit" key={kind ?? 'unknown'} {...errorProps('inputUnit')}>
          {!kind && <option value="">Erst Material wählen</option>}
          {kind === 'count' && <option value="COUNT">Stück</option>}
          {kind === 'volume' && ['SCU', 'cSCU', 'mSCU', 'µSCU'].map((unit) =>
            <option key={unit} value={unit}>{unit}</option>)}
        </select>
        {fieldError('inputUnit')}
      </div>
      <div>
        <label htmlFor="lot-quality">Qualität</label>
        <input id="lot-quality" name="quality" inputMode="numeric" autoComplete="off" value={quality}
          onChange={(event) => setQuality(event.target.value)} {...errorProps('quality')} />
        {fieldError('quality')}
      </div>
      <div>
        <label htmlFor="lot-location">Lagerort</label>
        <select id="lot-location" name="locationId" defaultValue={fallbackLocationId} {...errorProps('locationId')}>
          <option value="">Lagerort auswählen</option>
          {locations.map((location) =>
            <option key={location.id} value={location.id}>{location.canonical_name}</option>)}
        </select>
        {fieldError('locationId')}
      </div>
      <div className="inventory-add__private">
        <label htmlFor="lot-private">
          <input id="lot-private" type="checkbox" role="switch" checked={isPrivate} aria-describedby="lot-private-text"
            onChange={(event) => setIsPrivate(event.target.checked)} />
          Privat
        </label>
        <span id="lot-private-text" aria-live="polite">{visibilityText(isPrivate)}</span>
      </div>
      <div className="inventory-add__actions">
        <button type="submit" disabled={pending}>Speichern</button>
        {ambiguous && <button type="submit" name="separate" disabled={pending}>Als eigenes Lot speichern</button>}
        <button type="button" disabled={pending} onClick={() => {
          setOpen(false)
          setMaterial('')
          setAmount('')
          setQuality('')
          setIsPrivate(false)
          setResult(null)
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
