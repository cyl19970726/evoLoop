ALTER TABLE runtime_session ADD COLUMN initial_reasoning_effort text;
CREATE OR REPLACE FUNCTION session_recovery_new_session() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE profile_id uuid;
BEGIN
  profile_id:=session_recovery_fixed_uuid(NEW.project_id::text||':'||NEW.session_id::text||':reserved-profile');
  INSERT INTO session_execution_profile_revision(project_id,session_id,revision_id,version,model,reasoning_effort,sandbox,approval_policy,cwd,
    authorization_scope,provenance,operation_id,actor_id,reason,created_at)
  VALUES(NEW.project_id,NEW.session_id,profile_id,1,NEW.model,NEW.initial_reasoning_effort,NEW.sandbox,NEW.approval_policy,NEW.cwd,
    NEW.authorization_scope,'reserved',NEW.operation_id,NEW.actor_id,'Original Session reservation',NEW.created_at);
  INSERT INTO session_execution_profile(project_id,session_id,revision_id,active_revision_id,activation_state)
    VALUES(NEW.project_id,NEW.session_id,profile_id,
      CASE WHEN NEW.native_thread_id IS NOT NULL AND NEW.state='ready' THEN profile_id ELSE NULL END,
      CASE WHEN NEW.native_thread_id IS NOT NULL AND NEW.state='ready' THEN 'active' ELSE 'pending' END);
  INSERT INTO session_recovery_gate(project_id,session_id,version,phase,updated_at)
    VALUES(NEW.project_id,NEW.session_id,1,'open',NEW.updated_at);
  RETURN NEW;
END $$;

-- Keep each transition alongside the original operation, even after a later attempt clears the visible reason.
CREATE TABLE session_message_resume_receipt (
  project_id uuid NOT NULL, message_id uuid NOT NULL, message_version integer NOT NULL,
  processing_id uuid NOT NULL, operation_id uuid NOT NULL, native_thread_id text NOT NULL,
  previous_reason text, reason text, state text NOT NULL, failure text, recorded_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, message_id, message_version),
  FOREIGN KEY (project_id,message_id) REFERENCES session_message(project_id,message_id)
);
CREATE FUNCTION record_message_resume_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO session_message_resume_receipt
    SELECT NEW.project_id, NEW.message_id, NEW.version, p.processing_id, p.operation_id, s.native_thread_id,
      OLD.blocked_reason, NEW.blocked_reason, NEW.state, p.failure, NEW.updated_at
    FROM session_message_processing p JOIN runtime_session s USING (project_id, session_id)
    WHERE p.project_id=NEW.project_id AND p.message_id=NEW.message_id;
  RETURN NEW;
END $$;
CREATE TRIGGER session_message_resume_receipt AFTER UPDATE ON session_message
  FOR EACH ROW WHEN (
    (NEW.blocked_reason LIKE 'RESUME_REJECTED_RETRY:%' OR OLD.blocked_reason LIKE 'RESUME_REJECTED_RETRY:%'
    OR NEW.blocked_reason LIKE 'Retry dispatched;%'
    OR OLD.blocked_reason LIKE 'Retry dispatched;%')
    AND NOT (COALESCE(OLD.blocked_reason LIKE 'RESUME_REJECTED_RETRY:%',false)
      AND COALESCE(NEW.blocked_reason LIKE 'RESUME_REJECTED_RETRY:%',false)))
  EXECUTE FUNCTION record_message_resume_receipt();

-- A native rejection can authorize one retry of its own dispatch. The RPC id is scoped to its connection.
CREATE TABLE session_message_resume_attempt (
  project_id uuid NOT NULL, processing_id uuid NOT NULL, operation_id uuid NOT NULL,
  attempt integer NOT NULL CHECK (attempt > 0), connection_id text NOT NULL,
  request_id bigint NOT NULL, input_hash text NOT NULL,
  PRIMARY KEY (project_id, processing_id, attempt),
  UNIQUE (project_id, connection_id, request_id),
  FOREIGN KEY (project_id, processing_id) REFERENCES session_message_processing(project_id, processing_id)
);
