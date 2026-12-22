import 'server-only'
import { cache } from 'react'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { CrewStatus } from '@/lib/help/help-content'

type GroupRole = 'OWNER' | 'ADMIN' | 'MEMBER'

type Membership = {
  group_id: string
  role: GroupRole
}

type Group = {
  id: string
  name: string
}

export type AvailableGroup = {
  id: string
  name: string
  role: GroupRole
}

export type CrewContext = {
  /**
   * What to tell the person. `unselected`: there are crews, but none is stored
   * as active, so the database functions answer ACTIVE_GROUP_REQUIRED although
   * `activeGroupId` below falls back to the first crew.
   */
  status: CrewStatus
  activeGroupId: string | null
  activeGroup: AvailableGroup | null
  availableGroups: AvailableGroup[]
}

const noCrewContext: CrewContext = {
  status: 'none',
  activeGroupId: null,
  activeGroup: null,
  availableGroups: [],
}

const failedCrewContext: CrewContext = { ...noCrewContext, status: 'error' }

/** Once per request: header, hints and pages need the same answer. */
export const getCrewContext = cache(async (
  userId: string,
): Promise<CrewContext> => {
  const supabase = createSupabaseServerClient()

  const [
    { data: settings, error: settingsError },
    { data: memberships, error: membershipsError },
  ] = await Promise.all([
    supabase
      .from('user_settings')
      .select('active_group_id')
      .eq('user_id', userId)
      .maybeSingle(),
    supabase
      .from('group_members')
      .select('group_id, role')
      .eq('user_id', userId)
      .order('joined_at', { ascending: true })
      .order('group_id', { ascending: true }),
  ])

  if (settingsError || membershipsError) {
    return failedCrewContext
  }

  if (!memberships?.length) {
    return noCrewContext
  }

  const typedMemberships = memberships as Membership[]
  const { data: groups, error: groupsError } = await supabase
    .from('groups')
    .select('id, name')
    .in(
      'id',
      typedMemberships.map((membership) => membership.group_id),
    )
    .is('archived_at', null)

  if (groupsError) {
    return failedCrewContext
  }

  if (!groups?.length) {
    return noCrewContext
  }

  const activeGroups = new Map(
    (groups as Group[]).map((group) => [group.id, group.name]),
  )

  const availableGroups = typedMemberships.flatMap((membership) => {
    const name = activeGroups.get(membership.group_id)

    return name
      ? [{
          id: membership.group_id,
          name,
          role: membership.role,
        }]
      : []
  })

  if (!availableGroups.length) {
    return noCrewContext
  }

  const storedGroup = availableGroups.find(
    (group) => group.id === settings?.active_group_id,
  )
  const activeGroup = storedGroup ?? availableGroups[0]

  return {
    status: storedGroup ? 'active' : 'unselected',
    activeGroupId: activeGroup.id,
    activeGroup,
    availableGroups,
  }
})
