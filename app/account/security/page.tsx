import Link from 'next/link'
import { requireUser } from '@/lib/auth/authorization'
import { RsiVerificationDialog } from '@/components/account/RsiVerificationDialog'
import { LinkRSIButton } from '@/components/account/LinkRSIButton'
import { getOwnInventory } from '@/lib/inventory/inventory-read'
import { confirmationText, parseAccountState, playerErrorText } from '@/lib/players/player-state'
import { removalInventoryText, type RemovalLots } from '@/lib/players/player-removal'
import { VERIFICATION_HELP_PATH, parseDisputes, verificationText } from '@/lib/players/rsi-verification'
import { uuid7 } from '@/lib/uuid7'
import { addPlayer, disconnectDesktop, revokePlayer, setBlueprintSync } from './actions'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Account & Sicherheit | VECTOR' }

const SUCCESS: Record<string, string> = {
  angelegt: 'Der Player wurde angelegt.',
  entfernt: 'Der Player wurde entfernt. Seine Blueprints und Lots bleiben gespeichert, sind aber für niemanden mehr sichtbar.',
  'sync-an': 'Die automatische Übernahme ist eingeschaltet. Sie gilt für Funde ab jetzt.',
  'sync-aus': 'Die automatische Übernahme ist ausgeschaltet. Dein Bestand bleibt unverändert.',
  getrennt: 'Vector Desktop wurde auf allen Geräten abgemeldet. Blueprint-Sync und Player sind dort sofort gesperrt.',
}

const verifiedOn = (value: unknown) => typeof value === 'string'
  ? ` am ${new Date(value).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' })}` : ''

type Props = { searchParams?: Promise<{ fehler?: string | string[]; ok?: string | string[] }> }

export default async function AccountSecurityPage({ searchParams: query }: Props) {
  const searchParams = await query
  const { supabase, user } = await requireUser()
  const [identities, state, accounts, grants, disputeRows] = await Promise.all([
    supabase.from('user_identities').select('provider_code,handle,verification_status').eq('user_id', user.id),
    supabase.rpc('get_blueprint_state_v1', { p_contract_version: 1 }),
    supabase.from('game_accounts').select('id,is_primary,last_verified_at').eq('user_id', user.id).is('revoked_at', null),
    supabase.auth.oauth.listGrants().catch(() => ({ data: null, error: true })),
    supabase.rpc('get_player_disputes_v1', { p_contract_version: 1 }),
  ])
  const citizen = identities.data?.find((i) => i.provider_code === 'CITIZEN_ID' && i.verification_status === 'VERIFIED')
  const account = state.error ? null : parseAccountState(state.data)
  const active = account?.players.filter((player) => player.active) ?? []
  const revoked = account?.players.filter((player) => !player.active) ?? []
  // What removing a player would hide. A failed count is said, never shown as 0.
  const lots = new Map<string, RemovalLots>(await Promise.all(active.map(async (player) => {
    const own = await getOwnInventory(player.id)
    return [player.id, own.status === 'success' && own.player?.id === player.id
      ? { total: own.rows.length, shared: own.rows.filter((row) => !row.is_private).length } : null] as const
  })))
  const details = new Map(accounts.data?.map((row) => [row.id as string, row]))
  const verification = process.env.RSI_VERIFICATION_ENABLED === 'true'
  // Reading this list also counts as informing the owner about a dispute.
  const disputes = disputeRows.error ? null : parseDisputes(disputeRows.data)
  const failure = playerErrorText(searchParams?.fehler)
  const success = typeof searchParams?.ok === 'string' && Object.hasOwn(SUCCESS, searchParams.ok) ? SUCCESS[searchParams.ok] : null

  return (
    <section className="account-security">
      <h1>Account & Sicherheit</h1>
      {failure && <p role="alert" className="blueprint-notice blueprint-notice--error">{failure}</p>}
      {success && <p role="status" className="blueprint-notice">{success}</p>}

      <h2 id="spielkonten">Spielkonten</h2>
      <p>
        Jeder Player steht für ein RSI-Konto und hat seinen eigenen Blueprint-Bestand. Blueprints und Crews nutzt du
        auch ohne Bestätigung. Nötig ist sie für den Hinweis „bestätigt“ und für künftige öffentliche Handelsangebote
        und externe Verkaufsfunktionen. Sie gilt nur für den einzelnen Player. {verification
          ? 'Du kannst einen Player mit einem Code in deiner RSI-Biografie bestätigen.'
          : 'Die Bestätigung über dein RSI-Profil ist noch nicht freigeschaltet.'}{' '}
        <Link href={VERIFICATION_HELP_PATH}>So funktioniert die Bestätigung</Link>
      </p>
      {!account && <p role="alert">Deine Player konnten nicht geladen werden.</p>}
      {!disputes && <p role="alert">Ob für einen Player eine erneute Bestätigung nötig ist, konnte nicht geladen werden.</p>}
      {account && active.length === 0 && <p>Noch kein Player angelegt.</p>}
      {account && active.length > 0 && (
        <ul className="account-security__list">
          {active.map((player) => (
            <li key={player.id}>
              <strong>{player.handle}</strong> <span>{confirmationText(player.verified)}{player.verified && verifiedOn(details.get(player.id)?.last_verified_at)}</span>
              {disputes?.has(player.id) && (
                <p role="status" className="blueprint-notice">
                  {verificationText(disputes.get(player.id)!.status)}
                  {disputes.get(player.id)!.status === 'RECHECK' && disputes.get(player.id)!.respondUntil &&
                    ` Zeit für deinen Nachweis: bis ${new Date(disputes.get(player.id)!.respondUntil!).toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })} Uhr.`}{' '}
                  <Link href={`${VERIFICATION_HELP_PATH}#widerspruch`}>Was bedeutet das?</Link>
                </p>
              )}
              {!player.verified && verification && (disputes?.get(player.id)?.status ?? 'RECHECK') === 'RECHECK' && <RsiVerificationDialog player={player.id} handle={player.handle} />}
              <details>
                <summary aria-label={`${player.handle} entfernen`}>Entfernen</summary>
                <p>
                  Das lässt sich nicht rückgängig machen. Der Player verlässt alle Crews und bekommt keine neuen
                  Blueprints mehr. Legst du denselben Handle später neu an, beginnt er leer.
                </p>
                <p className="account-security__warning">
                  <strong>Inventar von {player.handle}:</strong> {removalInventoryText(lots.get(player.id) ?? null)}{' '}
                  {lots.get(player.id)?.total !== 0 && <Link href={`/vector/inventory?player=${player.id}`}>Inventar vorher ansehen</Link>}
                </p>
                <form action={revokePlayer}>
                  <input type="hidden" name="operation" value={uuid7()} />
                  <input type="hidden" name="player" value={player.id} />
                  <input type="hidden" name="revision" value={account.revision} />
                  <button type="submit">{player.handle} endgültig entfernen</button>
                </form>
              </details>
            </li>
          ))}
        </ul>
      )}
      {revoked.length > 0 && <p>Entfernt: {revoked.map((player) => player.handle).join(', ')}</p>}
      {account && active.length < 5 && (
        <form action={addPlayer} className="account-security__form">
          <input type="hidden" name="operation" value={uuid7()} />
          <label htmlFor="player-handle">RSI-Handle</label>
          <input id="player-handle" name="handle" required maxLength={60} autoComplete="off" />
          <button type="submit">Player anlegen</button>
        </form>
      )}

      <h2 id="blueprint-uebernahme">Automatische Blueprint-Übernahme</h2>
      {account ? <>
        <p>
          Status: <strong>{account.syncEnabled ? 'eingeschaltet' : 'ausgeschaltet'}</strong>. Eingeschaltet darf Vector
          Desktop neue, eindeutig zugeordnete Funde deiner Player aus LIVE und HOTFIX eintragen, sobald die App mit deinem Konto
          verbunden ist. Ausgeschaltet wird nichts übernommen, und Funde aus dieser Zeit werden später nicht
          nachgetragen. Von Hand kannst du Blueprints immer eintragen.
        </p>
        {account.syncEnabled && !account.syncReleased && <p>
          Für den aktuellen Spielstand ist die automatische Übernahme noch nicht freigegeben oder gerade beendet. Bis zur
          Freigabe wird nichts automatisch eingetragen, auch später nicht nachträglich.
        </p>}
        <form action={setBlueprintSync}>
          <input type="hidden" name="operation" value={uuid7()} />
          <input type="hidden" name="enabled" value={String(!account.syncEnabled)} />
          <button type="submit">Automatische Übernahme {account.syncEnabled ? 'ausschalten' : 'einschalten'}</button>
        </form>
      </> : <p role="alert">Der Stand der automatischen Übernahme konnte nicht geladen werden.</p>}

      <h2>RSI-Verknüpfung</h2>
      <p>{citizen ? `Verknüpft${citizen.handle ? ` als ${citizen.handle}` : ''}` : 'Noch nicht verknüpft'}</p>
      {!citizen && <LinkRSIButton enabled={process.env.CITIZEN_ID_ENABLED === 'true'} />}

      <h2>Anmeldungen</h2>
      <p>
        Eine Abmeldung beendet die Sitzung. Seiten von VECTOR, Player und Blueprint-Sync sind danach sofort gesperrt. Ein
        schon ausgestellter Zugriffsschlüssel kann andere Funktionen deines Kontos noch nutzen, bis er abläuft. Das
        dauert in der Regel höchstens eine Stunde.
      </p>
      {grants.error && <p role="alert">Ob Vector Desktop angemeldet ist, konnte nicht geladen werden.</p>}
      {(grants.data ?? []).map((grant) => (
        <form action={disconnectDesktop} key={grant.client.id}>
          <input type="hidden" name="client" value={grant.client.id} />
          <p>
            {grant.client.name} hat Zugriff auf dein Konto. Hier meldest du es auf allen Geräten ab, deine Browser bleiben
            angemeldet. Ein einzelnes Gerät meldest du in {grant.client.name} auf diesem Gerät ab.
          </p>
          <button type="submit">{grant.client.name} abmelden</button>
        </form>
      ))}
      <form action="/auth/signout" method="post">
        <input type="hidden" name="scope" value="global" />
        <p>Beendet die Anmeldung in jedem Browser und in Vector Desktop. „Abmelden“ im Kontomenü beendet nur diesen Browser.</p>
        <button type="submit">Auf allen Geräten abmelden</button>
      </form>
    </section>
  )
}
