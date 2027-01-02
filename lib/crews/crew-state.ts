// Pure validation of get_my_crews_v1 and get_crew_v1 for the web pages, plus
// their German texts. No I/O; anything unexpected is a read error, never an
// empty list.

export type CrewRole = 'OWNER' | 'ADMIN' | 'MEMBER'
export type CrewPlayer = { id: string; handle: string; confirmed: boolean }
export type Invitation = {
  id: string; crewName: string; crewDescription: string | null; invitedBy: string | null; createdAt: string
}
export type MyCrews = {
  nickname: string | null
  crews: { id: string; name: string; role: CrewRole; active: boolean; players: string[] }[]
  invitations: Invitation[]
  players: CrewPlayer[]
}
/** Own membership in a crew that is archived: it can only be left. */
export type ArchivedCrew = { id: string; name: string; role: CrewRole; lastOwner: boolean; players: string[] }
export type CrewMember = {
  nickname: string | null; role: CrewRole; self: boolean; players: { handle: string; confirmed: boolean }[]
}
export type Crew = {
  id: string; name: string; description: string | null; role: CrewRole; active: boolean; revision: number
  ownPlayers: (CrewPlayer & { joined: boolean })[]
  members: CrewMember[]
  /** null: the role does not show invitations. */
  invitations: { id: string; nickname: string | null; invitedBy: string | null; createdAt: string }[] | null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

type Json = Record<string, unknown>
class Unexpected extends Error {}
const must = <T>(value: unknown, ok: (value: unknown) => boolean): T => {
  if (!ok(value)) throw new Unexpected()
  return value as T
}
const object = (value: unknown) =>
  must<Json>(value, (v) => typeof v === 'object' && v !== null && !Array.isArray(v))
const list = <T>(value: unknown, read: (row: Json) => T): T[] =>
  must<unknown[]>(value, Array.isArray).map((row) => read(object(row)))
const uuid = (value: unknown) => must<string>(value, isUuid)
const text = (value: unknown) => must<string>(value, (v) => typeof v === 'string')
const maybeText = (value: unknown) => must<string | null>(value, (v) => v === null || typeof v === 'string')
const flag = (value: unknown) => must<boolean>(value, (v) => typeof v === 'boolean')
const role = (value: unknown) => must<CrewRole>(value, (v) => v === 'OWNER' || v === 'ADMIN' || v === 'MEMBER')

function parse<T>(data: unknown, read: (row: Json) => T): T | null {
  try {
    const row = object(data)
    return row.contract_version === 1 ? read(row) : null
  } catch (error) {
    if (error instanceof Unexpected) return null
    throw error
  }
}

const player = (p: Json): CrewPlayer => ({ id: uuid(p.game_account_id), handle: text(p.handle), confirmed: flag(p.confirmed) })

export const parseMyCrews = (data: unknown): MyCrews | null => parse(data, (row) => ({
  nickname: maybeText(row.nickname),
  crews: list(row.crews, (c) => ({
    id: uuid(c.group_id), name: text(c.name), role: role(c.role), active: flag(c.active),
    players: must<unknown[]>(c.players, Array.isArray).map(text),
  })),
  invitations: list(row.invitations, (i) => ({
    id: uuid(i.invite_id), crewName: text(i.crew_name), crewDescription: maybeText(i.crew_description),
    invitedBy: maybeText(i.invited_by), createdAt: text(i.created_at),
  })),
  players: list(row.players, player),
}))

export const parseArchivedCrews = (data: unknown): ArchivedCrew[] | null => parse(data, (row) => list(row.crews, (c) => ({
  id: uuid(c.group_id), name: text(c.name), role: role(c.role), lastOwner: flag(c.last_owner),
  players: must<unknown[]>(c.players, Array.isArray).map(text),
})))

export const parseCrew = (data: unknown): Crew | null => parse(data, (row) => ({
  id: uuid(row.group_id), name: text(row.name), description: maybeText(row.description),
  role: role(row.role), active: flag(row.active),
  revision: must<number>(row.account_revision, Number.isSafeInteger),
  ownPlayers: list(row.own_players, (p) => ({ ...player(p), joined: flag(p.joined) })),
  members: list(row.members, (m) => ({
    nickname: maybeText(m.nickname), role: role(m.role), self: flag(m.self),
    players: list(m.players, (p) => ({ handle: text(p.handle), confirmed: flag(p.confirmed) })),
  })),
  invitations: row.invitations === null ? null : list(row.invitations, (i) => ({
    id: uuid(i.invite_id), nickname: maybeText(i.nickname), invitedBy: maybeText(i.invited_by), createdAt: text(i.created_at),
  })),
}))

export const ROLE_TEXT: Record<CrewRole, string> = { OWNER: 'Owner', ADMIN: 'Admin', MEMBER: 'Mitglied' }

/** What the page offers. The database decides again on every request. */
export function memberActions(own: CrewRole, target: Pick<CrewMember, 'role' | 'self' | 'nickname'>) {
  const manageable = !target.self && target.nickname !== null && own !== 'MEMBER' && target.role !== 'OWNER'
  return {
    newRole: manageable ? (target.role === 'ADMIN' ? 'MEMBER' as const : 'ADMIN' as const) : null,
    remove: manageable && (own === 'OWNER' || target.role === 'MEMBER'),
    transfer: manageable && own === 'OWNER',
  }
}

export const isLastOwner = (crew: Pick<Crew, 'role' | 'members'>) =>
  crew.role === 'OWNER' && crew.members.filter((member) => member.role === 'OWNER').length === 1

const ERRORS: Record<string, string> = {
  AUTH_REQUIRED: 'Deine Anmeldung ist nicht mehr gültig. Bitte melde dich erneut an.',
  OPERATION_ID_STALE: 'Die Seite war zu lange geöffnet. Bitte versuche es erneut.',
  REVISION_CONFLICT: 'Dein Stand hat sich inzwischen geändert. Bitte prüfe ihn und versuche es erneut.',
  INVALID_NICKNAME: 'Ein Spitzname hat 3 bis 24 Zeichen: Buchstaben ohne Umlaute, Ziffern, „_“ und „-“.',
  NICKNAME_TAKEN: 'Dieser Spitzname ist bereits vergeben.',
  NICKNAME_ALREADY_SET: 'Dein Spitzname ist bereits festgelegt.',
  NICKNAME_REQUIRED: 'Lege zuerst deinen Spitznamen fest.',
  INVALID_CREW_NAME: 'Ein Crew-Name hat 3 bis 60 Zeichen.',
  DESCRIPTION_TOO_LONG: 'Die Beschreibung darf höchstens 500 Zeichen haben.',
  INVALID_INPUT: 'Die Eingabe ist ungültig. Ein Handle hat 1 bis 60 Zeichen.',
  PLAYER_ALREADY_LINKED: 'Dieser Handle ist in deinem Konto bereits aktiv.',
  PLAYER_LIMIT_REACHED: 'Du kannst höchstens fünf aktive Player führen.',
  PLAYER_REQUIRED: 'Wähle mindestens einen Player, mit dem du beitreten möchtest. Die Einladung ist noch offen.',
  LINK_NOT_ALLOWED: 'Dieser Player gehört nicht zu deinem Konto. Es wurde nichts geändert.',
  LINK_REVOKED: 'Dieser Player wurde inzwischen entfernt. Es wurde nichts geändert.',
  PLAYER_NOT_IN_CREW: 'Dieser Player ist nicht in der Crew.',
  INVITE_NOT_PENDING: 'Diese Einladung ist nicht mehr offen.',
  INVITE_ALREADY_PENDING: 'Für diesen Spitznamen gibt es bereits eine offene Einladung.',
  PROFILE_NOT_FOUND: 'Zu diesem Spitznamen gibt es kein VECTOR-Konto. Achte auf die genaue Schreibweise. Der RSI-Handle funktioniert hier nicht.',
  CANNOT_INVITE_SELF: 'Du kannst dich nicht selbst einladen.',
  ALREADY_A_CREW_MEMBER: 'Dieses Konto ist bereits Mitglied der Crew.',
  NOT_A_CREW_MEMBER: 'Du bist kein Mitglied dieser Crew, oder es gibt sie nicht mehr.',
  CREW_ARCHIVED: 'Diese Crew ist archiviert und kann nicht mehr genutzt werden. Verlassen kannst du sie unter „Meine Crews“.',
  ADMIN_REQUIRED: 'Dafür brauchst du die Rolle Admin oder Owner. Deine Rolle wurde möglicherweise geändert.',
  OWNER_REQUIRED: 'Das kann nur ein Owner der Crew.',
  TARGET_IS_OWNER: 'Ein Owner kann nicht entfernt oder herabgestuft werden.',
  TARGET_ALREADY_OWNER: 'Dieses Mitglied ist bereits Owner.',
  TARGET_NOT_MEMBER: 'Dieses Konto ist kein Mitglied der Crew mehr.',
  SELF_ROLE_CHANGE_FORBIDDEN: 'Deine eigene Rolle kannst du nicht ändern.',
  USE_LEAVE_CREW: 'Nutze „Crew verlassen“, um selbst auszutreten.',
  LAST_OWNER_PROTECTED: 'Du bist der einzige Owner. Übergib die Crew zuerst an ein anderes Mitglied, dann kannst du sie verlassen.',
}

/** Codes after which the page of the crew cannot be shown any more. */
export const CREW_CLOSED: readonly string[] = ['NOT_A_CREW_MEMBER', 'CREW_ARCHIVED']

export const crewErrorCode = (error: { message?: string } | null | undefined) =>
  Object.hasOwn(ERRORS, error?.message ?? '') ? error!.message! : 'FAILED'

export function crewErrorText(code: unknown): string | null {
  if (typeof code !== 'string') return null
  return Object.hasOwn(ERRORS, code) ? ERRORS[code]
    : 'Die Änderung konnte nicht gespeichert werden. Bitte versuche es erneut.'
}

const SUCCESS: Record<string, string> = {
  spitzname: 'Dein Spitzname ist festgelegt. Damit können dich Crews einladen.',
  player: 'Der Player wurde angelegt. Du kannst ihn jetzt für deine Crew wählen.',
  erstellt: 'Die Crew ist angelegt und du bist ihr Owner. Wähle jetzt, welche deiner Player mitmachen.',
  geaendert: 'Name und Beschreibung sind gespeichert.',
  eingeladen: 'Die Einladung ist offen. Sie erscheint im eingeladenen Konto unter „Meine Crews“.',
  zurueckgezogen: 'Die Einladung ist zurückgezogen.',
  angenommen: 'Du bist jetzt Mitglied der Crew.',
  abgelehnt: 'Du hast die Einladung abgelehnt.',
  rolle: 'Die Rolle ist geändert.',
  uebergeben: 'Die Crew ist übergeben. Du bist jetzt Admin.',
  entfernt: 'Das Mitglied und alle seine Player sind nicht mehr in der Crew.',
  verlassen: 'Du hast die Crew mit allen deinen Playern verlassen. Dein Besitz und deine anderen Crews sind unverändert.',
  beigetreten: 'Der Player macht jetzt in der Crew mit.',
  ausgetragen: 'Der Player ist ausgetragen. Dein Konto und deine anderen Player bleiben in der Crew.',
}
export const crewSuccessText = (code: unknown) =>
  typeof code === 'string' && Object.hasOwn(SUCCESS, code) ? SUCCESS[code] : null

export const invitationCountText = (count: number) => count === 1 ? '1 offene Einladung' : `${count} offene Einladungen`
export const crewDate = (value: string) => new Date(value).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' })
