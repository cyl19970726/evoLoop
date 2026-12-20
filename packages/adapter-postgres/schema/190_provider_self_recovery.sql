-- The system gets itself going again after a model provider said no, instead of waiting for a person.
--
-- 1. "No room right now" (a rate limit, an overloaded service) is about one request, not about the account. The message goes back to
--    the queue under its own ID and is sent again after a wait. A queued message has no processing row, so the refused one moves here.
CREATE TABLE session_message_rate_limited_attempt (
  project_id uuid NOT NULL, message_id uuid NOT NULL, attempt integer NOT NULL CHECK(attempt>0),
  -- The message version this attempt ended: it allows exactly one return to the queue, the one made with this row.
  message_version integer NOT NULL,
  processing_id uuid NOT NULL, operation_id uuid NOT NULL, session_id uuid NOT NULL, native_turn_id text NOT NULL,
  failure_category text NOT NULL, failure text NOT NULL,
  started_at timestamptz NOT NULL, failed_at timestamptz NOT NULL, retry_at timestamptz NOT NULL CHECK(retry_at>failed_at),
  processing jsonb NOT NULL,
  PRIMARY KEY(project_id,message_id,attempt), UNIQUE(project_id,processing_id),
  FOREIGN KEY(project_id,message_id) REFERENCES session_message(project_id,message_id)
);
CREATE TRIGGER session_message_rate_limited_attempt_immutable BEFORE UPDATE OR DELETE ON session_message_rate_limited_attempt
  FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();
ALTER TABLE session_message ADD COLUMN retry_at timestamptz;

DO $$
DECLARE def text; patched text;
BEGIN
  def := pg_get_functiondef('protect_session_message_identity()'::regprocedure);
  patched := replace(def, 'IF TG_OP=''DELETE'' THEN RAISE EXCEPTION ''message record cannot be deleted'' USING ERRCODE=''23514''; END IF;',
    'IF TG_OP=''DELETE'' THEN
    IF TG_TABLE_NAME=''session_message_processing'' THEN
      -- Only a refused attempt already kept whole in session_message_rate_limited_attempt may leave.
      IF OLD.state=''running'' AND EXISTS(SELECT 1 FROM session_message_rate_limited_attempt a WHERE a.project_id=OLD.project_id
        AND a.processing_id=OLD.processing_id AND a.processing=to_jsonb(OLD)) THEN RETURN OLD; END IF;
    END IF;
    RAISE EXCEPTION ''message record cannot be deleted'' USING ERRCODE=''23514'';
  END IF;');
  IF patched = def THEN RAISE EXCEPTION 'protect_session_message_identity has no delete refusal to extend'; END IF;
  def := patched;
  patched := replace(def, '(OLD.state=''manual_pending'' AND NEW.state=''cancelled'') OR',
    '(OLD.state=''manual_pending'' AND NEW.state=''cancelled'') OR
        (OLD.state=''processing'' AND NEW.state=''queued'' AND NEW.retry_at IS NOT NULL AND EXISTS(
          SELECT 1 FROM session_message_rate_limited_attempt a WHERE a.project_id=OLD.project_id AND a.message_id=OLD.message_id
            AND a.message_version=OLD.version AND a.retry_at=NEW.retry_at) AND NOT EXISTS(
          SELECT 1 FROM session_message_processing p WHERE p.project_id=OLD.project_id AND p.message_id=OLD.message_id)) OR');
  IF patched = def THEN RAISE EXCEPTION 'protect_session_message_identity has no transition list to extend'; END IF;
  EXECUTE patched;
END $$;

-- 2. A spent quota still pauses the provider, and the system tries it again by itself: one smallest request at the reset time, each try
--    recorded. next_probe_at is NULL when nothing is planned (authentication, tries used up, released).
ALTER TABLE runtime_provider_hold ADD COLUMN next_probe_at timestamptz, ADD COLUMN probe_attempts integer NOT NULL DEFAULT 0 CHECK(probe_attempts>=0);
CREATE TABLE runtime_provider_hold_probe (
  project_id uuid NOT NULL, hold_id uuid NOT NULL, attempt integer NOT NULL CHECK(attempt>0),
  model text, started_at timestamptz NOT NULL, finished_at timestamptz,
  -- NULL: started and never reported back (the coordinator stopped meanwhile); it counts as a try.
  outcome text CHECK(outcome IN ('passed','refused','error')),
  failure_category text, detail text CHECK(detail IS NULL OR length(detail)<=1000), quota_reset_at timestamptz,
  PRIMARY KEY(project_id,hold_id,attempt),
  FOREIGN KEY(project_id,hold_id) REFERENCES runtime_provider_hold(project_id,hold_id),
  CHECK((outcome IS NULL)=(finished_at IS NULL))
);
-- A quota hold open during the upgrade is tried too: at its reset time, or soon when that passed or is not known.
UPDATE runtime_provider_hold SET next_probe_at=GREATEST(quota_reset_at+interval '1 minute',now()+interval '5 minutes')
  WHERE state='held' AND category='quota_exhausted';

-- 3. A gate that a rate limit closed opens by itself from now on. Those already closed were left to a person and stay so, however many there are.
CREATE TABLE provider_recovery_start (
  only_row boolean PRIMARY KEY DEFAULT true CHECK(only_row),
  started_at timestamptz NOT NULL
);
INSERT INTO provider_recovery_start(started_at) VALUES(now());
