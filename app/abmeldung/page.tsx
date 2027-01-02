import Link from 'next/link'

export const metadata = { title: 'Abmeldung | VECTOR' }

type Props = { searchParams?: Promise<{ status?: string | string[]; scope?: string | string[] }> }

// Shown only when a sign-out was not confirmed. It must work without a session
// and while the sign-in service does not answer, so it reads nothing.
export default async function SignOutPage({ searchParams: query }: Props) {
  const searchParams = await query
  const global = searchParams?.scope === 'global'
  if (searchParams?.status === 'beendet') {
    return (
      <section className="account-security">
        <h1>Andere Geräte sind noch angemeldet</h1>
        <p role="alert" className="blueprint-notice blueprint-notice--error">
          Diese Anmeldung war schon beendet. Deshalb konnte VECTOR deine anderen Browser und Vector Desktop nicht abmelden.
        </p>
        <p>Melde dich neu an und wähle unter „Account &amp; Sicherheit“ noch einmal „Auf allen Geräten abmelden“.</p>
        <p><Link href="/login?next=/account/security">Neu anmelden</Link></p>
      </section>
    )
  }
  return (
    <section className="account-security">
      <h1>Abmeldung nicht bestätigt</h1>
      <p role="alert" className="blueprint-notice blueprint-notice--error">
        {global
          ? 'Die Abmeldung auf allen Geräten wurde nicht bestätigt. Du bist wahrscheinlich überall noch angemeldet.'
          : 'Die Abmeldung wurde nicht bestätigt. Du bist in diesem Browser wahrscheinlich noch angemeldet.'}
      </p>
      <p>Bitte versuche es erneut. An einem fremden Gerät schließe den Browser nicht, bevor die Abmeldung geklappt hat.</p>
      <form action="/auth/signout" method="post">
        {global && <input type="hidden" name="scope" value="global" />}
        <button type="submit">Erneut abmelden</button>
      </form>
      <p><Link href="/account/security">Zurück zu Account &amp; Sicherheit</Link></p>
    </section>
  )
}
