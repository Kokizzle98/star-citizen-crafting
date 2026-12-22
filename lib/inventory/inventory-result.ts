export type InventoryRow = {
  inventory_id: string
  /** Player the lot belongs to; null for a lot from before that has none yet. */
  player_id: string | null
  /** The lot belongs to the signed-in account. */
  own: boolean
  player_name: string
  material: string
  amount: string
  amount_micro_scu: string
  input_unit: string | null
  quality: number
  location_id: string
  location_name: string
  created_at: string
  updated_at: string
  /** Mein Inventar only. Crew rows carry neither value. */
  is_private?: boolean
  /** Changes with every edit; an edit names the revision it was based on. */
  revision?: string
}

export type OwnInventoryRow = InventoryRow & { is_private: boolean; revision: string }

export type InventoryPlayer = { id: string; handle: string; verified: boolean }

export type OwnInventoryResult =
  | {
      status: 'success'
      /** The player shown; null without a player or while several are to choose from. */
      player: InventoryPlayer | null
      players: InventoryPlayer[]
      rows: OwnInventoryRow[]
      unassigned: OwnInventoryRow[]
      removedPlayerLots: number
    }
  | { status: 'player_not_allowed' }
  | { status: 'unauthorized' }
  | { status: 'read_error' }

export type CrewInventoryResult =
  | { status: 'success'; crew: { id: string; name: string }; rows: InventoryRow[] }
  | { status: 'no_active_crew' }
  | { status: 'player_not_in_crew' }
  | { status: 'unauthorized' }
  | { status: 'read_error' }

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function positiveIntegerText(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d*$/.test(value)
}

function positiveDecimalText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^(?:0\.\d*[1-9]\d*|[1-9]\d*(?:\.\d+)?)$/.test(value)
  )
}

function timestamp(value: unknown): value is string {
  return nonempty(value) && Number.isFinite(Date.parse(value))
}

type Json = Record<string, unknown>
const object = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

function inventoryRow(value: unknown): InventoryRow | null {
  if (!object(value)) return null
  const row = value
  if (
    !positiveIntegerText(row.inventory_id) ||
    (row.player_id !== null && !nonempty(row.player_id)) || typeof row.own !== 'boolean' ||
    !nonempty(row.player_name) || !nonempty(row.material) ||
    !positiveDecimalText(row.amount) ||
    !positiveIntegerText(row.amount_micro_scu) ||
    (row.input_unit !== null && !nonempty(row.input_unit)) ||
    typeof row.quality !== 'number' || !Number.isInteger(row.quality) ||
    row.quality < 0 || row.quality > 1000 ||
    !nonempty(row.location_id) || !nonempty(row.location_name) ||
    !timestamp(row.created_at) || !timestamp(row.updated_at)
  ) return null

  return {
    inventory_id: row.inventory_id,
    player_id: row.player_id,
    own: row.own,
    player_name: row.player_name,
    material: row.material,
    amount: row.amount,
    amount_micro_scu: row.amount_micro_scu,
    input_unit: row.input_unit,
    quality: row.quality,
    location_id: row.location_id,
    location_name: row.location_name,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

function ownRow(value: unknown): OwnInventoryRow | null {
  const row = inventoryRow(value)
  if (!row || !row.own || !object(value) || typeof value.is_private !== 'boolean' || !positiveIntegerText(value.revision)) return null
  return { ...row, is_private: value.is_private, revision: value.revision }
}

/** All or nothing: one unreadable entry must not look like a smaller stock. */
function all<T>(values: unknown, parse: (value: unknown) => T | null): T[] | null {
  if (!Array.isArray(values)) return null
  const rows: T[] = []
  for (const value of values) {
    const row = parse(value)
    if (row === null) return null
    rows.push(row)
  }
  return rows
}

function player(value: unknown): InventoryPlayer | null {
  return object(value) && nonempty(value.game_account_id) && nonempty(value.handle) && typeof value.confirmed === 'boolean'
    ? { id: value.game_account_id, handle: value.handle, verified: value.confirmed } : null
}

/** Answer of get_my_inventory_v1. */
export function ownInventoryResult(data: unknown, error: { message: string } | null): OwnInventoryResult {
  if (error) {
    switch (error.message) {
      case 'LINK_NOT_ALLOWED':
      case 'INVALID_INPUT': return { status: 'player_not_allowed' }
      case 'AUTH_REQUIRED': return { status: 'unauthorized' }
      default: return { status: 'read_error' }
    }
  }
  if (!object(data) || data.contract_version !== 1 || typeof data.removed_player_lots !== 'number') return { status: 'read_error' }
  const players = all(data.players, player)
  const rows = all(data.lots, ownRow)
  const unassigned = all(data.unassigned, ownRow)
  if (!players || !rows || !unassigned) return { status: 'read_error' }
  const shown = players.find((entry) => entry.id === data.player) ?? null
  if ((data.player !== null && !shown) || rows.some((row) => row.player_id !== shown?.id)) return { status: 'read_error' }
  return { status: 'success', player: shown, players, rows, unassigned, removedPlayerLots: data.removed_player_lots }
}

/** Answer of get_crew_inventory_v1. */
export function crewInventoryResult(data: unknown, error: { message: string } | null): CrewInventoryResult {
  if (error) {
    switch (error.message) {
      case 'ACTIVE_GROUP_REQUIRED': return { status: 'no_active_crew' }
      case 'PLAYER_NOT_IN_CREW': return { status: 'player_not_in_crew' }
      case 'ACTIVE_GROUP_NOT_ALLOWED':
      case 'AUTH_REQUIRED': return { status: 'unauthorized' }
      default: return { status: 'read_error' }
    }
  }
  if (!object(data) || data.contract_version !== 1 || !object(data.crew) ||
    !nonempty(data.crew.group_id) || !nonempty(data.crew.name)) return { status: 'read_error' }
  const rows = all(data.lots, inventoryRow)
  return rows ? { status: 'success', crew: { id: data.crew.group_id, name: data.crew.name }, rows } : { status: 'read_error' }
}
