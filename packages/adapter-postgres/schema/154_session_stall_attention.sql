-- Ordinary messages need not belong to a Task. Keep the original attention item immutable;
-- the episode below records its resolution independently of notice delivery.
ALTER TABLE session_attention ALTER COLUMN task_id DROP NOT NULL, ALTER COLUMN task_revision_id DROP NOT NULL;
ALTER TABLE session_attention ADD CONSTRAINT session_attention_check CHECK (
  (task_id IS NOT NULL AND task_revision_id IS NOT NULL) OR
  (task_id IS NULL AND task_revision_id IS NULL AND cause IN ('recovery_blocked','message_unknown','queue_overdue','connection_unavailable'))
);
DROP TRIGGER leader_result_notice_session_attention ON session_attention;
CREATE TRIGGER leader_result_notice_session_attention AFTER INSERT ON session_attention FOR EACH ROW
  WHEN (NEW.task_id IS NOT NULL) EXECUTE FUNCTION leader_result_notice_from_session_attention();

CREATE TABLE session_stall_incident (
  project_id uuid NOT NULL, session_id uuid NOT NULL, attention_id uuid NOT NULL DEFAULT gen_random_uuid(),
  cause text NOT NULL, cause_message_id uuid, started_at timestamptz NOT NULL, resolved_at timestamptz,
  PRIMARY KEY (project_id,attention_id),
  FOREIGN KEY (project_id,attention_id) REFERENCES session_attention(project_id,attention_id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (project_id,session_id) REFERENCES runtime_session(project_id,session_id)
);
CREATE UNIQUE INDEX session_stall_active ON session_stall_incident(project_id,session_id) WHERE resolved_at IS NULL;
-- Reserve both command identifiers before the first send (including retries after a lost acknowledgement).
ALTER TABLE session_attention_delivery ADD COLUMN operation_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE session_attention_delivery ALTER COLUMN message_id SET DEFAULT gen_random_uuid();
UPDATE session_attention_delivery SET message_id=gen_random_uuid() WHERE message_id IS NULL;

-- A changed reason or another attempt to inspect an unknown message must not restart its clock.
ALTER TABLE session_message ADD COLUMN unknown_since timestamptz;
-- Existing unknown messages are immutable. The reader uses their last state timestamp.
CREATE FUNCTION session_message_stamp_unknown() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state='unknown' AND (TG_OP='INSERT' OR OLD.state IS DISTINCT FROM NEW.state) THEN NEW.unknown_since:=NEW.updated_at;
  ELSIF NEW.state='unknown' THEN NEW.unknown_since:=COALESCE(OLD.unknown_since,OLD.updated_at);
  ELSE NEW.unknown_since:=NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER session_message_stamp_unknown BEFORE INSERT OR UPDATE ON session_message
  FOR EACH ROW EXECUTE FUNCTION session_message_stamp_unknown();
ALTER TABLE session_recovery_gate ADD COLUMN blocked_since timestamptz;
-- For gates already blocked at upgrade, preserve the pre-upgrade timestamp on their next update.
CREATE FUNCTION session_gate_stamp_blocked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.phase='blocked' AND (TG_OP='INSERT' OR OLD.phase IS DISTINCT FROM NEW.phase) THEN NEW.blocked_since:=NEW.updated_at;
  ELSIF NEW.phase='blocked' THEN NEW.blocked_since:=COALESCE(OLD.blocked_since,OLD.updated_at);
  ELSE NEW.blocked_since:=NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER session_gate_stamp_blocked BEFORE INSERT OR UPDATE ON session_recovery_gate
  FOR EACH ROW EXECUTE FUNCTION session_gate_stamp_blocked();
