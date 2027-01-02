import Link from 'next/link'
import { getLayoutUser } from '@/components/layout/layout-user'
import { BesideStep } from '@/components/overview/BesideStep'
import { getCrewContext } from '@/lib/groups/crew-context'
import { FEATURES } from '@/lib/help/feature-state'
import { NICKNAME_TEXT, WITHOUT_CREW_TEXT, crewStatusText, type CrewStatus } from '@/lib/help/help-content'

async function readCrewStatus(): Promise<CrewStatus> {
  const user = await getLayoutUser()
  return user ? (await getCrewContext(user.id)).status : 'error'
}

function StateText({ status }: { status: Exclude<CrewStatus, 'active'> }) {
  const { title, text } = crewStatusText(status, FEATURES)
  return (
    <div className="crew-state-hint" role={status === 'error' ? 'alert' : undefined}>
      <p><strong>{title}</strong> {text}</p>
      {status === 'none' && FEATURES.crewEntryHref && (
        <>
          <p><strong>VECTOR-Spitzname:</strong> {NICKNAME_TEXT}</p>
          <p><Link href={FEATURES.crewEntryHref}>Meine Crews öffnen</Link></p>
        </>
      )}
      {status === 'none' && (
        <p>
          {WITHOUT_CREW_TEXT}{' '}
          <Link href="/vector/inventory">Mein Inventar öffnen</Link> ·{' '}
          <Link href="/vector/blueprints">Blueprints öffnen</Link> ·{' '}
          <Link href="/vector/fabricator">Fabricator öffnen</Link>
        </p>
      )}
    </div>
  )
}

/** Shown where data of the active crew is needed but there is none. */
export async function CrewStateHint() {
  const status = await readCrewStatus()
  // The page found no active crew although one is stored: the two reads disagree, so claim nothing.
  return <StateText status={status === 'active' ? 'error' : status} />
}

/** First steps on the overview, matching the person's crew state. */
export async function GettingStartedHint() {
  const status = await readCrewStatus()
  if (status !== 'active') return <BesideStep hint="crew"><div className="vector-dashboard__hint"><StateText status={status} /></div></BesideStep>
  return (
    <BesideStep hint="first-lot">
      <p className="vector-dashboard__hint">
        Neu hier? Lege in <Link href="/vector/inventory">Mein Inventar</Link> dein erstes Lot an.
        Eine kurze Einführung findest du oben unter „? Hilfe“.
      </p>
    </BesideStep>
  )
}
