import { uuid7 } from '../uuid7'

/** Codes that leave open whether the change was saved. Everything else is an answer. */
export const isUnconfirmed = (code: string): boolean =>
  code === 'INSERT_FAILED' || code === 'UPDATE_FAILED' || code === 'DELETE_FAILED'

/**
 * Operation ids of one form. Sending the same entry again after a missing
 * answer uses the same id, so it cannot be booked twice. A changed entry, or
 * the next one after an answer, gets a new id.
 */
export function createOperationMemory(newId: () => string = uuid7) {
  let open: { key: string; id: string } | null = null
  return {
    idFor(key: string): string {
      if (open?.key !== key) open = { key, id: newId() }
      return open.id
    },
    /** The server has answered, with success or with a reason. */
    answered() { open = null },
  }
}
