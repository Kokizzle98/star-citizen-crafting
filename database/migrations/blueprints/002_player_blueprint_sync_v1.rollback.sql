-- Way back from 002_player_blueprint_sync_v1.sql, only while nobody has used
-- the new state. Repository file only; running it on a hosted database needs its
-- own approval. When it may be used and what to do otherwise: README.md.
--
-- It refuses, and changes nothing, when
--   - an account has made any change (blueprint, player or crew membership):
--     the previous version cannot show those changes, so they must not be left
--     behind or dropped;
--   - another migration builds on 002, for example identity/001.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regclass('public.player_blueprint_states') IS NULL THEN
    RAISE EXCEPTION 'BLUEPRINT_SYNC_ROLLBACK_REFUSED: 002 is not applied';
  END IF;
END;
$$;

-- Every writer takes a row lock in this table first. From here on none runs.
LOCK TABLE public.blueprint_accounts, public.player_blueprint_states, public.user_blueprint_ownership
  IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  v_dependent text;
  v_own text[] := ARRAY[
    'private.blueprint_active_players',
    'private.blueprint_actor',
    'private.blueprint_desktop_actor',
    'private.blueprint_fail',
    'private.blueprint_finish',
    'private.blueprint_integer',
    'private.blueprint_legacy_closed',
    'private.blueprint_lock_account',
    'private.blueprint_operation_time',
    'private.blueprint_own_player',
    'private.blueprint_replay',
    'private.blueprint_require_fresh',
    'private.blueprint_require_v1',
    'private.blueprint_session_valid',
    'private.blueprint_sha256',
    'private.blueprint_state_payload',
    'private.blueprint_utc',
    'private.blueprint_uuid',
    'private.blueprint_write_state',
    'public.commit_blueprint_import_v1',
    'public.create_player_v1',
    'public.end_desktop_session_v1',
    'public.get_blueprint_state_v1',
    'public.get_crew_blueprint_view_v1',
    'public.move_blueprint_state_v1',
    'public.prepare_blueprint_sync_v1',
    'public.revoke_player_v1',
    'public.set_blueprint_state_v1',
    'public.set_player_crew_membership_v1'
  ];
BEGIN
  IF EXISTS (SELECT 1 FROM public.blueprint_accounts a WHERE a.revision > 0)
    OR EXISTS (SELECT 1 FROM public.player_blueprint_states) THEN
    RAISE EXCEPTION 'BLUEPRINT_SYNC_ROLLBACK_REFUSED: the new state is in use';
  END IF;
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_dependent FROM pg_catalog.pg_proc p
  WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace)
    AND p.prosrc ~ 'private\.blueprint_|blueprint_accounts|player_blueprint_states|player_group_memberships'
    AND p.pronamespace::regnamespace || '.' || p.proname <> ALL (v_own || ARRAY[
      'public.mark_blueprint_owned', 'public.unmark_blueprint_owned', 'public.get_active_crew_blueprint_status']);
  IF v_dependent IS NOT NULL THEN
    RAISE EXCEPTION 'BLUEPRINT_SYNC_ROLLBACK_REFUSED: used by %', v_dependent;
  END IF;
END;
$$;

DROP TRIGGER user_blueprint_ownership_closed ON public.user_blueprint_ownership;

-- The three functions exactly as in 001.
CREATE OR REPLACE FUNCTION public.mark_blueprint_owned(p_blueprint_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor uuid := auth.uid();
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'AUTH_REQUIRED';
  END IF;
  IF p_blueprint_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.blueprints b WHERE b.id = p_blueprint_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'BLUEPRINT_NOT_FOUND';
  END IF;
  -- Idempotent: an existing row keeps its original provenance and time.
  INSERT INTO public.user_blueprint_ownership (user_id, blueprint_id, provenance, source_reference)
  VALUES (v_actor, p_blueprint_id, 'MANUAL', NULL)
  ON CONFLICT (user_id, blueprint_id) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION public.unmark_blueprint_owned(p_blueprint_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor uuid := auth.uid();
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'AUTH_REQUIRED';
  END IF;
  IF p_blueprint_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.blueprints b WHERE b.id = p_blueprint_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'BLUEPRINT_NOT_FOUND';
  END IF;
  -- Removes only the caller's own row; the state returns to "not known".
  DELETE FROM public.user_blueprint_ownership o
  WHERE o.user_id = v_actor AND o.blueprint_id = p_blueprint_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_active_crew_blueprint_status()
RETURNS TABLE (blueprint_id uuid, status text, crew_owner_nicknames text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor uuid := auth.uid();
  v_active_group_id uuid;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'AUTH_REQUIRED';
  END IF;

  SELECT us.active_group_id INTO v_active_group_id
  FROM public.user_settings us
  WHERE us.user_id = v_actor;

  IF v_active_group_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ACTIVE_GROUP_REQUIRED';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.group_members gm
    JOIN public.groups g ON g.id = gm.group_id
    WHERE gm.user_id = v_actor
      AND gm.group_id = v_active_group_id
      AND g.archived_at IS NULL
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ACTIVE_GROUP_NOT_ALLOWED';
  END IF;

  -- SELF > CREW. Blueprints without any known ownership are not returned:
  -- missing rows mean "not known", never "not owned". Other members are named
  -- by profiles.nickname only; a member without a profile contributes nothing.
  RETURN QUERY
  WITH own AS (
    SELECT o.blueprint_id
    FROM public.user_blueprint_ownership o
    WHERE o.user_id = v_actor
  ), crew AS (
    SELECT o.blueprint_id,
      array_agg(p.nickname ORDER BY lower(p.nickname) COLLATE "C") AS nicknames
    FROM public.group_members gm
    JOIN public.profiles p ON p.id = gm.user_id
    JOIN public.user_blueprint_ownership o ON o.user_id = gm.user_id
    WHERE gm.group_id = v_active_group_id
      AND gm.user_id <> v_actor
    GROUP BY o.blueprint_id
  )
  SELECT coalesce(own.blueprint_id, crew.blueprint_id),
    CASE WHEN own.blueprint_id IS NOT NULL THEN 'SELF' ELSE 'CREW' END,
    coalesce(crew.nicknames, ARRAY[]::text[])
  FROM own
  FULL JOIN crew ON crew.blueprint_id = own.blueprint_id
  ORDER BY 1;
END;
$$;

GRANT SELECT ON public.user_blueprint_ownership TO authenticated;

DROP FUNCTION
  private.blueprint_active_players,
  private.blueprint_actor,
  private.blueprint_desktop_actor,
  private.blueprint_fail,
  private.blueprint_finish,
  private.blueprint_integer,
  private.blueprint_legacy_closed,
  private.blueprint_lock_account,
  private.blueprint_operation_time,
  private.blueprint_own_player,
  private.blueprint_replay,
  private.blueprint_require_fresh,
  private.blueprint_require_v1,
  private.blueprint_session_valid,
  private.blueprint_sha256,
  private.blueprint_state_payload,
  private.blueprint_utc,
  private.blueprint_uuid,
  private.blueprint_write_state,
  public.commit_blueprint_import_v1,
  public.create_player_v1,
  public.end_desktop_session_v1,
  public.get_blueprint_state_v1,
  public.get_crew_blueprint_view_v1,
  public.move_blueprint_state_v1,
  public.prepare_blueprint_sync_v1,
  public.revoke_player_v1,
  public.set_blueprint_state_v1,
  public.set_player_crew_membership_v1;

DROP TABLE public.player_group_memberships, public.blueprint_operations, public.blueprint_read_pins,
  public.blueprint_events, public.player_blueprint_states, public.blueprint_accounts, private.blueprint_desktop_client;
DROP INDEX public.game_accounts_active_handle_key;
ALTER TABLE public.game_accounts DROP CONSTRAINT game_accounts_id_user_id_key;

-- The API reads the changed functions and grants right after the commit.
NOTIFY pgrst, 'reload schema';

COMMIT;
