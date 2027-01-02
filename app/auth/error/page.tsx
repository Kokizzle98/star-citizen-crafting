import Link from 'next/link'

export const metadata = { title: 'Verknüpfung nicht möglich | VECTOR' }

// Where /auth/callback ends when a game identity was not linked. It reads
// nothing and repeats nothing from the address.
export default function AuthErrorPage() {
  return (
    <section className="account-security">
      <h1>Verknüpfung nicht möglich</h1>
      <p role="alert" className="blueprint-notice blueprint-notice--error">
        Es wurde nichts verknüpft. Die Funktion ist nicht verfügbar oder die Anfrage ist abgelaufen.
      </p>
      <p><Link href="/account/security">Zu Account &amp; Sicherheit</Link></p>
    </section>
  )
}
