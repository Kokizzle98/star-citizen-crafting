// Results of the RSI profile check and their German texts, shared by the server
// actions, the dialog and the reviewer page.

export type VerificationResult =
  | 'VERIFIED' | 'CODE_NOT_FOUND' | 'CODE_REPEATED' | 'WRONG_PROFILE' | 'UNREADABLE' | 'PAUSED' | 'CONFLICT'
  | 'RECHECK' | 'PROOF_RECORDED' | 'CLARIFICATION'
  | 'VERIFICATION_CLOSED' | 'VERIFICATION_EXPIRED' | 'RATE_LIMITED' | 'ALREADY_VERIFIED' | 'VERIFICATION_CONFLICT'
  | 'HANDLE_NOT_CHECKABLE' | 'LINK_REVOKED' | 'LINK_NOT_ALLOWED' | 'MANUAL_CHECK_NOT_AVAILABLE' | 'REVIEWER_REQUIRED'
  | 'AUTH_REQUIRED' | 'VERIFICATION_DISABLED' | 'FAILED'

const unclear = 'Die Zuordnung ist unklar oder bereits belegt. Eine bestehende Zuordnung wird nicht automatisch übertragen. Wende dich an den Betreiber.'
const TEXT: Record<VerificationResult, string> = {
  VERIFIED: 'Bestätigt.',
  CODE_NOT_FOUND: 'Code nicht gefunden. Prüfe Handle, vollständige Codezeile und APPLY. Sobald die Zeile in deinem öffentlichen Dossier unter Bio steht, wähle „Erneut prüfen“.',
  CODE_REPEATED: 'Der Code steht mehrfach in deiner Bio. Lass genau eine Zeile stehen und prüfe erneut.',
  WRONG_PROFILE: 'Zu diesem Handle gibt es kein passendes öffentliches Profil. Vergleiche den Handle mit deinen RSI-Profileinstellungen.',
  UNREADABLE: 'Dein Profil ist vorübergehend nicht lesbar. Versuche es später erneut oder frage eine manuelle Prüfung an.',
  PAUSED: 'RSI beantwortet Abrufe gerade nicht. VECTOR pausiert die automatische Prüfung für etwa eine Stunde. Du kannst eine manuelle Prüfung anfragen.',
  CONFLICT: unclear,
  VERIFICATION_CONFLICT: unclear,
  RECHECK: 'Für diesen Handle gibt es einen zweiten gültigen Nachweis. Beide Seiten müssen das Profil neu bestätigen. Entferne die alte Zeile, fordere einen neuen Code an und verwende nur diesen.',
  PROOF_RECORDED: 'Dein neuer Nachweis ist gespeichert. Die Prüfung der anderen Seite steht noch aus. Bis dahin gilt dein Handle als unbestätigt.',
  CLARIFICATION: 'Die Nachweise entscheiden nicht eindeutig. Eine unabhängige Klärung ist nötig. Wende dich an den Betreiber. Bis dahin gilt dein Handle als unbestätigt.',
  VERIFICATION_CLOSED: 'Dieser Code gilt nicht mehr. Entferne die alte Zeile und fordere einen neuen Code an.',
  VERIFICATION_EXPIRED: 'Der Code ist abgelaufen. Entferne die alte Zeile und fordere einen neuen Code an.',
  RATE_LIMITED: 'Zu viele Versuche in kurzer Zeit. Warte einen Moment und versuche es erneut.',
  ALREADY_VERIFIED: 'Dieser Player ist bereits bestätigt.',
  HANDLE_NOT_CHECKABLE: 'Dieser Handle entspricht nicht der Schreibweise von RSI (3 bis 30 Zeichen, Buchstaben, Ziffern, - und _). Lege den Player mit dem genauen Handle neu an.',
  LINK_REVOKED: 'Dieser Player wurde entfernt.',
  LINK_NOT_ALLOWED: 'Dieser Player gehört nicht zu deinem Konto.',
  MANUAL_CHECK_NOT_AVAILABLE: 'Eine manuelle Prüfung gibt es nur bei technischen Problemen der automatischen Prüfung.',
  REVIEWER_REQUIRED: 'Dafür fehlt dir die Prüferberechtigung.',
  AUTH_REQUIRED: 'Deine Anmeldung ist nicht mehr gültig. Bitte melde dich erneut an.',
  VERIFICATION_DISABLED: 'Die RSI-Bestätigung ist zurzeit abgeschaltet.',
  FAILED: 'Die Prüfung konnte nicht abgeschlossen werden. Bitte versuche es erneut.',
}

export const verificationText = (result: VerificationResult) => TEXT[result]
export const verificationResult = (value: unknown): VerificationResult =>
  typeof value === 'string' && Object.hasOwn(TEXT, value) ? value as VerificationResult : 'FAILED'

export type VerificationCode = {
  requestId: string
  handle: string
  code: string
  /** Remaining time at the server, so a wrong local clock does not matter. */
  validForMs: number
}

/** Own players whose confirmation is suspended, by id. Null when unreadable. */
export function parseDisputes(data: unknown): Map<string, { status: VerificationResult; respondUntil: string | null }> | null {
  if (!Array.isArray(data)) return null
  const disputes = new Map<string, { status: VerificationResult; respondUntil: string | null }>()
  for (const row of data) {
    if (!['RECHECK', 'PROOF_RECORDED', 'CLARIFICATION'].includes(row?.status) || typeof row.game_account_id !== 'string') return null
    disputes.set(row.game_account_id, { status: row.status, respondUntil: typeof row.respond_until === 'string' ? row.respond_until : null })
  }
  return disputes
}

export const RSI_SETTINGS_URL = 'https://robertsspaceindustries.com/en/account/settings/profile'
export const VERIFICATION_HELP_PATH = '/hilfe/rsi-verifizierung'
