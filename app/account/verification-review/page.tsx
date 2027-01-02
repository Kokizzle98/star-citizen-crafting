import { notFound } from 'next/navigation'
import { requireUser } from '@/lib/auth/authorization'
import { RSI_CITIZEN_BASE } from '@/lib/players/rsi-profile'
import { verificationResult, verificationText } from '@/lib/players/rsi-verification'
import { decideVerification } from './actions'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Manuelle RSI-Prüfung | VECTOR' }

type Props = { searchParams?: Promise<{ ergebnis?: string | string[] }> }
type Request = { request_id: string; handle: string; expires_at: string }

// The database decides who is a reviewer; for everyone else there is no page.
export default async function VerificationReviewPage({ searchParams: query }: Props) {
  const searchParams = await query
  if (process.env.RSI_VERIFICATION_ENABLED !== 'true') notFound()
  const { supabase } = await requireUser()
  const { data, error } = await supabase.rpc('list_manual_verifications_v1', { p_contract_version: 1 })
  if (error) notFound()
  const requests = data as Request[]

  return (
    <section className="account-security">
      <h1>Manuelle RSI-Prüfung</h1>
      <p>
        Öffne das Originalprofil über den Link. Lies den „Handle name“ und die Codezeile unter „Bio“ selbst ab und trage
        beides ein. Nimm keine Codes, Links oder Screenshots von anderen an. Ist etwas unklar, trage nichts ein.
      </p>
      {searchParams?.ergebnis && <p role="status" className="blueprint-notice">{verificationText(verificationResult(searchParams.ergebnis))}</p>}
      {requests.length === 0 && <p>Keine offenen Anfragen.</p>}
      {requests.map((request) => (
        <form action={decideVerification} key={request.request_id} className="account-security__form">
          <h2>{request.handle}</h2>
          <p>
            <a href={RSI_CITIZEN_BASE + encodeURIComponent(request.handle)} target="_blank" rel="noopener noreferrer">Citizen Dossier öffnen</a>
            {' · '}Gültig bis {new Date(request.expires_at).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' })} Uhr
          </p>
          <input type="hidden" name="request" value={request.request_id} />
          <label htmlFor={`handle-${request.request_id}`}>Abgelesener Handle name</label>
          <input id={`handle-${request.request_id}`} name="handle" required autoComplete="off" />
          <label htmlFor={`line-${request.request_id}`}>Abgelesene Codezeile</label>
          <input id={`line-${request.request_id}`} name="line" required autoComplete="off" spellCheck={false} />
          <button type="submit">Bestätigen</button>
        </form>
      ))}
    </section>
  )
}
