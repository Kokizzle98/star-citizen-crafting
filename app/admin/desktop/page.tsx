import { createSupabaseServerClient } from '@/lib/supabase/server'
import { revokeDesktopDevice, setDesktopAccess } from './actions'

export const dynamic = 'force-dynamic'

type UserRow = {
  user_id: string; anzeigename: string; registriert_am: string; freigegeben: boolean; gesperrt: boolean
  freigegeben_am: string | null; gesperrt_am: string | null; aktive_geraete: number; letzter_zugriff: string | null
}
type DeviceRow = {
  geraet_id: string; anzeigename: string; geraet: string; app_version: string | null
  erstellt: string; zuletzt: string | null; widerrufen: string | null
}
type LogRow = {
  zeit: string; anzeigename: string | null; geraet: string | null; aktion: string
  asset_id: number | null; bytes: number | null; ergebnis: string
}

const time = (v: string | null) => (v ? new Date(v).toLocaleString('de-DE', { timeZone: 'Europe/Berlin' }) : '–')
const size = (b: number | null) => (b == null ? '' : `${(b / 1024 ** 2).toFixed(1)} MB`)

function statusLabel(u: UserRow) {
  if (u.gesperrt) return 'Gesperrt'
  return u.freigegeben ? 'Freigegeben' : 'Nicht freigegeben'
}

function AccessButtons({ user }: { user: UserRow }) {
  const choices = user.gesperrt
    ? [['entsperren', 'Entsperren']]
    : user.freigegeben
      ? [['sperren', 'Sperren'], ['entziehen', 'Freigabe entziehen']]
      : [['freigeben', 'Freigeben'], ['sperren', 'Sperren']]
  return (
    <>
      {choices.map(([choice, label]) => (
        <form key={choice} action={setDesktopAccess} style={{ display: 'inline', marginRight: '.4rem' }}>
          <input type="hidden" name="userId" value={user.user_id} />
          <input type="hidden" name="choice" value={choice} />
          <button type="submit">{label}</button>
        </form>
      ))}
    </>
  )
}

export default async function DesktopAdminPage() {
  const supabase = createSupabaseServerClient()
  const [users, devices, log] = await Promise.all([
    supabase.rpc('desktop_admin_list_users'),
    supabase.rpc('desktop_admin_list_devices'),
    supabase.rpc('desktop_admin_access_log', { p_limit: 200 }),
  ])
  if (users.error || devices.error || log.error) {
    return <><h1>Vector Desktop</h1><p>Die Freigaben konnten nicht geladen werden.</p></>
  }
  const userRows = (users.data ?? []) as UserRow[]
  const deviceRows = (devices.data ?? []) as DeviceRow[]
  const logRows = (log.data ?? []) as LogRow[]

  return (
    <>
      <h1>Vector Desktop: Freigaben</h1>
      <p>
        Nur freigegebene, nicht gesperrte Nutzer können Vector Desktop verbinden und 3D-Modelle laden.
        Sperren wirkt sofort auf alle Geräte des Nutzers.
      </p>

      <h2>Nutzer</h2>
      <table>
        <thead><tr><th>Name</th><th>Registriert</th><th>Status</th><th>Seit</th><th>Geräte</th><th>Letzter Zugriff</th><th>Aktion</th></tr></thead>
        <tbody>
          {userRows.map(u => (
            <tr key={u.user_id}>
              <td>{u.anzeigename}</td>
              <td>{time(u.registriert_am)}</td>
              <td>{statusLabel(u)}</td>
              <td>{time(u.gesperrt ? u.gesperrt_am : u.freigegeben_am)}</td>
              <td>{u.aktive_geraete}</td>
              <td>{time(u.letzter_zugriff)}</td>
              <td><AccessButtons user={u} /></td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Geräte</h2>
      {deviceRows.length === 0 ? <p>Noch kein Gerät verbunden.</p> : (
        <table>
          <thead><tr><th>Nutzer</th><th>Gerät</th><th>Version</th><th>Verbunden</th><th>Zuletzt</th><th>Status</th></tr></thead>
          <tbody>
            {deviceRows.map(d => (
              <tr key={d.geraet_id}>
                <td>{d.anzeigename}</td>
                <td>{d.geraet}</td>
                <td>{d.app_version ?? '–'}</td>
                <td>{time(d.erstellt)}</td>
                <td>{time(d.zuletzt)}</td>
                <td>
                  {d.widerrufen ? `Widerrufen ${time(d.widerrufen)}` : (
                    <form action={revokeDesktopDevice}>
                      <input type="hidden" name="deviceId" value={d.geraet_id} />
                      <button type="submit">Widerrufen</button>
                    </form>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2>Protokoll (letzte 200, 90 Tage)</h2>
      {logRows.length === 0 ? <p>Noch keine Einträge.</p> : (
        <table>
          <thead><tr><th>Zeit</th><th>Nutzer</th><th>Gerät</th><th>Aktion</th><th>Asset</th><th>Größe</th><th>Ergebnis</th></tr></thead>
          <tbody>
            {logRows.map((r, i) => (
              <tr key={i}>
                <td>{time(r.zeit)}</td>
                <td>{r.anzeigename ?? '–'}</td>
                <td>{r.geraet ?? '–'}</td>
                <td>{r.aktion}</td>
                <td>{r.asset_id ?? ''}</td>
                <td>{size(r.bytes)}</td>
                <td>{r.ergebnis}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}
