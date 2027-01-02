-- RSI profile check: proves that a VECTOR account can edit the public RSI
-- profile of one of its players, by a one-time code line in the RSI biography.
--
-- Repository migration only; needs blueprints/002_player_blueprint_sync_v1.sql.
-- Description, operation and limits: database/migrations/identity/README.md.
--
-- Trust boundary
--   - the user requests and cancels a code; the user cannot confirm anything;
--   - only the web server (service_role) reports what the public profile shows,
--     as SHA-256 of the code-shaped lines. It never learns the expected value;
--   - this database compares, checks everything again and writes the result;
--   - the exception is a manual check by a person who is explicitly listed in
--     private.player_verification_reviewers. That list starts empty.
--   - the whole check is off until an operator sets `enabled_since` in
--     private.player_verification_settings. While it is off no function here
--     issues a code, takes a proof or confirms a player, whoever calls it.
-- The clear code, the biography and the profile page are never stored.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regprocedure('private.blueprint_session_valid(uuid, uuid, boolean)') IS NULL
    OR to_regprocedure('private.blueprint_lock_account(uuid)') IS NULL THEN
    RAISE EXCEPTION 'RSI_VERIFICATION_PRECONDITION_FAILED: blueprint migration 002';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'game_accounts'
      AND column_name IN ('verified_at', 'last_verified_at', 'verification_method', 'is_primary')) <> 4 THEN
    RAISE EXCEPTION 'RSI_VERIFICATION_PRECONDITION_FAILED: public.game_accounts';
  END IF;
END;
$$;

-- One confirmed owner per name on the whole platform. Existing duplicates stop
-- this migration and need a decision; nothing is transferred.
CREATE UNIQUE INDEX game_accounts_verified_handle_key ON public.game_accounts (game_code, lower(btrim(handle)))
  WHERE verification_status IN ('VERIFIED', 'STALE') AND revoked_at IS NULL;

CREATE TABLE public.player_verification_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  game_account_id uuid NOT NULL,
  normalized_handle text NOT NULL,
  code_hash bytea,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  last_attempt_at timestamptz,
  -- The last automatic check failed for a technical reason, so the user may ask
  -- for a manual one.
  technical_problem boolean NOT NULL DEFAULT false,
  manual_requested_at timestamptz,
  closed_at timestamptz,
  close_reason text CHECK (close_reason IN ('VERIFIED', 'REPLACED', 'CANCELLED', 'EXPIRED', 'PLAYER_CHANGED', 'CONFLICT',
    'RECHECK', 'PROOF_RECORDED', 'CLARIFICATION')),
  CONSTRAINT player_verification_requests_player_fkey FOREIGN KEY (game_account_id, user_id)
    REFERENCES public.game_accounts(id, user_id) ON DELETE CASCADE,
  -- The check value disappears with the request.
  CHECK ((closed_at IS NULL) = (code_hash IS NOT NULL) AND (closed_at IS NULL) = (close_reason IS NULL))
);
CREATE UNIQUE INDEX player_verification_requests_open_key
  ON public.player_verification_requests (game_account_id) WHERE closed_at IS NULL;
CREATE INDEX player_verification_requests_user_idx ON public.player_verification_requests (user_id, created_at);

-- Audit: which way led to a confirmation. No code, no biography, no profile.
CREATE TABLE public.player_verification_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  game_account_id uuid NOT NULL REFERENCES public.game_accounts(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('AUTOMATIC', 'MANUAL')),
  reviewer_id uuid,
  created_at timestamptz NOT NULL,
  CHECK ((channel = 'MANUAL') = (reviewer_id IS NOT NULL))
);
CREATE INDEX player_verification_events_player_idx ON public.player_verification_events (game_account_id);

-- Two accounts proved the same name. Both confirmations are suspended until a
-- fresh proof decides. An open dispute reserves the name.
CREATE TABLE public.player_verification_disputes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  normalized_handle text NOT NULL,
  opened_at timestamptz NOT NULL,
  -- Set when the proofs do not decide; then a person has to.
  clarification_at timestamptz,
  resolved_at timestamptz
);
CREATE UNIQUE INDEX player_verification_disputes_open_key
  ON public.player_verification_disputes (normalized_handle) WHERE resolved_at IS NULL;

CREATE TABLE public.player_verification_dispute_parties (
  dispute_id uuid NOT NULL REFERENCES public.player_verification_disputes(id) ON DELETE CASCADE,
  game_account_id uuid NOT NULL REFERENCES public.game_accounts(id) ON DELETE CASCADE,
  -- First time the owner was shown the request for a new proof.
  informed_at timestamptz,
  technical_problem boolean NOT NULL DEFAULT false,
  proved_at timestamptz,
  proof_channel text CHECK (proof_channel IN ('AUTOMATIC', 'MANUAL')),
  proof_reviewer_id uuid,
  PRIMARY KEY (dispute_id, game_account_id)
);
CREATE INDEX player_verification_dispute_parties_player_idx
  ON public.player_verification_dispute_parties (game_account_id);

-- enabled_since: NULL or a later time means off, and so does a missing row.
--   Codes from before this time are void and periods start again with it.
-- response_period: how long an informed party has for its new proof. NULL: no
--   deadline is agreed, so a missing proof never decides anything.
CREATE TABLE private.player_verification_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled_since timestamptz,
  response_period interval CHECK (response_period >= interval '1 day')
);
INSERT INTO private.player_verification_settings DEFAULT VALUES;

CREATE TABLE private.player_verification_reviewers (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
);

-- Set when RSI refuses a request; no profile is read before this time.
CREATE TABLE private.player_verification_pause (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  paused_until timestamptz NOT NULL
);

ALTER TABLE public.player_verification_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_verification_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_verification_disputes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_verification_dispute_parties ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.player_verification_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.player_verification_reviewers ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.player_verification_pause ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_verification_requests, public.player_verification_events,
  public.player_verification_disputes, public.player_verification_dispute_parties, private.player_verification_settings,
  private.player_verification_reviewers, private.player_verification_pause
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------

-- A changed name, owner or revocation ends an open request at once.
CREATE FUNCTION private.verification_player_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.player_verification_requests r
  SET closed_at = pg_catalog.clock_timestamp(), close_reason = 'PLAYER_CHANGED', code_hash = NULL
  WHERE r.game_account_id = NEW.id AND r.closed_at IS NULL;
  RETURN NULL;
END;
$$;
CREATE TRIGGER game_accounts_verification_player_changed
  AFTER UPDATE OF handle, revoked_at ON public.game_accounts FOR EACH ROW
  WHEN (OLD.handle IS DISTINCT FROM NEW.handle OR OLD.revoked_at IS DISTINCT FROM NEW.revoked_at)
  EXECUTE FUNCTION private.verification_player_changed();

-- Since when the check is on, NULL when it is off. The share lock makes a
-- switch-off wait for confirmations in progress; none follows its commit.
CREATE FUNCTION private.verification_enabled_since() RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SET search_path = '' AS $$
DECLARE
  v_since timestamptz;
BEGIN
  SELECT t.enabled_since INTO v_since FROM private.player_verification_settings t FOR SHARE;
  RETURN CASE WHEN v_since <= pg_catalog.clock_timestamp() THEN v_since END;
END;
$$;

-- First step of every function that leads to a confirmation.
CREATE FUNCTION private.verification_require_enabled() RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = '' AS $$
BEGIN
  IF private.verification_enabled_since() IS NULL THEN
    PERFORM private.blueprint_fail('VERIFICATION_DISABLED', 'NONE');
  END IF;
END;
$$;

-- The open, unexpired request with this id, locked. The caller holds the lock
-- of the owner's account.
CREATE FUNCTION private.verification_open_request(p_request uuid, p_user uuid)
RETURNS public.player_verification_requests
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_request public.player_verification_requests;
BEGIN
  SELECT * INTO v_request FROM public.player_verification_requests r
  WHERE r.id = p_request AND r.user_id = p_user FOR UPDATE;
  IF NOT FOUND OR v_request.closed_at IS NOT NULL
    OR (v_request.created_at >= private.verification_enabled_since()) IS NOT TRUE THEN
    PERFORM private.blueprint_fail('VERIFICATION_CLOSED', 'RELOAD');
  END IF;
  IF v_request.expires_at <= pg_catalog.clock_timestamp() THEN
    PERFORM private.blueprint_fail('VERIFICATION_EXPIRED', 'RELOAD');
  END IF;
  RETURN v_request;
END;
$$;

-- One decision per name at a time. Taken after the account lock and before any
-- row of public.game_accounts.
CREATE FUNCTION private.verification_lock_handle(p_handle text) RETURNS void
LANGUAGE sql VOLATILE SET search_path = '' AS $$
  SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('vector:verification:' || p_handle, 0))
$$;

-- The only place that confirms a player. Changes nothing but the check fields
-- of this one player: no sign-in, primary player, crew or ownership.
CREATE FUNCTION private.verification_set_verified(p_player uuid, p_channel text, p_reviewer uuid) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  PERFORM private.verification_require_enabled();
  UPDATE public.game_accounts ga
  SET verification_status = 'VERIFIED', verification_method = 'RSI_PROFILE_VERIFICATION',
    verified_at = v_now, last_verified_at = v_now, updated_at = v_now
  WHERE ga.id = p_player;
  INSERT INTO public.player_verification_events (game_account_id, channel, reviewer_id, created_at)
  VALUES (p_player, p_channel, p_reviewer, v_now);
END;
$$;

-- Decides an open dispute when it can be decided. A party is finished when it
-- proved again, left, or was informed and let the agreed period pass. Exactly
-- one proof wins, unless the other side was hindered by a technical problem.
-- Everything else needs a person. Nothing is decided while the check is off.
-- The caller holds the lock of the name.
CREATE FUNCTION private.verification_settle(p_handle text) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_dispute public.player_verification_disputes;
  v_period interval;
  v_since timestamptz := private.verification_enabled_since();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_active integer;
  v_finished integer;
  v_proved integer;
  v_hindered integer;
  v_winner public.player_verification_dispute_parties;
BEGIN
  IF v_since IS NULL THEN RETURN; END IF;
  SELECT * INTO v_dispute FROM public.player_verification_disputes d
  WHERE d.normalized_handle = p_handle AND d.resolved_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT t.response_period INTO v_period FROM private.player_verification_settings t;

  PERFORM 1 FROM public.game_accounts ga
  WHERE ga.id IN (SELECT p.game_account_id FROM public.player_verification_dispute_parties p WHERE p.dispute_id = v_dispute.id)
  ORDER BY ga.id FOR UPDATE;
  SELECT count(*), count(*) FILTER (WHERE q.proved OR q.late), count(*) FILTER (WHERE q.proved),
    count(*) FILTER (WHERE NOT q.proved AND q.technical_problem)
  INTO v_active, v_finished, v_proved, v_hindered
  FROM (
    SELECT p.proved_at IS NOT NULL AS proved, coalesce(p.informed_at IS NOT NULL AND greatest(p.informed_at, v_since) + v_period <= v_now, false) AS late,
      p.technical_problem
    FROM public.player_verification_dispute_parties p JOIN public.game_accounts ga ON ga.id = p.game_account_id
    WHERE p.dispute_id = v_dispute.id AND ga.verification_status = 'CONFLICT'
      AND pg_catalog.lower(pg_catalog.btrim(ga.handle)) = p_handle
  ) q;

  IF v_active = 0 THEN
    UPDATE public.player_verification_disputes d SET resolved_at = v_now WHERE d.id = v_dispute.id;
  ELSIF v_dispute.clarification_at IS NOT NULL THEN
    RETURN;
  ELSIF v_finished = v_active AND v_proved = 1 AND v_hindered = 0 THEN
    SELECT p.* INTO STRICT v_winner
    FROM public.player_verification_dispute_parties p JOIN public.game_accounts ga ON ga.id = p.game_account_id
    WHERE p.dispute_id = v_dispute.id AND p.proved_at IS NOT NULL AND ga.verification_status = 'CONFLICT';
    UPDATE public.game_accounts ga
    SET verification_status = 'UNVERIFIED', verification_method = 'NONE', verified_at = NULL, updated_at = v_now
    WHERE ga.verification_status = 'CONFLICT' AND ga.id <> v_winner.game_account_id AND ga.id IN (
      SELECT p.game_account_id FROM public.player_verification_dispute_parties p WHERE p.dispute_id = v_dispute.id);
    PERFORM private.verification_set_verified(v_winner.game_account_id, v_winner.proof_channel, v_winner.proof_reviewer_id);
    UPDATE public.player_verification_disputes d SET resolved_at = v_now WHERE d.id = v_dispute.id;
  ELSIF v_finished = v_active OR greatest(v_dispute.opened_at, v_since) + 2 * v_period <= v_now THEN
    UPDATE public.player_verification_disputes d SET clarification_at = v_now WHERE d.id = v_dispute.id;
  END IF;
END;
$$;

-- Applies one valid proof of a name and closes its request. Returns
--   VERIFIED        confirmed;
--   RECHECK         another account was confirmed: both have to prove again;
--   PROOF_RECORDED  new proof stored, the other side is still open;
--   CLARIFICATION   the proofs do not decide, a person has to;
--   CONFLICT        the name is reserved; nothing changed.
-- No answer tells anything about the other account.
CREATE FUNCTION private.verification_confirm(
  p_request public.player_verification_requests, p_channel text, p_reviewer uuid
) RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_player uuid := p_request.game_account_id;
  v_handle text := p_request.normalized_handle;
  v_now timestamptz;
  v_dispute public.player_verification_disputes;
  v_holder uuid;
  v_result text;
BEGIN
  PERFORM private.verification_lock_handle(v_handle);
  PERFORM private.verification_settle(v_handle);
  PERFORM private.blueprint_own_player(p_request.user_id, v_player);
  v_now := pg_catalog.clock_timestamp();
  SELECT * INTO v_dispute FROM public.player_verification_disputes d
  WHERE d.normalized_handle = v_handle AND d.resolved_at IS NULL;

  IF FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM public.player_verification_dispute_parties p
        WHERE p.dispute_id = v_dispute.id AND p.game_account_id = v_player) THEN
      v_result := 'CONFLICT';
    ELSIF v_dispute.clarification_at IS NOT NULL THEN
      v_result := 'CLARIFICATION';
    ELSIF p_request.created_at <= v_dispute.opened_at THEN
      v_result := 'RECHECK';
    ELSE
      UPDATE public.player_verification_dispute_parties p
      SET proved_at = v_now, proof_channel = p_channel, proof_reviewer_id = p_reviewer
      WHERE p.dispute_id = v_dispute.id AND p.game_account_id = v_player AND p.proved_at IS NULL;
      PERFORM private.verification_settle(v_handle);
      v_result := CASE
        WHEN (SELECT ga.verification_status FROM public.game_accounts ga WHERE ga.id = v_player) = 'VERIFIED' THEN 'VERIFIED'
        WHEN (SELECT d.clarification_at FROM public.player_verification_disputes d WHERE d.id = v_dispute.id) IS NOT NULL
          THEN 'CLARIFICATION'
        ELSE 'PROOF_RECORDED' END;
    END IF;
  ELSIF (SELECT pg_catalog.lower(pg_catalog.btrim(ga.handle)) IS DISTINCT FROM v_handle
      OR ga.verification_status NOT IN ('UNVERIFIED', 'PENDING', 'STALE')
      FROM public.game_accounts ga WHERE ga.id = v_player) THEN
    v_result := 'CONFLICT';
  ELSE
    SELECT ga.id INTO v_holder FROM public.game_accounts ga
    WHERE ga.game_code = 'STAR_CITIZEN' AND pg_catalog.lower(pg_catalog.btrim(ga.handle)) = v_handle
      AND ga.verification_status IN ('VERIFIED', 'STALE') AND ga.revoked_at IS NULL AND ga.id <> v_player
    FOR UPDATE;
    IF FOUND THEN
      -- The same two players do not start over again and again.
      INSERT INTO public.player_verification_disputes (normalized_handle, opened_at, clarification_at)
      VALUES (v_handle, v_now, CASE WHEN EXISTS (
        SELECT 1 FROM public.player_verification_dispute_parties a
        JOIN public.player_verification_dispute_parties b ON b.dispute_id = a.dispute_id
        WHERE a.game_account_id = v_player AND b.game_account_id = v_holder) THEN v_now END)
      RETURNING * INTO STRICT v_dispute;
      INSERT INTO public.player_verification_dispute_parties (dispute_id, game_account_id, informed_at)
      VALUES (v_dispute.id, v_player, v_now), (v_dispute.id, v_holder, NULL);
      UPDATE public.game_accounts ga SET verification_status = 'CONFLICT', updated_at = v_now
      WHERE ga.id IN (v_player, v_holder);
      v_result := CASE WHEN v_dispute.clarification_at IS NULL THEN 'RECHECK' ELSE 'CLARIFICATION' END;
    ELSE
      PERFORM private.verification_set_verified(v_player, p_channel, p_reviewer);
      v_result := 'VERIFIED';
    END IF;
  END IF;

  UPDATE public.player_verification_requests r
  SET closed_at = v_now, close_reason = v_result, code_hash = NULL WHERE r.id = p_request.id;
  RETURN v_result;
END;
$$;

-- The one rule for public offers and external sales. Every function that
-- publishes, changes or transfers an offer calls it in its own transaction, for
-- every repetition too. Only the named player counts: no primary player, other
-- confirmed player or crew role replaces it, and an open dispute blocks it.
-- Blueprints, inventory and crews never ask for a confirmation.
CREATE FUNCTION private.player_sale_check(p_user uuid, p_player uuid) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM private.blueprint_own_player(p_user, p_player);
  IF (SELECT ga.verification_status FROM public.game_accounts ga WHERE ga.id = p_player) IS DISTINCT FROM 'VERIFIED' THEN
    PERFORM private.blueprint_fail('PLAYER_VERIFICATION_REQUIRED', 'NONE');
  END IF;
END;
$$;

CREATE FUNCTION private.verification_technical_problem(p_request uuid, p_user uuid) RETURNS void
LANGUAGE sql SET search_path = '' AS $$
  WITH marked AS (
    UPDATE public.player_verification_requests r SET technical_problem = true
    WHERE r.id = p_request AND r.user_id = p_user AND r.closed_at IS NULL
    RETURNING r.game_account_id
  )
  UPDATE public.player_verification_dispute_parties p SET technical_problem = true
  FROM marked, public.player_verification_disputes d
  WHERE p.game_account_id = marked.game_account_id AND d.id = p.dispute_id AND d.resolved_at IS NULL
$$;

CREATE FUNCTION private.verification_paused() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM private.player_verification_pause p WHERE p.paused_until > pg_catalog.clock_timestamp())
$$;

-- ---------------------------------------------------------------------------
-- User: request a code, see the state, cancel, ask for a manual check
-- ---------------------------------------------------------------------------

-- Own players with an open dispute. Showing it informs the owner, which starts
-- the agreed period. The other side is not mentioned.
CREATE FUNCTION public.get_player_disputes_v1(p_contract_version jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_handle text;
BEGIN
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  PERFORM private.blueprint_lock_account(v_actor);
  FOR v_handle IN
    SELECT d.normalized_handle FROM public.player_verification_disputes d
    JOIN public.player_verification_dispute_parties p ON p.dispute_id = d.id
    JOIN public.game_accounts ga ON ga.id = p.game_account_id
    WHERE ga.user_id = v_actor AND d.resolved_at IS NULL ORDER BY d.normalized_handle
  LOOP
    PERFORM private.verification_lock_handle(v_handle);
    PERFORM private.verification_settle(v_handle);
  END LOOP;
  UPDATE public.player_verification_dispute_parties p SET informed_at = pg_catalog.clock_timestamp()
  FROM public.game_accounts ga, public.player_verification_disputes d
  WHERE ga.id = p.game_account_id AND ga.user_id = v_actor AND ga.verification_status = 'CONFLICT'
    AND d.id = p.dispute_id AND d.resolved_at IS NULL AND p.informed_at IS NULL;
  RETURN coalesce((
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('game_account_id', p.game_account_id,
      'status', CASE WHEN d.clarification_at IS NOT NULL THEN 'CLARIFICATION'
        WHEN p.proved_at IS NOT NULL THEN 'PROOF_RECORDED' ELSE 'RECHECK' END,
      'respond_until', private.blueprint_utc(CASE WHEN p.informed_at IS NOT NULL AND t.enabled_since <= now()
        THEN greatest(p.informed_at, t.enabled_since) + t.response_period END)))
    FROM public.player_verification_dispute_parties p
    JOIN public.player_verification_disputes d ON d.id = p.dispute_id AND d.resolved_at IS NULL
    JOIN public.game_accounts ga ON ga.id = p.game_account_id AND ga.user_id = v_actor
      AND ga.verification_status = 'CONFLICT'
    CROSS JOIN private.player_verification_settings t), '[]'::jsonb);
END;
$$;

-- The answer is the only place the clear code ever appears. It is therefore not
-- stored for repetition: after a lost answer the user requests a new code.
CREATE FUNCTION public.start_player_verification_v1(
  p_contract_version jsonb DEFAULT NULL, p_game_account_id jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_player uuid;
  v_now timestamptz;
  v_handle text;
  v_status text;
  v_code text;
  v_id uuid;
BEGIN
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  PERFORM private.verification_require_enabled();
  v_player := private.blueprint_uuid(p_game_account_id);
  PERFORM private.blueprint_lock_account(v_actor);
  v_now := pg_catalog.clock_timestamp();
  PERFORM private.blueprint_own_player(v_actor, v_player);
  SELECT pg_catalog.btrim(ga.handle), ga.verification_status INTO STRICT v_handle, v_status
  FROM public.game_accounts ga WHERE ga.id = v_player;
  IF v_status = 'VERIFIED' THEN PERFORM private.blueprint_fail('ALREADY_VERIFIED', 'RELOAD'); END IF;
  -- In a dispute each party may prove once more, until a person has to decide.
  IF v_status = 'CONFLICT' AND NOT EXISTS (
    SELECT 1 FROM public.player_verification_dispute_parties p
    JOIN public.player_verification_disputes d ON d.id = p.dispute_id
    WHERE p.game_account_id = v_player AND d.resolved_at IS NULL AND d.clarification_at IS NULL AND p.proved_at IS NULL
  ) THEN
    PERFORM private.blueprint_fail('VERIFICATION_CONFLICT', 'NONE');
  END IF;
  IF v_handle !~ '^[A-Za-z0-9_-]{3,30}$' THEN PERFORM private.blueprint_fail('HANDLE_NOT_CHECKABLE', 'NONE'); END IF;
  IF (SELECT count(*) FROM public.player_verification_requests r
      WHERE r.user_id = v_actor AND r.created_at > v_now - interval '1 hour') >= 10 THEN
    PERFORM private.blueprint_fail('RATE_LIMITED', 'RETRY_LATER');
  END IF;

  -- Housekeeping without a scheduler: expired check values and old requests go.
  UPDATE public.player_verification_requests r
  SET closed_at = v_now, close_reason = 'EXPIRED', code_hash = NULL
  WHERE r.id IN (SELECT o.id FROM public.player_verification_requests o
    WHERE o.closed_at IS NULL AND o.expires_at <= v_now FOR UPDATE SKIP LOCKED);
  DELETE FROM public.player_verification_requests r
  WHERE r.id IN (SELECT o.id FROM public.player_verification_requests o
    WHERE o.closed_at < v_now - interval '7 days' FOR UPDATE SKIP LOCKED);

  UPDATE public.player_verification_requests r
  SET closed_at = v_now, close_reason = 'REPLACED', code_hash = NULL
  WHERE r.game_account_id = v_player AND r.closed_at IS NULL;

  -- 128 random bits.
  v_code := 'VECTOR-' || pg_catalog.upper(pg_catalog.left(pg_catalog.encode(pg_catalog.sha256(
    pg_catalog.uuid_send(pg_catalog.gen_random_uuid()) || pg_catalog.uuid_send(pg_catalog.gen_random_uuid())), 'hex'), 32));
  INSERT INTO public.player_verification_requests
    (user_id, game_account_id, normalized_handle, code_hash, created_at, expires_at)
  VALUES (v_actor, v_player, pg_catalog.lower(v_handle), private.blueprint_sha256(v_code), v_now, v_now + interval '15 minutes')
  RETURNING id INTO STRICT v_id;
  RETURN pg_catalog.jsonb_build_object('request_id', v_id, 'handle', v_handle, 'code', v_code,
    'expires_at', private.blueprint_utc(v_now + interval '15 minutes'),
    'server_time', private.blueprint_utc(v_now));
END;
$$;

CREATE FUNCTION public.cancel_player_verification_v1(
  p_contract_version jsonb DEFAULT NULL, p_request_id jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_request uuid;
BEGIN
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  v_request := private.blueprint_uuid(p_request_id);
  PERFORM private.blueprint_lock_account(v_actor);
  UPDATE public.player_verification_requests r
  SET closed_at = pg_catalog.clock_timestamp(), close_reason = 'CANCELLED', code_hash = NULL
  WHERE r.id = v_request AND r.user_id = v_actor AND r.closed_at IS NULL;
  RETURN '{"status": "CLOSED"}'::jsonb;
END;
$$;

CREATE FUNCTION public.request_manual_verification_v1(
  p_contract_version jsonb DEFAULT NULL, p_request_id jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
  v_request public.player_verification_requests;
BEGIN
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  PERFORM private.verification_require_enabled();
  PERFORM private.blueprint_lock_account(v_actor);
  v_request := private.verification_open_request(private.blueprint_uuid(p_request_id), v_actor);
  IF NOT v_request.technical_problem THEN
    PERFORM private.blueprint_fail('MANUAL_CHECK_NOT_AVAILABLE', 'NONE');
  END IF;
  UPDATE public.player_verification_requests r
  SET manual_requested_at = coalesce(r.manual_requested_at, pg_catalog.clock_timestamp()) WHERE r.id = v_request.id;
  RETURN pg_catalog.jsonb_build_object('status', 'REQUESTED', 'expires_at', private.blueprint_utc(v_request.expires_at));
END;
$$;

-- ---------------------------------------------------------------------------
-- Web server only: begin and finish one automatic check
-- ---------------------------------------------------------------------------

-- p_user_id and p_session_id come from the verified access token of the user
-- who clicked. The attempt is counted before the profile is read.
CREATE FUNCTION public.begin_rsi_profile_check_v1(
  p_user_id uuid, p_session_id uuid, p_request_id uuid
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_request public.player_verification_requests;
  v_now timestamptz;
  v_handle text;
BEGIN
  IF private.blueprint_session_valid(p_user_id, p_session_id, true) IS NOT TRUE THEN
    PERFORM private.blueprint_fail('AUTH_REQUIRED', 'RELOGIN');
  END IF;
  PERFORM private.verification_require_enabled();
  PERFORM private.blueprint_lock_account(p_user_id);
  v_request := private.verification_open_request(p_request_id, p_user_id);
  PERFORM private.blueprint_own_player(p_user_id, v_request.game_account_id);
  v_now := pg_catalog.clock_timestamp();
  IF v_request.attempts >= 10 OR v_request.last_attempt_at > v_now - interval '10 seconds' THEN
    PERFORM private.blueprint_fail('RATE_LIMITED', 'RETRY_LATER');
  END IF;
  IF private.verification_paused() THEN
    PERFORM private.verification_technical_problem(v_request.id, p_user_id);
    RETURN '{"result": "PAUSED"}'::jsonb;
  END IF;
  UPDATE public.player_verification_requests r SET attempts = r.attempts + 1, last_attempt_at = v_now
  WHERE r.id = v_request.id;
  SELECT pg_catalog.btrim(ga.handle) INTO STRICT v_handle FROM public.game_accounts ga WHERE ga.id = v_request.game_account_id;
  RETURN pg_catalog.jsonb_build_object('result', 'READ_PROFILE', 'handle', v_handle);
END;
$$;

-- p_outcome: PROFILE (then handle and line hashes count), UNREADABLE or BLOCKED.
-- p_line_hashes: SHA-256, hex, of every code-shaped line of the biography.
CREATE FUNCTION public.finish_rsi_profile_check_v1(
  p_user_id uuid, p_session_id uuid, p_request_id uuid, p_outcome text,
  p_profile_handle text DEFAULT NULL, p_line_hashes text[] DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_request public.player_verification_requests;
  v_hits integer;
  v_result text;
BEGIN
  IF private.blueprint_session_valid(p_user_id, p_session_id, true) IS NOT TRUE THEN
    PERFORM private.blueprint_fail('AUTH_REQUIRED', 'RELOGIN');
  END IF;
  PERFORM private.verification_require_enabled();
  PERFORM private.blueprint_lock_account(p_user_id);
  IF p_outcome = 'BLOCKED' THEN
    INSERT INTO private.player_verification_pause AS p (paused_until)
    VALUES (pg_catalog.clock_timestamp() + interval '1 hour')
    ON CONFLICT (singleton) DO UPDATE SET paused_until = EXCLUDED.paused_until;
    -- No error for a request closed meanwhile: that would undo the pause.
    PERFORM private.verification_technical_problem(p_request_id, p_user_id);
    RETURN '{"result": "PAUSED"}'::jsonb;
  END IF;
  v_request := private.verification_open_request(p_request_id, p_user_id);

  IF p_outcome IS DISTINCT FROM 'PROFILE' THEN
    PERFORM private.verification_technical_problem(v_request.id, p_user_id);
    v_result := 'UNREADABLE';
  ELSIF pg_catalog.lower(p_profile_handle) IS DISTINCT FROM v_request.normalized_handle THEN
    v_result := 'WRONG_PROFILE';
  ELSE
    SELECT count(*) INTO v_hits FROM unnest(p_line_hashes) h
    WHERE h = pg_catalog.encode(v_request.code_hash, 'hex');
    v_result := CASE v_hits WHEN 0 THEN 'CODE_NOT_FOUND'
      WHEN 1 THEN private.verification_confirm(v_request, 'AUTOMATIC', NULL)
      ELSE 'CODE_REPEATED' END;
  END IF;
  RETURN pg_catalog.jsonb_build_object('result', v_result);
END;
$$;

-- ---------------------------------------------------------------------------
-- Reviewer: exception for technical problems
-- ---------------------------------------------------------------------------
CREATE FUNCTION private.verification_reviewer() RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = '' AS $$
DECLARE
  v_actor uuid := private.blueprint_actor(true);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM private.player_verification_reviewers v WHERE v.user_id = v_actor) THEN
    PERFORM private.blueprint_fail('REVIEWER_REQUIRED', 'NONE');
  END IF;
  PERFORM private.verification_require_enabled();
  RETURN v_actor;
END;
$$;

-- A reviewer never decides about an own player, nor about a name that one of
-- the reviewer's own players uses.
CREATE FUNCTION private.verification_independent(p_reviewer uuid, p_owner uuid, p_handle text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p_owner <> p_reviewer AND NOT EXISTS (
    SELECT 1 FROM public.game_accounts ga WHERE ga.user_id = p_reviewer AND ga.revoked_at IS NULL
      AND pg_catalog.lower(pg_catalog.btrim(ga.handle)) = p_handle)
$$;

-- Only name and deadline; no account and no hint of the expected code.
CREATE FUNCTION public.list_manual_verifications_v1(p_contract_version jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_reviewer uuid := private.verification_reviewer();
BEGIN
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  RETURN coalesce((
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('request_id', r.id, 'handle', pg_catalog.btrim(ga.handle),
      'expires_at', private.blueprint_utc(r.expires_at)) ORDER BY r.expires_at)
    FROM public.player_verification_requests r JOIN public.game_accounts ga ON ga.id = r.game_account_id
    WHERE r.closed_at IS NULL AND r.manual_requested_at IS NOT NULL AND r.expires_at > pg_catalog.clock_timestamp()
      AND private.verification_independent(v_reviewer, r.user_id, r.normalized_handle)), '[]'::jsonb);
END;
$$;

CREATE FUNCTION public.decide_manual_verification_v1(
  p_contract_version jsonb DEFAULT NULL, p_request_id jsonb DEFAULT NULL,
  p_profile_handle jsonb DEFAULT NULL, p_line jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_reviewer uuid := private.verification_reviewer();
  v_id uuid;
  v_owner uuid;
  v_handle text;
  v_request public.player_verification_requests;
  v_result text;
BEGIN
  PERFORM private.blueprint_require_v1(private.blueprint_integer(p_contract_version));
  v_id := private.blueprint_uuid(p_request_id);
  IF pg_catalog.jsonb_typeof(p_profile_handle) IS DISTINCT FROM 'string'
    OR pg_catalog.jsonb_typeof(p_line) IS DISTINCT FROM 'string' THEN
    PERFORM private.blueprint_fail('INVALID_INPUT', 'NONE');
  END IF;
  SELECT r.user_id, r.normalized_handle INTO v_owner, v_handle FROM public.player_verification_requests r
  WHERE r.id = v_id AND r.manual_requested_at IS NOT NULL;
  IF NOT FOUND THEN PERFORM private.blueprint_fail('VERIFICATION_CLOSED', 'RELOAD'); END IF;
  IF NOT private.verification_independent(v_reviewer, v_owner, v_handle) THEN
    PERFORM private.blueprint_fail('REVIEWER_REQUIRED', 'NONE');
  END IF;

  PERFORM private.blueprint_lock_account(v_owner);
  -- Waits for a withdrawal in progress and holds the right until the end.
  PERFORM 1 FROM private.player_verification_reviewers v WHERE v.user_id = v_reviewer FOR SHARE;
  IF NOT FOUND THEN PERFORM private.blueprint_fail('REVIEWER_REQUIRED', 'NONE'); END IF;
  v_request := private.verification_open_request(v_id, v_owner);
  IF v_request.attempts >= 20 THEN PERFORM private.blueprint_fail('RATE_LIMITED', 'NONE'); END IF;
  UPDATE public.player_verification_requests r SET attempts = r.attempts + 1 WHERE r.id = v_id;

  v_result := CASE
    WHEN pg_catalog.lower(pg_catalog.btrim(p_profile_handle #>> '{}')) <> v_request.normalized_handle THEN 'WRONG_PROFILE'
    WHEN private.blueprint_sha256(pg_catalog.btrim(p_line #>> '{}')) <> v_request.code_hash THEN 'CODE_NOT_FOUND'
    ELSE private.verification_confirm(v_request, 'MANUAL', v_reviewer) END;
  RETURN pg_catalog.jsonb_build_object('result', v_result);
END;
$$;

-- ---------------------------------------------------------------------------
-- Function privileges
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_function regprocedure;
BEGIN
  FOR v_function IN
    SELECT p.oid::regprocedure FROM pg_catalog.pg_proc p
    WHERE (p.pronamespace = 'private'::regnamespace AND (p.proname LIKE 'verification\_%' OR p.proname = 'player_sale_check'))
      OR (p.pronamespace = 'public'::regnamespace AND p.proname IN (
        'get_player_disputes_v1', 'start_player_verification_v1', 'cancel_player_verification_v1', 'request_manual_verification_v1',
        'begin_rsi_profile_check_v1', 'finish_rsi_profile_check_v1',
        'list_manual_verifications_v1', 'decide_manual_verification_v1'))
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', v_function);
  END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION
  public.get_player_disputes_v1(jsonb),
  public.start_player_verification_v1(jsonb, jsonb),
  public.cancel_player_verification_v1(jsonb, jsonb),
  public.request_manual_verification_v1(jsonb, jsonb),
  public.list_manual_verifications_v1(jsonb),
  public.decide_manual_verification_v1(jsonb, jsonb, jsonb, jsonb)
TO authenticated;
GRANT EXECUTE ON FUNCTION
  public.begin_rsi_profile_check_v1(uuid, uuid, uuid),
  public.finish_rsi_profile_check_v1(uuid, uuid, uuid, text, text, text[])
TO service_role;

-- The API reads the changed functions and grants right after the commit.
NOTIFY pgrst, 'reload schema';

COMMIT;
