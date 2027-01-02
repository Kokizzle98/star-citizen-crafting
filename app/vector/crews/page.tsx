import Link from 'next/link'
import { requireUser } from '@/lib/auth/authorization'
import { getArchivedCrews, getMyCrews } from '@/lib/crews/crew-read'
import {
  ROLE_TEXT, crewDate, crewErrorText, crewSuccessText, invitationCountText, type ArchivedCrew, type Invitation, type MyCrews,
} from '@/lib/crews/crew-state'
import { confirmationText } from '@/lib/players/player-state'
import { uuid7 } from '@/lib/uuid7'
import { AddPlayerForm, CrewTextFields } from '@/components/crews/CrewFields'
import { CrewNotice, SubmitButton } from '@/components/crews/CrewForm'
import { acceptInvite, createCrew, declineInvite, leaveCrew, openCrew, setNickname } from './actions'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Meine Crews' }

type Param = string | string[] | undefined
type Props = { searchParams?: Promise<{ ok?: Param; fehler?: Param; crew?: Param }> }

function OpenCrewForm({ id, name }: { id: string; name: string }) {
  return <form action={openCrew}>
    <input type="hidden" name="group" value={id} />
    <SubmitButton label={`Crew ${name} öffnen`}>Crew öffnen</SubmitButton>
  </form>
}

function InvitationCard({ invitation, players }: { invitation: Invitation; players: MyCrews['players'] }) {
  return <li>
    <h3>{invitation.crewName}</h3>
    {invitation.crewDescription && <p className="crews__description">{invitation.crewDescription}</p>}
    <p>Eingeladen von <strong>{invitation.invitedBy ?? 'einem Konto ohne Spitznamen'}</strong> am {crewDate(invitation.createdAt)}</p>
    {players.length === 0 ? <>
      <p>
        Zum Beitreten brauchst du einen Player. Lege ihn mit deinem RSI-Handle an. Die Einladung bleibt so lange offen,
        und eine RSI-Bestätigung ist nicht nötig.
      </p>
      <AddPlayerForm id={`player-${invitation.id}`} />
    </> : <form action={acceptInvite}>
      <input type="hidden" name="operation" value={uuid7()} />
      <input type="hidden" name="invite" value={invitation.id} />
      <fieldset>
        <legend>Mit welchem Player möchtest du beitreten?</legend>
        {players.map((player) => <label key={player.id} className="crews__choice">
          <input type="checkbox" name="player" value={player.id} />
          {player.handle} ({confirmationText(player.confirmed)})
        </label>)}
      </fieldset>
      <p>
        Alle eingetragenen Blueprints eines gewählten Players sind in jeder Crew sichtbar, in der er mitmacht, also
        auch in „{invitation.crewName}“. Nicht gewählte Player bleiben außen vor.
      </p>
      <SubmitButton label={`Einladung von ${invitation.crewName} annehmen`}>Einladung annehmen</SubmitButton>
    </form>}
    <form action={declineInvite}>
      <input type="hidden" name="operation" value={uuid7()} />
      <input type="hidden" name="invite" value={invitation.id} />
      <SubmitButton label={`Einladung von ${invitation.crewName} ablehnen`}>Ablehnen</SubmitButton>
    </form>
  </li>
}

function ArchivedCrewCard({ crew }: { crew: ArchivedCrew }) {
  return <li>
    <h3>{crew.name}</h3>
    <p>{ROLE_TEXT[crew.role]}{crew.players.length > 0 && ` · deine Player dort: ${crew.players.join(', ')}`}</p>
    {crew.lastOwner ? <p>
      Du bist der einzige Owner und kannst sie deshalb nicht verlassen. Eine archivierte Crew lässt sich auch nicht
      übergeben.
    </p> : <details>
      <summary aria-label={`Archivierte Crew ${crew.name} verlassen`}>Crew verlassen</summary>
      <form action={leaveCrew}>
        <input type="hidden" name="operation" value={uuid7()} />
        <input type="hidden" name="group" value={crew.id} />
        <input type="hidden" name="archived" value="1" />
        <p>
          Dein Konto und alle deine Player verlassen „{crew.name}“. Dein Besitz und deine anderen Crews bleiben
          unverändert. Zurück kannst du nicht, solange die Crew archiviert ist.
        </p>
        <SubmitButton>{`„${crew.name}“ endgültig verlassen`}</SubmitButton>
      </form>
    </details>}
  </li>
}

export default async function CrewsPage({ searchParams: query }: Props) {
  const searchParams = await query
  await requireUser()
  const [mine, archived] = await Promise.all([getMyCrews(), getArchivedCrews()])
  const failure = crewErrorText(searchParams?.fehler)
  const success = crewSuccessText(searchParams?.ok)
  const active = mine?.crews.find((crew) => crew.active)
  const joined = mine?.crews.find((crew) => crew.id === searchParams?.crew)

  return (
    <div className="vector-dashboard crews">
      <header className="vector-page-header">
        <div>
          <p className="eyebrow">VECTOR · USABLE ALPHA</p>
          <h1>Meine Crews</h1>
          <p className="vector-page-header__description">
            Einladungen annehmen, Crews anlegen und verwalten. Für jede Crew entscheidest du selbst, welche deiner
            Player mitmachen.
          </p>
        </div>
      </header>

      {failure && <CrewNotice key={uuid7()} error>{failure}</CrewNotice>}
      {!failure && success && <CrewNotice key={uuid7()}>
        <p>{joined ? `Du bist jetzt Mitglied der Crew „${joined.name}“.` : success}</p>
        {searchParams?.ok === 'verlassen' && mine && <p>{active ? `Deine aktive Crew ist „${active.name}“.` : 'Du hast gerade keine aktive Crew.'}</p>}
        {joined && <OpenCrewForm id={joined.id} name={joined.name} />}
      </CrewNotice>}

      {!mine && <div role="alert" className="blueprint-notice blueprint-notice--error">
        <p>Deine Crews und Einladungen konnten nicht geladen werden. Ob eine Einladung offen ist, ist gerade nicht bekannt.</p>
        <a href="/vector/crews">Erneut laden</a>
      </div>}

      {mine && <>
        {mine.nickname === null && <section aria-labelledby="spitzname">
          <h2 id="spitzname">Spitzname festlegen</h2>
          <p>Über deinen VECTOR-Spitznamen laden dich andere ein, und Mitglieder deiner Crews sehen ihn. Er lässt sich hier später nicht ändern.</p>
          <form action={setNickname} className="account-security__form">
            <input type="hidden" name="operation" value={uuid7()} />
            <label htmlFor="nickname">Spitzname</label>
            <input id="nickname" name="nickname" required minLength={3} maxLength={24} autoComplete="off"
              aria-describedby="nickname-help" />
            <small id="nickname-help">3 bis 24 Zeichen: Buchstaben ohne Umlaute, Ziffern, „_“ und „-“</small>
            <SubmitButton>Spitzname speichern</SubmitButton>
          </form>
        </section>}

        <section aria-labelledby="einladungen">
          <h2 id="einladungen">Einladungen{mine.invitations.length > 0 && ` (${mine.invitations.length})`}</h2>
          {mine.invitations.length === 0
            ? <p>
                Keine offenen Einladungen.{mine.nickname && <> Um eingeladen zu werden, nenne der Crew deinen Spitznamen <strong>{mine.nickname}</strong>.</>}{' '}
                <a href="/vector/crews">Neu laden</a>
              </p>
            : <>
              <p>{invitationCountText(mine.invitations.length)}</p>
              <ul className="account-security__list">
                {mine.invitations.map((invitation) =>
                  <InvitationCard key={invitation.id} invitation={invitation} players={mine.players} />)}
              </ul>
            </>}
        </section>

        <section aria-labelledby="crews">
          <h2 id="crews">Crews</h2>
          {mine.crews.length === 0 && <p>Du bist noch in keiner Crew.</p>}
          <ul className="account-security__list">
            {mine.crews.map((crew) => <li key={crew.id}>
              <h3><Link href={`/vector/crews/${crew.id}`} prefetch={false}>{crew.name}</Link></h3>
              <p>{ROLE_TEXT[crew.role]}{crew.active && ' · aktive Crew'}</p>
              <p>{crew.players.length > 0 ? `Deine Player dort: ${crew.players.join(', ')}`
                : 'Noch keiner deiner Player macht mit. Gemeinsame Blueprints siehst du erst danach.'}</p>
              <OpenCrewForm id={crew.id} name={crew.name} />
            </li>)}
          </ul>
        </section>

        {archived === null && <p role="alert">Deine archivierten Crews konnten nicht geladen werden.</p>}
        {archived !== null && archived.length > 0 && <section aria-labelledby="archiviert">
          <h2 id="archiviert">Archivierte Crews</h2>
          <p>Diese Crews werden nicht mehr genutzt. Du bleibst Mitglied, bis du sie selbst verlässt.</p>
          <ul className="account-security__list">
            {archived.map((crew) => <ArchivedCrewCard key={crew.id} crew={crew} />)}
          </ul>
        </section>}

        {mine.nickname !== null && <section aria-labelledby="crew-anlegen">
          <h2 id="crew-anlegen">Crew anlegen</h2>
          <p>Du wirst Owner der Crew. Welche deiner Player mitmachen, wählst du danach.</p>
          <form action={createCrew} className="account-security__form">
            <input type="hidden" name="operation" value={uuid7()} />
            <CrewTextFields />
            <SubmitButton>Crew anlegen</SubmitButton>
          </form>
        </section>}
      </>}
    </div>
  )
}
