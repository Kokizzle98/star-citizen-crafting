'use client'

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { submitInventoryAssignment, submitInventoryLotDelete } from '@/app/vector/inventory/actions'
import { useUnitPreference } from '@/components/layout/UnitPreference'
import { formatQuantity } from '@/lib/inventory/inventory-display'
import { INVENTORY_ERROR_MESSAGES, INVENTORY_SUCCESS_MESSAGES, type InventoryErrorCode, type InventorySuccessCode } from '@/lib/inventory/inventory-error-messages'
import type { InventoryRow } from '@/lib/inventory/inventory-result'
import { materialKindOf } from '@/lib/inventory/inventory-summary'
import type { MaterialUnits } from '@/lib/inventory/material-units'
import { createOperationMemory, isUnconfirmed } from '@/lib/inventory/operation-memory'

/**
 * Lots from before players had their own stock. VECTOR never guesses whose they
 * are: the person assigns them, and they stay private until shared one by one.
 */
export function AssignInventoryLots({ rows, player, units }: {
  rows: InventoryRow[]
  player: { id: string; handle: string }
  units: MaterialUnits
}) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  const [deleting, setDeleting] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [result, setResult] = useState<{ ok: true; code: InventorySuccessCode } | { ok: false; code: InventoryErrorCode } | null>(null)
  const [operations] = useState(() => createOperationMemory())
  const sending = useRef(false)
  const router = useRouter()
  const { mode } = useUnitPreference()
  const lots = rows.filter((row) => chosen.has(row.inventory_id)).map((row) => row.inventory_id)

  async function send(data: FormData, action: (data: FormData) => Promise<NonNullable<typeof result>>, failed: InventoryErrorCode) {
    if (sending.current) return
    sending.current = true
    data.set('operation', operations.idFor(JSON.stringify([failed, ...data.entries()])))
    setPending(true)
    try {
      const next = await action(data)
      setResult(next)
      if (next.ok) { setChosen(new Set()); setDeleting(null) }
      if (next.ok || !isUnconfirmed(next.code)) operations.answered()
    } catch (error) {
      console.error('Unassigned inventory lots could not be changed', error)
      setResult({ ok: false, code: failed })
    } finally {
      sending.current = false
      setPending(false)
    }
    router.refresh()
  }

  function assign() {
    const data = new FormData()
    data.set('player', player.id)
    for (const lot of lots) data.append('lot', lot)
    void send(data, submitInventoryAssignment, 'UPDATE_FAILED')
  }

  function remove(row: InventoryRow) {
    const data = new FormData()
    data.set('inventoryId', row.inventory_id)
    data.set('revision', row.revision ?? '')
    void send(data, submitInventoryLotDelete, 'DELETE_FAILED')
  }

  const message = result && (result.ok
    ? <p role="status">{INVENTORY_SUCCESS_MESSAGES[result.code]}</p>
    : <p role="alert">{INVENTORY_ERROR_MESSAGES[result.code]}</p>)
  if (rows.length === 0) return <>{message}</>

  return <section className="inventory-assign" aria-labelledby="inventory-assign-heading">
    <h2 id="inventory-assign-heading">Lots ohne Player</h2>
    <p>Diese Lots stammen aus der Zeit, bevor jeder Player ein eigenes Inventar hatte. Nur du siehst sie, und sie zählen nirgends mit.
      Wähle die Lots aus, die {player.handle} gehören. Sie bleiben privat, bis du sie freigibst.</p>
    <p><button type="button" disabled={pending} onClick={() => setChosen(new Set(lots.length === rows.length ? [] : rows.map((row) => row.inventory_id)))}>
      {lots.length === rows.length ? 'Auswahl aufheben' : 'Alle auswählen'}</button></p>
    <ul>
      {rows.map((row) => <li key={row.inventory_id}>
        <label>
          <input type="checkbox" checked={chosen.has(row.inventory_id)} disabled={pending} onChange={(event) => {
            const next = new Set(chosen)
            if (event.target.checked) next.add(row.inventory_id)
            else next.delete(row.inventory_id)
            setChosen(next)
          }} />
          <span>#{row.inventory_id} <strong>{row.material}</strong>, {formatQuantity([row], materialKindOf(units, row.material), mode)}, Qualität {row.quality}, {row.location_name}</span>
        </label>
        {deleting === row.inventory_id
          ? <span role="group" aria-label={`Lot #${row.inventory_id} löschen?`}>Löschen?{' '}
              <button type="button" autoFocus disabled={pending} onClick={() => setDeleting(null)}>Abbrechen</button>{' '}
              <button type="button" disabled={pending} onClick={() => remove(row)}>Löschen</button></span>
          : <button type="button" disabled={pending} aria-label={`Lot #${row.inventory_id} löschen`} onClick={() => setDeleting(row.inventory_id)}>Löschen</button>}
      </li>)}
    </ul>
    <button type="button" disabled={pending || lots.length === 0} onClick={assign}>
      {lots.length === 1 ? '1 Lot' : `${lots.length} Lots`} {player.handle} zuordnen</button>
    {message}
  </section>
}
