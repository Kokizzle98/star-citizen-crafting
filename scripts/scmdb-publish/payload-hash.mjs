// Reproducible payload serialization, shared by the manual runner and the
// automatic publication. Node only, no installed package.

import { createHash } from 'node:crypto'

/**
 * Serializes a value to canonical JSON: object keys sorted by UTF-16 code
 * unit order, array order kept, no whitespace, standard JSON string and
 * number formatting. The same payload always gives the same bytes, whatever
 * the key insertion order. Fails closed on anything JSON cannot represent
 * exactly (undefined, functions, non-finite numbers, non-plain objects).
 */
export function canonicalJson(value) {
  if (value === null) return 'null'
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false'
    case 'string':
      return JSON.stringify(value)
    case 'number':
      if (!Number.isFinite(value)) throw new Error('SCMDB_BLUEPRINT_PAYLOAD_NOT_SERIALIZABLE: non-finite number')
      return JSON.stringify(value)
    case 'object': {
      if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
      const proto = Object.getPrototypeOf(value)
      if (proto !== Object.prototype && proto !== null) {
        throw new Error('SCMDB_BLUEPRINT_PAYLOAD_NOT_SERIALIZABLE: non-plain object')
      }
      const keys = Object.keys(value).sort()
      return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
    }
    default:
      throw new Error(`SCMDB_BLUEPRINT_PAYLOAD_NOT_SERIALIZABLE: ${typeof value}`)
  }
}

/** The canonical UTF-8 bytes of a payload and their SHA-256 (64 lowercase hex). */
export function serializeSyncPayload(payload) {
  const bytes = Buffer.from(canonicalJson(payload), 'utf8')
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') }
}
