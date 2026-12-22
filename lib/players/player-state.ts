// Pure validation of get_blueprint_state_v1 and get_crew_blueprint_view_v1 for
// the web pages, plus their German messages. No I/O; anything unexpected is a
// read error, never an empty state.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export type Player = { id: string; handle: string; verified: boolean; active: boolean }
export type EntryState = 'OWNED' | 'REMOVED_BY_USER'

/** A player id, or entries that belong to no player. */
export type PlayerTarget = string
export const UNASSIGNED = 'UNASSIGNED'

export type AccountState = {
  revision: number
  /** Automatic takeover of new LIVE finds from Vector Desktop. */
  syncEnabled: boolean
  /** A period for the takeover is released right now. Anything unclear is "no". */
  syncReleased: boolean
  players: Player[]
  entries: { blueprintId: string; target: PlayerTarget; state: EntryState }[]
}

type Json = Record<string, unknown>
const object = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const uuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

export function parseAccountState(data: unknown): AccountState | null {
  if (!object(data) || data.contract_version !== 1 || !Number.isSafeInteger(data.account_revision) ||
    !object(data.sync_areas) || typeof data.sync_areas.BLUEPRINTS !== 'boolean' ||
    !Array.isArray(data.players) || !Array.isArray(data.entries)) return null
  const players: Player[] = []
  for (const p of data.players) {
    if (!object(p) || !uuid(p.game_account_id) || typeof p.handle !== 'string' ||
      (p.link_status !== 'ACTIVE' && p.link_status !== 'REVOKED')) return null
    players.push({
      id: p.game_account_id, handle: p.handle,
      verified: p.verification_status === 'VERIFIED', active: p.link_status === 'ACTIVE',
    })
  }
  const entries: AccountState['entries'] = []
  for (const e of data.entries) {
    if (!object(e) || !uuid(e.blueprint_id) || (e.game_account_id !== null && !uuid(e.game_account_id)) ||
      (e.state !== 'OWNED' && e.state !== 'REMOVED_BY_USER')) return null
    entries.push({ blueprintId: e.blueprint_id, target: e.game_account_id ?? UNASSIGNED, state: e.state })
  }
  const syncReleased = object(data.acquisition_window) && data.acquisition_window.status === 'OPEN'
  return { revision: data.account_revision as number, syncEnabled: data.sync_areas.BLUEPRINTS, syncReleased, players, entries }
}

/**
 * The player a page works with. One player needs no choice, several players are
 * never guessed: without a valid choice the result is null. Entries without a
 * player stay reachable as a choice of their own for as long as there are any.
 */
export function selectTarget(players: Player[], requested: unknown, hasUnassigned: boolean): PlayerTarget | null {
  const active = players.filter((player) => player.active)
  if (active.length === 0 || (requested === UNASSIGNED && hasUnassigned)) return UNASSIGNED
  if (active.length === 1) return active[0].id
  return active.find((player) => player.id === requested)?.id ?? null
}

/** Always shown next to a handle. It never decides about crew or blueprints. */
export const confirmationText = (confirmed: boolean) => confirmed ? 'bestätigt' : 'unbestätigt'

/**
 * Known holders per blueprint id, without the selected player. `complete` is
 * true only when the server vouches for complete holdings and answers for the
 * catalog shown; blueprint ids stay valid across catalogs, so known holders
 * count either way.
 */
export function parseCrewView(
  data: unknown, datasetVersion: string,
): { holders: Record<string, string[]>; complete: boolean } | null {
  if (!object(data) || data.contract_version !== 1 || typeof data.complete !== 'boolean' ||
    !Array.isArray(data.blueprints)) return null
  const holders: Record<string, string[]> = {}
  for (const b of data.blueprints) {
    if (!object(b) || !uuid(b.blueprint_id) || !Array.isArray(b.holders)) return null
    const names: string[] = []
    for (const h of b.holders) {
      if (!object(h) || typeof h.handle !== 'string' || typeof h.confirmed !== 'boolean') return null
      const handle = `${h.handle}, ${confirmationText(h.confirmed)}`
      names.push(typeof h.nickname === 'string' ? `${h.nickname} (${handle})` : handle)
    }
    if (names.length > 0) holders[b.blueprint_id] = names
  }
  const complete = data.complete && object(data.catalog) && data.catalog.dataset === datasetVersion
  return { holders, complete }
}

const MESSAGES: Record<string, string> = {
  AUTH_REQUIRED: 'Deine Anmeldung ist nicht mehr gültig. Bitte melde dich erneut an.',
  INVALID_INPUT: 'Die Eingabe ist ungültig. Ein Handle hat 1 bis 60 Zeichen.',
  PLAYER_ALREADY_LINKED: 'Dieser Handle ist in deinem Konto bereits aktiv.',
  PLAYER_LIMIT_REACHED: 'Du kannst höchstens fünf aktive Player führen.',
  LINK_NOT_ALLOWED: 'Dieser Player gehört nicht zu deinem Konto.',
  LINK_REVOKED: 'Dieser Player wurde bereits entfernt.',
  REVISION_CONFLICT: 'Dein Bestand hat sich inzwischen geändert. Bitte prüfe den aktuellen Stand und versuche es erneut.',
  OPERATION_ID_STALE: 'Die Seite war zu lange geöffnet. Bitte versuche es erneut.',
  NOT_A_CREW_MEMBER: 'Dein Konto ist kein Mitglied der aktiven Crew.',
  PLAYER_NOT_IN_CREW: 'Dieser Player ist nicht in der aktiven Crew.',
}

export function playerErrorCode(error: { message?: string } | null | undefined): string {
  const code = error?.message ?? ''
  return Object.hasOwn(MESSAGES, code) ? code : 'FAILED'
}

export function playerErrorText(code: unknown): string | null {
  if (typeof code !== 'string') return null
  return Object.hasOwn(MESSAGES, code) ? MESSAGES[code] : 'Die Änderung konnte nicht gespeichert werden. Bitte versuche es erneut.'
}
