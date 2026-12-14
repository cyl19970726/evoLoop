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
  cause text NOT NULL, cause_message_id uuid, source_id uuid NOT NULL, started_at timestamptz NOT NULL, resolved_at timestamptz,
  PRIMARY KEY (project_id,attention_id),
  FOREIGN KEY (project_id,attention_id) REFERENCES session_attention(project_id,attention_id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (project_id,session_id) REFERENCES runtime_session(project_id,session_id)
);
CREATE UNIQUE INDEX session_stall_active ON session_stall_incident(project_id,session_id) WHERE resolved_at IS NULL;
-- Recover old receipts before enabling new identifiers. The original pump used random
-- ids, but its exact alert text embeds the attention id. The execution-loss pump uses
-- stable ids, so its operations can still be read when either integration lands first.
ALTER TABLE session_attention_delivery ADD COLUMN operation_id uuid;
ALTER TABLE session_attention_delivery ADD COLUMN recipient_actor_id text;
ALTER TABLE session_attention_delivery ADD COLUMN attempted_at timestamptz;

WITH legacy AS (
  SELECT d.*, a.session_id, a.task_id, a.cause, a.created_at AS attention_at,
    format('【Session 不可用】Session %s 连续三次因同一原因（%s）没能开工（启动前失败或预留被拒）。它在 work board 里标为不可用，向它派活会被拒绝；补齐原因（如绑定业务身份、恢复原生线程）后恢复。最近一次涉及的任务：%s。这是系统生成的关注项（%s），同一原因只发一次。',
      a.session_id,a.cause,a.task_id,a.attention_id) AS legacy_text,
    CASE WHEN a.task_id IS NULL AND a.cause='connection_unavailable' THEN
      overlay(overlay(left(encode(sha256(convert_to(
        format('session-attention:operation:%s:%s:%s',d.project_id,d.attention_id,d.recipient_session_id),
        'UTF8')),'hex'),32) placing '8' from 13 for 1) placing '8' from 17 for 1)::uuid END AS execution_operation,
    CASE WHEN a.task_id IS NULL AND a.cause='connection_unavailable' THEN
      overlay(overlay(left(encode(sha256(convert_to(
        format('session-attention:message:%s:%s:%s',d.project_id,d.attention_id,d.recipient_session_id),
        'UTF8')),'hex'),32) placing '8' from 13 for 1) placing '8' from 17 for 1)::uuid END AS execution_message
    FROM session_attention_delivery d JOIN session_attention a USING(project_id,attention_id)
), receipts AS (
  SELECT l.*, match.messages, match.proven, match.message_id AS saved_message, match.operation_id AS saved_operation
    FROM legacy l
    CROSS JOIN LATERAL (
      SELECT count(*) AS messages, count(j.operation_id) AS proven,
        (array_agg(m.message_id) FILTER (WHERE j.operation_id IS NOT NULL))[1] AS message_id,
        (array_agg(m.operation_id) FILTER (WHERE j.operation_id IS NOT NULL))[1] AS operation_id
      FROM session_message m
      LEFT JOIN operation_journal j ON j.project_id=m.project_id AND j.operation_id=m.operation_id
        AND j.actor_id=m.sender_actor_id AND j.command_type='session.message.post'
        AND j.result->>'status'='applied' AND j.result->>'entityId'=m.message_id::text
        AND (m.message_id=l.message_id OR m.content=l.legacy_text OR m.operation_id=l.execution_operation)
      WHERE m.project_id=l.project_id AND m.target_kind='owned' AND m.session_id=l.recipient_session_id
        -- The command clock records milliseconds, while the original attention timestamp can have microseconds.
        AND m.created_at>=date_trunc('milliseconds',l.attention_at) AND m.context_task_id IS NULL AND m.reply_to_message_id IS NULL
        AND (m.message_id=l.message_id OR m.message_id=l.execution_message
          OR m.operation_id=l.execution_operation
          OR strpos(m.content,format('这是系统生成的关注项（%s），同一原因只发一次。',l.attention_id))>0)
    ) match
), classified AS (
  SELECT *,
    messages=1 AND proven=1 AS confirmed,
    messages=0 AND (state='pending' OR COALESCE(reason,'')='NOTICE_SENDER_UNAVAILABLE'
      OR COALESCE(reason,'') LIKE 'MESSAGE_POST_REJECTED:%') AS unsent
  FROM receipts
)
UPDATE session_attention_delivery d
  SET state=CASE WHEN r.confirmed OR r.state='posted' THEN 'posted' WHEN r.unsent THEN 'pending' ELSE 'blocked' END,
      message_id=CASE WHEN r.confirmed THEN r.saved_message WHEN r.state='posted' THEN r.message_id
        WHEN r.unsent THEN COALESCE(r.execution_message,gen_random_uuid()) ELSE r.execution_message END,
      operation_id=CASE WHEN r.confirmed THEN r.saved_operation
        WHEN r.unsent THEN COALESCE(r.execution_operation,gen_random_uuid()) ELSE r.execution_operation END,
      attempted_at=CASE WHEN NOT r.confirmed AND NOT r.unsent AND r.execution_operation IS NOT NULL THEN r.updated_at END,
      reason=CASE WHEN r.confirmed OR r.state='posted' OR r.unsent THEN NULL ELSE 'ORIGINAL_ATTENTION_RECEIPT_UNVERIFIED' END
  FROM classified r WHERE d.project_id=r.project_id AND d.attention_id=r.attention_id
    AND d.recipient_session_id=r.recipient_session_id;

ALTER TABLE session_attention_delivery ALTER COLUMN operation_id SET DEFAULT gen_random_uuid();
ALTER TABLE session_attention_delivery ALTER COLUMN message_id SET DEFAULT gen_random_uuid();
CREATE INDEX session_attention_delivery_operation ON session_attention_delivery(project_id,operation_id);

-- A claimed delivery may race with recovery. Lock its incident through the original message write.
CREATE FUNCTION require_open_session_stall_for_notice() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE closed_at timestamptz;
BEGIN
  SELECT i.resolved_at INTO closed_at FROM session_attention_delivery d
    JOIN session_stall_incident i USING(project_id,attention_id)
    WHERE d.project_id=NEW.project_id AND d.operation_id=NEW.operation_id
      AND d.message_id=NEW.message_id AND d.recipient_session_id=NEW.session_id
    FOR UPDATE OF i;
  IF closed_at IS NOT NULL THEN
    RAISE check_violation USING MESSAGE='The Session stall resolved before the notice could be written';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER session_stall_notice_must_be_open BEFORE INSERT ON session_message
  FOR EACH ROW WHEN (NEW.target_kind='owned') EXECUTE FUNCTION require_open_session_stall_for_notice();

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
