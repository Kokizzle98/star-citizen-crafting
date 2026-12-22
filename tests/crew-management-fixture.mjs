// Fixture for the crew management (migration crews/001).
//
// `crewHostedFixture` reproduces the parts of the hosted crew schema that have
// no repository migration and that this package or the web pages rely on:
// invitations, the audit log, the policy helpers, the read policies and
// set_active_group. It runs after the fixtures of the blueprint sync.

import { readFile } from 'node:fs/promises'
import { createSyncDriver } from './blueprint-sync-fixture.mjs'

export const crewMigration = await readFile(
  new URL('../database/migrations/crews/001_crew_management_v1.sql', import.meta.url),
  'utf8',
)

export const archivedCrewMigration = await readFile(
  new URL('../database/migrations/crews/002_archived_crew_leave_v1.sql', import.meta.url),
  'utf8',
)

export const archivedCrewRollback = await readFile(
  new URL('../database/migrations/crews/002_archived_crew_leave_v1.rollback.sql', import.meta.url),
  'utf8',
)

export const crewHostedFixture = `
  CREATE TABLE public.group_invites (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id uuid NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
    invited_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    invited_by_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'DECLINED', 'REVOKED')),
    created_at timestamptz NOT NULL DEFAULT now(),
    responded_at timestamptz
  );
  CREATE UNIQUE INDEX group_invites_pending_uidx ON public.group_invites (group_id, invited_user_id)
    WHERE status = 'PENDING';
  CREATE TABLE public.crew_audit_log (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    group_id uuid NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
    actor_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
    action text NOT NULL CHECK (action IN ('CREW_CREATED', 'CREW_UPDATED', 'CREW_ARCHIVED', 'CREW_RESTORED',
      'MEMBER_INVITED', 'INVITE_REVOKED', 'INVITE_ACCEPTED', 'INVITE_DECLINED', 'ROLE_CHANGED', 'MEMBER_REMOVED',
      'MEMBER_LEFT', 'OWNERSHIP_TRANSFERRED')),
    target_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
    details jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now()
  );

  GRANT USAGE ON SCHEMA private TO authenticated;
  CREATE FUNCTION private.is_group_member(p_group_id uuid, p_user_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT EXISTS (SELECT 1 FROM public.group_members gm WHERE gm.group_id = p_group_id AND gm.user_id = p_user_id)
  $$;
  CREATE FUNCTION private.is_group_admin(p_group_id uuid, p_user_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT EXISTS (SELECT 1 FROM public.group_members gm JOIN public.groups g ON g.id = gm.group_id
      WHERE gm.group_id = p_group_id AND gm.user_id = p_user_id AND gm.role IN ('OWNER', 'ADMIN')
        AND g.archived_at IS NULL)
  $$;

  ALTER TABLE public.group_invites ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.crew_audit_log ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public.groups, public.group_members, public.group_invites, public.crew_audit_log,
    public.user_settings, public.profiles FROM PUBLIC, anon, authenticated;
  GRANT SELECT ON public.groups, public.group_members, public.group_invites, public.crew_audit_log,
    public.user_settings, public.profiles TO authenticated;
  CREATE POLICY groups_read ON public.groups FOR SELECT TO authenticated
    USING (private.is_group_member(id, auth.uid()));
  CREATE POLICY group_members_read ON public.group_members FOR SELECT TO authenticated
    USING (private.is_group_member(group_id, auth.uid()));
  CREATE POLICY group_invites_read ON public.group_invites FOR SELECT TO authenticated
    USING (invited_user_id = auth.uid() OR private.is_group_admin(group_id, auth.uid()));
  CREATE POLICY crew_audit_log_read ON public.crew_audit_log FOR SELECT TO authenticated
    USING (private.is_group_admin(group_id, auth.uid()));
  CREATE POLICY user_settings_read ON public.user_settings FOR SELECT TO authenticated
    USING (user_id = auth.uid());

  CREATE FUNCTION public.set_active_group(p_group_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.group_members gm JOIN public.groups g ON g.id = gm.group_id
      WHERE gm.group_id = p_group_id AND gm.user_id = auth.uid() AND g.archived_at IS NULL) THEN
      RAISE EXCEPTION 'NOT_A_CREW_MEMBER';
    END IF;
    INSERT INTO public.user_settings (user_id, active_group_id) VALUES (auth.uid(), p_group_id)
    ON CONFLICT (user_id) DO UPDATE SET active_group_id = EXCLUDED.active_group_id;
  END;
  $$;
  CREATE FUNCTION public.get_my_app_role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'USER' $$;
`

/** The PGlite driver of the blueprint sync plus the crew management. */
export async function createCrewDriver() {
  const driver = await createSyncDriver()
  await driver.db.exec(crewHostedFixture)
  await driver.db.exec(crewMigration)
  await driver.db.exec(archivedCrewMigration)
  return driver
}
