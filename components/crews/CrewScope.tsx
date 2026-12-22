import { CrewScopeCheck } from '@/components/crews/CrewScopeCheck'
import { getLayoutUser } from '@/components/layout/layout-user'
import { getCrewContext } from '@/lib/groups/crew-context'

/** For pages with data of the active crew: tells the header which crew the page was read for. */
export async function CrewScope() {
  const user = await getLayoutUser()
  const crew = user && await getCrewContext(user.id)
  if (!crew || crew.status === 'error') return null
  return <CrewScopeCheck groupId={crew.status === 'active' ? crew.activeGroupId ?? '' : ''} />
}
