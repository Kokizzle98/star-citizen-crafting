import Link from 'next/link'
import { requireUser } from '@/lib/auth/authorization'
import { getCrew } from '@/lib/crews/crew-read'
import {
  ROLE_TEXT, crewDate, crewErrorText, crewSuccessText, isLastOwner, isUuid, memberActions, type Crew, type CrewMember,
} from '@/lib/crews/crew-state'
import { confirmationText } from '@/lib/players/player-state'
import { uuid7 } from '@/lib/uuid7'
import { PlayerCrewForm } from '@/components/blueprints/PlayerCrewForm'
import { AddPlayerForm, CrewTextFields } from '@/components/crews/CrewFields'
import { CrewNotice, SubmitButton } from '@/components/crews/CrewForm'
import { changeRole, inviteMember, leaveCrew, openCrew, removeMember, revokeInvite, transferOwnership, updateCrew } from '../actions'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Crew' }

type Param = string | string[] | undefined
type Props = { params: Promise<{ id: string }>; searchParams?: Promise<{ ok?: Param; fehler?: Param }> }

function Hidden({ group, nickname }: { group: string; nickname?: string }) {
  return <>
    <input type="hidden" name="operation" value={uuid7()} />
    <input type="hidden" name="group" value={group} />
    {nickname && <input type="hidden" name="nickname" value={nickname} />}
  </>
}

function MemberRow({ crew, member }: { crew: Crew; member: CrewMember }) {
  const name = member.nickname ?? 'Ohne Spitzname'
  const actions = memberActions(crew.role, member)
  return <li>
    <h3>{name}{member.self && ' (du)'} · {ROLE_TEXT[member.role]}</h3>
    {member.players.length > 0
      ? <ul>{member.players.map((player) => <li key={player.handle}>{player.handle} ({confirmationText(player.confirmed)})</li>)}</ul>
      : <p>Macht mit keinem Player mit.</p>}
    {actions.newRole && <form action={changeRole}>
      <Hidden group={crew.id} nickname={name} />
      <input type="hidden" name="role" value={actions.newRole} />
      <SubmitButton label={`${name} zum ${actions.newRole === 'ADMIN' ? 'Admin' : 'einfachen Mitglied'} machen`}>
        {actions.newRole === 'ADMIN' ? 'Zum Admin machen' : 'Zum einfachen Mitglied machen'}
      </SubmitButton>
    </form>}
    {actions.transfer && <details>
      <summary aria-label={`Crew an ${name} übergeben`}>Crew übergeben</summary>
      <form action={transferOwnership}>
        <Hidden group={crew.id} nickname={name} />
        <p>{name} wird Owner von „{crew.name}“. Du wirst Admin und kannst die Übergabe nicht selbst rückgängig machen.</p>
        <label className="crews__choice"><input type="checkbox" required /> Ja, ich möchte die Crew an {name} übergeben.</label>
        <SubmitButton>{`Crew an ${name} übergeben`}</SubmitButton>
      </form>
    </details>}
    {actions.remove && <details>
      <summary aria-label={`${name} entfernen`}>Entfernen</summary>
      <form action={removeMember}>
        <Hidden group={crew.id} nickname={name} />
        <p>
          {name} verlässt „{crew.name}“ mit allen Playern und sieht die gemeinsamen Daten nicht mehr. Der eigene Besitz
          und andere Crews bleiben unverändert. Für eine Rückkehr ist eine neue Einladung nötig.
        </p>
        <SubmitButton>{`${name} aus der Crew entfernen`}</SubmitButton>
      </form>
    </details>}
  </li>
}

function LeaveSection({ crew }: { crew: Crew }) {
  if (isLastOwner(crew)) {
    return <p>
      Du bist der einzige Owner. {crew.members.length > 1
        ? <>Übergib die Crew zuerst bei einem anderen <a href="#mitglieder">Mitglied</a> mit „Crew übergeben“. Danach kannst du sie verlassen.</>
        : <>Lade zuerst ein <a href="#einladen">weiteres Mitglied ein</a> und übergib ihm die Crew. Danach kannst du sie verlassen.</>}
    </p>
  }
  return <details>
    <summary>Crew verlassen</summary>
    <form action={leaveCrew}>
      <Hidden group={crew.id} />
      <p>
        Dein Konto und alle deine Player verlassen „{crew.name}“. Du siehst ihre gemeinsamen Daten nicht mehr, und die
        Crew sieht deine Blueprints nicht mehr. Dein Besitz, deine anderen Crews und die Zuordnung in Vector Desktop
        bleiben unverändert. Zurück kommst du nur mit einer neuen Einladung.
      </p>
      <p>Soll nur ein Player gehen, nutze oben „austragen“.</p>
      <SubmitButton>{`„${crew.name}“ endgültig verlassen`}</SubmitButton>
    </form>
  </details>
}

export default async function CrewPage({ params: path, searchParams: query }: Props) {
  const [params, searchParams] = await Promise.all([path, query])
  const { user } = await requireUser()
  // Server time before the read, see PlayerCrewForm.
  const loadedAt = Date.now()
  const result = isUuid(params.id) ? await getCrew(params.id) : { status: 'closed' as const }
  const failure = crewErrorText(searchParams?.fehler)
  const success = crewSuccessText(searchParams?.ok)

  if (result.status !== 'success') {
    return <div className="vector-dashboard crews">
      <h1>Crew</h1>
      <p role="alert" className="blueprint-notice blueprint-notice--error">{result.status === 'closed'
        ? 'Diese Crew ist für dich nicht verfügbar. Du bist kein Mitglied, sie ist archiviert, oder es gibt sie nicht mehr.'
        : 'Die Crew konnte nicht geladen werden. Bitte versuche es erneut.'}</p>
      <Link href="/vector/crews">Zu „Meine Crews“</Link>
    </div>
  }
  const { crew } = result
  const joined = crew.ownPlayers.filter((player) => player.joined)

  return (
    <div className="vector-dashboard crews">
      <header className="vector-page-header">
        <div>
          <p className="eyebrow"><Link href="/vector/crews">Meine Crews</Link></p>
          <h1>{crew.name}</h1>
          {crew.description && <p className="vector-page-header__description crews__description">{crew.description}</p>}
          <p>Deine Rolle: {ROLE_TEXT[crew.role]}{crew.active && ' · aktive Crew'}</p>
        </div>
      </header>

      {failure && <CrewNotice key={uuid7()} error>{failure}</CrewNotice>}
      {!failure && success && <CrewNotice key={uuid7()}>{success}</CrewNotice>}

      {!crew.active && <form action={openCrew}>
        <input type="hidden" name="group" value={crew.id} />
        <SubmitButton>Als aktive Crew wählen</SubmitButton>
      </form>}
      {joined.length > 0
        ? <form action={openCrew}>
            <input type="hidden" name="group" value={crew.id} />
            <input type="hidden" name="view" value="blueprints" />
            {joined.length === 1 && <input type="hidden" name="player" value={joined[0].id} />}
            <SubmitButton>Blueprints dieser Crew ansehen</SubmitButton>
          </form>
        : <p className="blueprint-notice">Gemeinsame Blueprints siehst du, sobald einer deiner Player mitmacht.</p>}

      <section aria-labelledby="player">
        <h2 id="player">Deine Player in dieser Crew</h2>
        {crew.ownPlayers.length === 0 && <>
          <p>Du hast noch keinen Player. Lege ihn mit deinem RSI-Handle an, eine RSI-Bestätigung ist nicht nötig.</p>
          <AddPlayerForm id="crew-player" group={crew.id} />
        </>}
        {crew.ownPlayers.length > 0 && <ul className="account-security__list">
          {crew.ownPlayers.map((player) => <li key={player.id}>
            <h3>{player.handle} ({confirmationText(player.confirmed)}){player.joined && ' · macht mit'}</h3>
            <PlayerCrewForm operation={uuid7()} player={player} crewName={crew.name} groupId={crew.id} joined={player.joined}
              revision={crew.revision} currentUserId={user.id} loadedAt={loadedAt} onCrewPage />
          </li>)}
        </ul>}
      </section>

      <section aria-labelledby="mitglieder">
        <h2 id="mitglieder">Mitglieder ({crew.members.length})</h2>
        <ul className="account-security__list">
          {crew.members.map((member, index) => <MemberRow key={member.nickname ?? index} crew={crew} member={member} />)}
        </ul>
      </section>

      {crew.invitations && <section aria-labelledby="einladen">
        <h2 id="einladen">Mitglied einladen</h2>
        <form action={inviteMember} className="account-security__form">
          <Hidden group={crew.id} />
          <label htmlFor="invite-nickname">VECTOR-Spitzname</label>
          <input id="invite-nickname" name="nickname" required maxLength={24} autoComplete="off" aria-describedby="invite-help" />
          <small id="invite-help">Genaue Schreibweise, nicht der RSI-Handle. Frag die Person danach.</small>
          <SubmitButton>Einladen</SubmitButton>
        </form>
        <h3>Offene Einladungen</h3>
        {crew.invitations.length === 0 ? <p>Keine offenen Einladungen.</p> : <ul className="account-security__list">
          {crew.invitations.map((invitation) => <li key={invitation.id}>
            <strong>{invitation.nickname ?? 'Ohne Spitzname'}</strong>, eingeladen{invitation.invitedBy && ` von ${invitation.invitedBy}`} am {crewDate(invitation.createdAt)}
            <form action={revokeInvite}>
              <Hidden group={crew.id} />
              <input type="hidden" name="invite" value={invitation.id} />
              <SubmitButton label={`Einladung für ${invitation.nickname ?? 'Konto ohne Spitznamen'} zurückziehen`}>Zurückziehen</SubmitButton>
            </form>
          </li>)}
        </ul>}
      </section>}

      {crew.role !== 'MEMBER' && <section aria-labelledby="bearbeiten">
        <h2 id="bearbeiten">Name und Beschreibung</h2>
        <form key={`${crew.name}\n${crew.description}`} action={updateCrew} className="account-security__form">
          <Hidden group={crew.id} />
          <CrewTextFields name={crew.name} description={crew.description} />
          <SubmitButton>Speichern</SubmitButton>
        </form>
      </section>}

      <section aria-labelledby="verlassen">
        <h2 id="verlassen">Crew verlassen</h2>
        <LeaveSection crew={crew} />
      </section>
    </div>
  )
}
