'use server'

import { revalidatePath } from 'next/cache'
import { addInventoryLot, type AddInventoryLotResult } from '@/lib/inventory/inventory-write'
import type { InventoryInputUnit } from '@/lib/inventory/inventory-quantity'
import {
  assignInventoryLots, setInventoryLotPrivate, updateInventoryLot,
  type AssignLotsResult, type SetLotPrivateResult, type UpdateInventoryLotResult,
} from '@/lib/inventory/inventory-update-write'
import { deleteInventoryLot, type DeleteInventoryLotResult } from '@/lib/inventory/inventory-delete-write'

function text(formData: FormData, key: string): string {
  const value = formData.get(key)
  return typeof value === 'string' ? value : ''
}

function isInputUnit(value: string): value is InventoryInputUnit {
  return value === 'COUNT' || value === 'SCU' || value === 'cSCU' ||
    value === 'mSCU' || value === 'µSCU'
}

const change = (formData: FormData) => ({ operation: text(formData, 'operation'), revision: text(formData, 'revision') })

/** Mein Inventar, Crew-Inventar and Fabricator all show the changed stock at the next visit. */
function done<T extends { ok: boolean }>(result: T): T {
  if (result.ok) revalidatePath('/vector', 'layout')
  return result
}

export async function submitInventoryLot(formData: FormData): Promise<AddInventoryLotResult> {
  const inputUnit = text(formData, 'inputUnit')
  if (!isInputUnit(inputUnit)) {
    return { ok: false, code: inputUnit ? 'UNIT_NOT_ALLOWED_FOR_MATERIAL_KIND' : 'UNIT_REQUIRED' }
  }

  return done(await addInventoryLot({
    operation: text(formData, 'operation'),
    player: text(formData, 'player'),
    material: text(formData, 'material'),
    rawAmount: text(formData, 'rawAmount'),
    inputUnit,
    quality: text(formData, 'quality'),
    locationId: text(formData, 'locationId'),
    isPrivate: text(formData, 'private') === 'true',
    separate: text(formData, 'separate') === 'true',
  }))
}

export async function submitInventoryLotUpdate(formData: FormData): Promise<UpdateInventoryLotResult> {
  const inputUnit = text(formData, 'inputUnit')
  if (!isInputUnit(inputUnit)) {
    return { ok: false, code: inputUnit ? 'UNIT_NOT_ALLOWED_FOR_MATERIAL_KIND' : 'UNIT_REQUIRED' }
  }

  return done(await updateInventoryLot({
    ...change(formData),
    inventoryId: text(formData, 'inventoryId'),
    rawAmount: text(formData, 'rawAmount'),
    inputUnit,
    quality: text(formData, 'quality'),
    locationId: text(formData, 'locationId'),
    separate: text(formData, 'separate') === 'true',
  }))
}

export async function submitInventoryLotPrivate(formData: FormData): Promise<SetLotPrivateResult> {
  const value = text(formData, 'private')
  // Never guess a visibility from a missing value.
  if (value !== 'true' && value !== 'false') return { ok: false, code: 'UPDATE_FAILED' }
  return done(await setInventoryLotPrivate({
    ...change(formData), inventoryId: text(formData, 'inventoryId'), isPrivate: value === 'true',
  }))
}

export async function submitInventoryLotDelete(formData: FormData): Promise<DeleteInventoryLotResult> {
  return done(await deleteInventoryLot({ ...change(formData), inventoryId: text(formData, 'inventoryId') }))
}

export async function submitInventoryAssignment(formData: FormData): Promise<AssignLotsResult> {
  return done(await assignInventoryLots({
    operation: text(formData, 'operation'), player: text(formData, 'player'),
    lots: formData.getAll('lot').filter((value): value is string => typeof value === 'string'),
  }))
}
