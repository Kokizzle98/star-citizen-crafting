import type { BlueprintStates, CrewBlueprintResult, OwnBlueprintResult } from '../blueprints/blueprint-catalog-result'
import { UNASSIGNED } from '../players/player-state'

// Who has the blueprint of a recipe, for the Fabricator. Three separate
// questions: own entry, help from the crew, and material. Pure functions.

export type FabricatorOwnership =
  | {
      status: 'success'
      /** null: several players and none chosen. `handle` null: entries without a player. */
      own: { handle: string | null; owned: string[] } | null
      crew: { status: 'success'; name: string; holders: Record<string, string[]>; complete: boolean }
        | { status: 'not_joined'; name: string }
        | { status: 'no_player' | 'no_active_crew' | 'read_error' }
    }
  | { status: 'read_error' }

/** Keyed by the blueprint tag, the only identity both sources share. A tag that is not unique gets no statement. */
export function fabricatorOwnership(
  rows: readonly { blueprint_id: string; source_tag: string }[], own: OwnBlueprintResult, crew: CrewBlueprintResult,
): FabricatorOwnership {
  if (own.status !== 'success') return { status: 'read_error' }
  const count = new Map<string, number>()
  for (const { source_tag: tag } of rows) count.set(tag, (count.get(tag) ?? 0) + 1)
  const unique = rows.filter((row) => count.get(row.source_tag) === 1)
  const owned = (states: BlueprintStates) =>
    unique.filter((row) => states[row.blueprint_id] === 'OWNED').map((row) => row.source_tag)
  const player = own.players.find((candidate) => candidate.id === own.target)
  return {
    status: 'success',
    own: player ? { handle: player.handle, owned: owned(own.states) }
      : own.target === UNASSIGNED ? { handle: null, owned: owned(own.states) } : null,
    crew: crew.status === 'success'
      ? {
          status: 'success', name: crew.crewName, complete: crew.complete,
          holders: Object.fromEntries(unique.flatMap((row) =>
            crew.crewOwners[row.blueprint_id] ? [[row.source_tag, crew.crewOwners[row.blueprint_id]]] : [])),
        }
      : crew.status === 'not_joined' ? { status: 'not_joined', name: crew.crewName } : { status: crew.status },
  }
}

export type OwnershipLine = { kind: 'own' | 'available' | 'missing' | 'unknown' | 'none'; text: string }

export function ownLine(ownership: FabricatorOwnership, tag: string): OwnershipLine {
  if (ownership.status !== 'success') return { kind: 'none', text: 'Konnte nicht geladen werden' }
  if (!ownership.own) return { kind: 'none', text: 'Wähle oben deinen Player' }
  const { handle, owned } = ownership.own
  if (owned.includes(tag)) return { kind: 'own', text: handle ? `Eigener von ${handle}` : 'Eigener, noch keinem Player zugeordnet' }
  return { kind: 'unknown', text: handle ? `Für ${handle} nicht eingetragen` : 'Nicht eingetragen' }
}

export function crewLine(ownership: FabricatorOwnership, tag: string): OwnershipLine {
  if (ownership.status !== 'success') return { kind: 'none', text: 'Konnte nicht geladen werden' }
  const { crew, own } = ownership
  switch (crew.status) {
    case 'success': {
      const names = Object.hasOwn(crew.holders, tag) ? crew.holders[tag] : []
      if (names.length > 0) return { kind: 'available', text: `Verfügbar über ${names.join(', ')}` }
      return crew.complete
        ? { kind: 'missing', text: 'Nicht vorhanden' }
        : { kind: 'unknown', text: 'Unbekannt, kein Besitzer eingetragen' }
    }
    case 'not_joined': return { kind: 'none', text: `Keine Angabe: ${own?.handle ?? 'Dein Player'} macht in „${crew.name}“ nicht mit` }
    case 'no_player': return { kind: 'none', text: 'Keine Angabe ohne gewählten Player' }
    case 'no_active_crew': return { kind: 'none', text: 'Keine aktive Crew' }
    default: return { kind: 'none', text: 'Konnte nicht geladen werden' }
  }
}
