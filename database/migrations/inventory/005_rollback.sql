-- Way back from 005_player_lots_and_private.sql. Not a migration step.
--
-- Only possible while no lot belongs to a player: afterwards the previous
-- functions would show private lots to the crew and mix the players of an
-- account. It then stops without a change, and the way is a new migration.
-- The previous web version has to be deployed together with it.

BEGIN;

SET LOCAL lock_timeout = '3s';
LOCK TABLE public.inventory IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  v text;
BEGIN
  IF EXISTS (SELECT 1 FROM public.inventory i WHERE i.game_account_id IS NOT NULL) THEN
    RAISE EXCEPTION 'INVENTORY_ROLLBACK_REFUSED: lots of players exist';
  END IF;
  DROP FUNCTION public.get_my_inventory_v1(jsonb, jsonb), public.get_crew_inventory_v1(jsonb),
    public.get_inventory_materials_v1(jsonb),
    public.add_inventory_lot_v1(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb),
    public.update_inventory_lot_v1(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb),
    public.set_inventory_lot_private_v1(jsonb, jsonb, jsonb, jsonb, jsonb),
    public.delete_inventory_lot_v1(jsonb, jsonb, jsonb, jsonb), public.assign_inventory_lots_v1(jsonb, jsonb, jsonb, jsonb);
  FOR v IN SELECT b.statement FROM private.inventory_before_005 b ORDER BY b.position LOOP EXECUTE v; END LOOP;
  FOR v IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'private' AND p.proname LIKE 'inventory\_%' ORDER BY p.oid DESC LOOP
    EXECUTE format('DROP FUNCTION %s', v);
  END LOOP;
END;
$$;

DROP TABLE private.inventory_before_005;
DROP INDEX public.inventory_owner_player_idx, public.inventory_shared_player_idx;
ALTER TABLE public.inventory
  DROP CONSTRAINT inventory_player_fkey, DROP CONSTRAINT inventory_unassigned_is_private,
  DROP COLUMN game_account_id, DROP COLUMN is_private, DROP COLUMN revision,
  ADD CONSTRAINT inventory_lot_identity_v1_key UNIQUE (user_id, material, quality, location_id);

-- The API reads the changed functions right after the commit.
NOTIFY pgrst, 'reload schema';

COMMIT;
