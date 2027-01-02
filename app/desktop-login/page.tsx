import { redirect } from 'next/navigation'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { desktopLoginErrorText, desktopLoginPath, parseDesktopLoginParams } from '@/lib/desktop/desktop-login'
import { connectDesktop } from './actions'

export const dynamic = 'force-dynamic'

type Props = { searchParams?: Promise<Record<string, string | string[] | undefined>> }

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="vector-login" aria-labelledby="desktop-login-title">
      <div className="vector-login__panel">
        <div className="vector-login__brand" aria-hidden="true">VECTOR</div>
        <p className="vector-login__eyebrow">VECTOR DESKTOP</p>
        <h1 id="desktop-login-title">{title}</h1>
        {children}
      </div>
    </section>
  )
}

export default async function DesktopLoginPage({ searchParams: query }: Props) {
  const searchParams = await query
  const params = parseDesktopLoginParams({
    state: searchParams?.state, port: searchParams?.port, geraet: searchParams?.geraet,
  })
  if (!params) {
    return (
      <Panel title="Ungültiger Anmeldelink">
        <p className="vector-login__description">
          Dieser Link ist unvollständig oder ungültig. Starte die Anmeldung bitte direkt in Vector Desktop neu.
        </p>
      </Panel>
    )
  }

  const supabase = createSupabaseServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect(`/login?next=${encodeURIComponent(desktopLoginPath(params))}`)

  const { data: access, error } = await supabase.rpc('desktop_my_access')
  if (error || !access) {
    return (
      <Panel title="Nicht verfügbar">
        <p className="vector-login__description">Der Freigabestatus konnte nicht geladen werden. Bitte versuche es später erneut.</p>
      </Panel>
    )
  }

  if (access.gesperrt) {
    return (
      <Panel title="Zugang gesperrt">
        <p className="vector-login__description">Dein Zugang zu Vector Desktop ist gesperrt. Wende dich an den Betreiber.</p>
      </Panel>
    )
  }
  if (!access.freigegeben) {
    return (
      <Panel title="Noch nicht freigegeben">
        <p className="vector-login__description">
          Du bist als <strong>{access.anzeigename}</strong> angemeldet, aber dein Konto ist für Vector Desktop noch
          nicht freigegeben. Sobald der Betreiber dich freigibt, kannst du die Anmeldung in Vector neu starten.
        </p>
      </Panel>
    )
  }

  const failure = desktopLoginErrorText(searchParams?.fehler)
  return (
    <Panel title="Vector Desktop verbinden">
      <p className="vector-login__description">
        Du bist als <strong>{access.anzeigename}</strong> angemeldet. Soll das Gerät <strong>{params.geraet}</strong> mit
        deinem Konto verbunden werden? Vector bekommt dafür einen eigenen Geräteschlüssel, nie dein Passwort.
      </p>
      {failure && <p role="alert" className="vector-login__notice">{failure}</p>}
      <form action={connectDesktop}>
        <input type="hidden" name="state" value={params.state} />
        <input type="hidden" name="port" value={String(params.port)} />
        <input type="hidden" name="geraet" value={params.geraet} />
        <button type="submit">Vector verbinden</button>
      </form>
      <p className="vector-login__notice">
        Hast du die Anmeldung nicht selbst in Vector gestartet? Dann schließe diese Seite einfach.
      </p>
    </Panel>
  )
}
