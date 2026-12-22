'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  cancelVerification, checkVerification, requestManualVerification, startVerification,
} from '@/app/account/security/verification-actions'
import {
  RSI_SETTINGS_URL, VERIFICATION_HELP_PATH, verificationText, type VerificationCode, type VerificationResult,
} from '@/lib/players/rsi-verification'

const REMOVE_CODE = 'Entferne die Codezeile jetzt aus deiner RSI-Biografie und speichere mit APPLY. Deinen übrigen Text lässt du stehen.'
const ENDED: VerificationResult[] = ['VERIFICATION_CLOSED', 'VERIFICATION_EXPIRED', 'CONFLICT', 'RECHECK', 'PROOF_RECORDED', 'CLARIFICATION',
  'ALREADY_VERIFIED', 'LINK_REVOKED']

export function RsiVerificationDialog({ player, handle }: { player: string; handle: string }) {
  const router = useRouter()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const codeRef = useRef<HTMLInputElement>(null)
  const [code, setCode] = useState<VerificationCode | null>(null)
  const [endsAt, setEndsAt] = useState(0)
  const [remaining, setRemaining] = useState(0)
  const [result, setResult] = useState<VerificationResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [manual, setManual] = useState(false)
  // A late answer of an abandoned check must not change a newer dialog state.
  const generation = useRef(0)

  const expire = useCallback(() => {
    setCode(null)
    setResult('VERIFICATION_EXPIRED')
  }, [])
  useEffect(() => {
    if (!code) return
    const tick = () => {
      const left = Math.max(0, endsAt - performance.now())
      setRemaining(left)
      if (left === 0) expire()
    }
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [code, endsAt, expire])

  function reset() {
    generation.current++
    setCode(null); setResult(null); setNote(''); setManual(false); setBusy(false)
  }

  async function run<T>(work: () => Promise<T>, done: (value: T) => void) {
    const mine = ++generation.current
    setBusy(true); setNote('')
    try {
      const value = await work()
      if (mine === generation.current) done(value)
    } catch {
      if (mine === generation.current) setResult('FAILED')
    } finally {
      if (mine === generation.current) setBusy(false)
    }
  }

  const start = () => run(() => startVerification(player), (answer) => {
    if ('error' in answer) { setResult(answer.error); return }
    setResult(null); setManual(false)
    setEndsAt(performance.now() + answer.code.validForMs)
    setRemaining(answer.code.validForMs)
    setCode(answer.code)
  })

  const check = () => code && run(() => checkVerification(code.requestId), (answer) => {
    setResult(answer)
    if (answer === 'VERIFIED' || ENDED.includes(answer)) setCode(null)
    if (['VERIFIED', 'RECHECK', 'PROOF_RECORDED', 'CLARIFICATION'].includes(answer)) router.refresh()
  })

  const askManual = () => code && run(() => requestManualVerification(code.requestId), (answer) => {
    if (answer === 'REQUESTED') setManual(true)
    else setResult(answer)
  })

  async function copy() {
    if (!code) return
    try {
      await navigator.clipboard.writeText(code.code)
      setNote('Code kopiert.')
    } catch {
      codeRef.current?.focus()
      codeRef.current?.select()
      setNote('Kopieren ist hier gesperrt. Der Code ist markiert: Kopiere ihn mit Strg+C oder über das Kontextmenü.')
    }
  }

  function cancel() {
    const open = code
    reset()
    if (open) {
      void cancelVerification(open.requestId).catch(() => {})
      setNote(`Abgebrochen, der Code ist ungültig. ${REMOVE_CODE}`)
    } else {
      dialogRef.current?.close()
    }
  }

  const minutes = Math.floor(remaining / 60_000)
  const seconds = String(Math.floor((remaining % 60_000) / 1000)).padStart(2, '0')
  const technical = result === 'UNREADABLE' || result === 'PAUSED'
  const titleId = `rsi-${player}`

  return <>
    <button type="button" onClick={() => { reset(); dialogRef.current?.showModal() }}>RSI-Profil bestätigen</button>
    <dialog ref={dialogRef} className="rsi-dialog" aria-labelledby={titleId}
      onCancel={(event) => { if (code) { event.preventDefault(); cancel() } }}>
      <h3 id={titleId}>RSI-Profil {handle} bestätigen</h3>

      {result === 'VERIFIED' ? (
        <div role="status">
          <p><strong>{handle}</strong> ist seit {new Date().toLocaleDateString('de-DE')} bestätigt.</p>
          <p>{REMOVE_CODE} Die Bestätigung bleibt erhalten.</p>
          <p><a href={RSI_SETTINGS_URL} target="_blank" rel="noopener noreferrer">RSI-Profil öffnen</a></p>
        </div>
      ) : <>
        {!code && <>
          <p>
            Du zeigst mit einer Codezeile in deiner öffentlichen RSI-Biografie, dass du dieses Profil bearbeiten kannst.
            Vergleiche <strong>{handle}</strong> vorher mit dem Feld „Handle“ in deinen{' '}
            <a href={RSI_SETTINGS_URL} target="_blank" rel="noopener noreferrer">RSI-Profileinstellungen</a>.
          </p>
          <p>
            Verwende nur einen Code, den du selbst hier angefordert hast. Gib dein RSI-Passwort und deine
            Zwei-Faktor-Codes nur bei RSI ein. Ein neuer Code macht einen früheren ungültig.
          </p>
          <button type="button" onClick={start} disabled={busy}>{busy ? 'Wird erstellt …' : 'Code anfordern'}</button>
        </>}

        {code && <>
          <label htmlFor={`${titleId}-code`}>Dein Code für {code.handle}</label>
          <div className="rsi-dialog__code">
            <input id={`${titleId}-code`} ref={codeRef} readOnly value={code.code} autoComplete="off" spellCheck={false}
              onFocus={(event) => event.currentTarget.select()} />
            <button type="button" onClick={copy}>Code kopieren</button>
          </div>
          <p>Gültig für {minutes}:{seconds} Minuten</p>
          <ol>
            <li>
              <a href={RSI_SETTINGS_URL} target="_blank" rel="noopener noreferrer">RSI-Profil öffnen</a> und mit dem
              Spielkonto {code.handle} anmelden.
            </li>
            <li>Unter „Website“ bei <strong>Biography</strong> auf den Pfeil klicken. „Edit Biography“ öffnet sich.</li>
            <li>In „Personal summary (optional)“ am Textende eine neue Zeile beginnen und nur den Code einfügen. Deinen Text stehen lassen.</li>
            <li>Auf <strong>APPLY</strong> klicken und hierher zurückkehren.</li>
          </ol>
          <details>
            <summary>Was prüft VECTOR?</summary>
            <p>
              Die Codezeile ist bis zum Entfernen öffentlich sichtbar. Mit „Jetzt verifizieren“ ruft VECTOR dein
              öffentliches Citizen Dossier einmal ohne Anmeldung ab und vergleicht Profiladresse, „Handle name“ und
              die Codezeile unter „Bio“. Gespeichert werden ein Prüfwert bis zum Abschluss und bei Erfolg Status,
              Methode und Zeitpunkt, nicht der Code, deine Bio oder die Seite. Die Bestätigung ist keine Bestätigung
              durch CIG.
            </p>
          </details>
          <button type="button" onClick={check} disabled={busy}>
            {busy ? 'Wird geprüft …' : result ? 'Erneut prüfen' : 'Jetzt verifizieren'}
          </button>
        </>}

        {result && <div role="alert" className="rsi-dialog__error">
          <p>{verificationText(result)}</p>
          {(result === 'CONFLICT' || result === 'PROOF_RECORDED' || result === 'CLARIFICATION') && <p>{REMOVE_CODE}</p>}
          <p><a href={`${VERIFICATION_HELP_PATH}#probleme`} target="_blank" rel="noopener">Hilfe zu dieser Meldung</a></p>
        </div>}
        {code && technical && !manual && (
          <button type="button" onClick={askManual} disabled={busy}>Manuelle Prüfung anfragen</button>
        )}
        {manual && <p role="status">
          Angefragt. Lass die Codezeile sichtbar, bis der Player bestätigt oder der Code abgelaufen ist. Danach
          forderst du einen neuen an. Schicke niemandem den Code, Screenshots oder Zugangsdaten.
        </p>}
      </>}

      <p role="status">{note}</p>
      <div className="rsi-dialog__actions">
        <a href={VERIFICATION_HELP_PATH} target="_blank" rel="noopener">Ausführliche Anleitung</a>
        <button type="button" onClick={cancel}>{code ? 'Abbrechen' : 'Schließen'}</button>
      </div>
    </dialog>
  </>
}
