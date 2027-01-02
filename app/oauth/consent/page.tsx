import { redirect } from 'next/navigation'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { isDesktopCallback, parseAuthorizationId, parseConsentRequest, scopeText } from '@/lib/desktop/desktop-consent'
import { approveDesktop, denyDesktop } from './actions'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Vector Desktop anmelden' }

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="vector-login" aria-labelledby="consent-title">
      <div className="vector-login__panel">
        <div className="vector-login__brand" aria-hidden="true">VECTOR</div>
        <p className="vector-login__eyebrow">PERSÖNLICHE ANMELDUNG</p>
        <h1 id="consent-title">{title}</h1>
        {children}
      </div>
    </section>
  )
}

const invalid = (
  <Panel title="Anmeldung nicht möglich">
    <p className="vector-login__description">
      Diese Anfrage ist ungültig, abgelaufen oder bereits beantwortet. Starte die Anmeldung in Vector Desktop neu.
    </p>
  </Panel>
)

type Props = { searchParams?: Promise<{ authorization_id?: string | string[] }> }

export default async function ConsentPage({ searchParams: query }: Props) {
  const searchParams = await query
  const id = parseAuthorizationId(searchParams?.authorization_id)
  if (!id) return invalid

  const supabase = createSupabaseServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect(`/login?next=${encodeURIComponent(`/oauth/consent?authorization_id=${id}`)}`)

  const { data } = await supabase.auth.oauth.getAuthorizationDetails(id)
  const { data: profile } = await supabase.from('profiles').select('nickname').eq('id', user.id).maybeSingle()
  const account = <p className="vector-login__description">Angemeldetes Konto: <strong>{profile?.nickname ?? 'VECTOR Account'}</strong></p>

  // Consent was given earlier: Supabase Auth answers with the finished address.
  // The user still has to continue on purpose.
  if (data && 'redirect_url' in data) {
    if (!isDesktopCallback(data.redirect_url)) return invalid
    return (
      <Panel title="Vector Desktop anmelden">
        {account}
        <p className="vector-login__description">Du hast dem Zugriff bereits zugestimmt.</p>
        <a className="vector-login__submit" href={data.redirect_url}>Anmeldung fortsetzen</a>
        <p className="vector-login__notice">
          Hast du die Anmeldung nicht selbst gestartet? Dann schließe diese Seite. Den Zugriff kannst du unter
          Account &amp; Sicherheit entziehen.
        </p>
      </Panel>
    )
  }

  const request = parseConsentRequest(data)
  if (!request) return invalid
  return (
    <Panel title={`${request.client} anmelden?`}>
      {account}
      <p className="vector-login__description">
        <strong>{request.client}</strong> möchte in deinem Namen auf VECTOR zugreifen: deine Player lesen und neu
        erspielte Blueprints eintragen. Dein Passwort bekommt das Programm nicht.
      </p>
      {request.scopes.length > 0 && (
        <ul className="vector-login__description">
          {request.scopes.map((scope) => <li key={scope}>{scopeText(scope)}</li>)}
        </ul>
      )}
      <p className="vector-login__description">Antwort geht an dieses Gerät: <code>{request.address}</code></p>
      <form action={approveDesktop} className="vector-login__form">
        <input type="hidden" name="authorization" value={id} />
        <button type="submit" className="vector-login__submit">Zugriff erlauben</button>
      </form>
      <form action={denyDesktop} className="vector-login__form">
        <input type="hidden" name="authorization" value={id} />
        <button type="submit">Ablehnen</button>
      </form>
      <p className="vector-login__notice">Hast du die Anmeldung nicht selbst in Vector Desktop gestartet? Dann lehne ab.</p>
    </Panel>
  )
}
