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

-- Posting and receipt settlement must check the original signal after taking its
-- lock, even if the scan still holds an unresolved snapshot of the incident.
CREATE FUNCTION lock_session_attention_source(notice_project uuid, notice_id uuid) RETURNS boolean
LANGUAGE plpgsql AS $$
DECLARE
  incident session_stall_incident%ROWTYPE;
  source_session uuid;
BEGIN
  SELECT * INTO incident FROM session_stall_incident
    WHERE project_id=notice_project AND attention_id=notice_id FOR UPDATE;
  IF FOUND THEN
    IF incident.resolved_at IS NOT NULL THEN RETURN false; END IF;
    IF incident.cause='recovery_blocked' THEN
      PERFORM 1 FROM session_recovery_gate
        WHERE project_id=notice_project AND session_id=incident.session_id FOR UPDATE;
    ELSE
      PERFORM 1 FROM session_message
        WHERE project_id=notice_project AND session_id=incident.session_id AND message_id=incident.source_id
        FOR UPDATE;
    END IF;
    RETURN session_stall_is_current(incident);
  END IF;

  SELECT session_id INTO source_session FROM session_attention
    WHERE project_id=notice_project AND attention_id=notice_id AND task_id IS NULL;
  IF NOT FOUND THEN RETURN true; END IF;
  PERFORM 1 FROM session_recovery_gate
    WHERE project_id=notice_project AND session_id=source_session FOR UPDATE;
  RETURN EXISTS (SELECT 1 FROM active_execution_loss_attention
    WHERE project_id=notice_project AND attention_id=notice_id);
END $$;

-- The two attention records keep independent workbench visibility. Only the first
-- claimed or posted notice covers this original for this named recipient.
CREATE FUNCTION session_attention_has_paired_delivery(notice_project uuid, notice_id uuid,
  recipient_session uuid, recipient_actor text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM session_attention a
    LEFT JOIN session_stall_incident i USING(project_id,attention_id)
    JOIN session_attention other ON other.project_id=a.project_id AND other.session_id=a.session_id
      AND other.attention_id<>a.attention_id AND other.task_id IS NULL
    LEFT JOIN session_stall_incident sibling ON sibling.project_id=other.project_id AND sibling.attention_id=other.attention_id
    JOIN session_attention_delivery d ON d.project_id=other.project_id AND d.attention_id=other.attention_id
    WHERE a.project_id=notice_project AND a.attention_id=notice_id AND a.task_id IS NULL
      AND ((i.attention_id IS NULL AND sibling.source_id=a.event_id)
        OR (sibling.attention_id IS NULL AND i.source_id=other.event_id))
      AND (d.recipient_actor_id=recipient_actor OR
        (d.recipient_session_id=recipient_session AND (d.recipient_actor_id IS NULL OR recipient_actor IS NULL)))
      AND (d.state='posted' OR (d.attempted_at IS NOT NULL AND d.reason IS DISTINCT FROM 'RESOLVED_ATTENTION_POST_REJECTED'))
  )
$$;

-- Claim under the same project lock as business commands so concurrent scans
-- cannot start different operations for the same notification.
CREATE FUNCTION claim_session_attention_post(notice_project uuid, notice_id uuid,
  recipient_session uuid, notice_operation uuid) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(notice_project::text, 0));
  IF NOT lock_session_attention_source(notice_project, notice_id) THEN RETURN false; END IF;
  UPDATE session_attention_delivery d SET attempted_at=COALESCE(d.attempted_at,now()),updated_at=now()
    WHERE d.project_id=notice_project AND d.attention_id=notice_id AND d.recipient_session_id=recipient_session
      AND d.operation_id=notice_operation AND d.state<>'posted'
      AND NOT session_attention_has_paired_delivery(notice_project, notice_id, recipient_session, d.recipient_actor_id);
  RETURN FOUND;
END $$;

-- A claimed delivery may race with recovery. Hold the original source lock through the write.
CREATE FUNCTION require_open_session_stall_for_notice() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE delivery session_attention_delivery%ROWTYPE;
BEGIN
  SELECT d.* INTO delivery FROM session_attention_delivery d
    WHERE d.project_id=NEW.project_id AND d.operation_id=NEW.operation_id
      AND d.message_id=NEW.message_id AND d.recipient_session_id=NEW.session_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF NOT lock_session_attention_source(delivery.project_id, delivery.attention_id) THEN
    RAISE check_violation USING MESSAGE='The Session stall resolved before the notice could be written';
  END IF;
  IF session_attention_has_paired_delivery(delivery.project_id, delivery.attention_id,
      delivery.recipient_session_id, delivery.recipient_actor_id) THEN
    RAISE check_violation USING MESSAGE='The original Session stall already has a notice for this recipient';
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

-- Discovery and delivery use the same source and onset for each live signal.
-- Connection availability only changes the display reason of an overdue queue.
CREATE VIEW session_stall_signal AS
  SELECT signal.*, r.state AS session_state, r.native_thread_id
  FROM (
    SELECT project_id,session_id,'recovery_blocked' AS cause,COALESCE(blocked_since,updated_at) AS started_at,
      CASE WHEN cause_kind='message' THEN cause_id END AS message_id,COALESCE(cause_id,session_id) AS source_id,1 AS priority
      FROM session_recovery_gate WHERE phase='blocked'
    UNION ALL
    SELECT project_id,session_id,'message_unknown',COALESCE(unknown_since,updated_at),message_id,message_id,2
      FROM session_message WHERE target_kind='owned' AND state='unknown'
    UNION ALL
    SELECT project_id,session_id,'queue_overdue',created_at,message_id,message_id,3
      FROM session_message WHERE target_kind='owned' AND state='queued'
        AND (superseded_at IS NULL OR superseded_confirmed_at IS NOT NULL)
  ) signal
  JOIN runtime_session r USING(project_id,session_id)
  WHERE r.state<>'closed';

CREATE FUNCTION session_stall_is_current(incident session_stall_incident) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT incident.resolved_at IS NULL AND EXISTS (
    SELECT 1 FROM session_stall_signal s
      WHERE s.project_id=incident.project_id AND s.session_id=incident.session_id
        AND s.source_id=incident.source_id AND s.started_at=incident.started_at
  )
$$;
