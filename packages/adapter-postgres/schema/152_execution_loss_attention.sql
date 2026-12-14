-- An ordinary Session message can be in flight without a Task.
ALTER TABLE session_attention ALTER COLUMN task_id DROP NOT NULL, ALTER COLUMN task_revision_id DROP NOT NULL;
ALTER TABLE session_attention ADD CONSTRAINT session_attention_task_pair
  CHECK ((task_id IS NULL) = (task_revision_id IS NULL));
DROP TRIGGER leader_result_notice_session_attention ON session_attention;
CREATE TRIGGER leader_result_notice_session_attention AFTER INSERT ON session_attention FOR EACH ROW
  WHEN (NEW.task_id IS NOT NULL) EXECUTE FUNCTION leader_result_notice_from_session_attention();

-- The original Run or message ID is the attention item's event_id. The existing unique
-- key prevents two notices for one original, including another loss during recovery.
CREATE FUNCTION record_execution_loss_attention() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  diagnostic jsonb := NEW.detail::jsonb;
  lost_at timestamptz;
  affected record;
BEGIN
  -- A confirmed exit carries the original loss facts even if its first snapshot was missed.
  -- The separate probe does not write owned execution diagnostics.
  IF COALESCE(diagnostic->>'firstLossReason','') NOT IN ('protocol_error','process_exited','stdout_closed','stdin_error') THEN RETURN NEW;
  END IF;
  lost_at := (diagnostic->>'firstLossAtUtc')::timestamptz;
  FOR affected IN
    WITH occupied AS (
      SELECT m.session_id, m.message_id AS original_id
        FROM session_message_processing m
       WHERE m.project_id=NEW.project_id AND m.started_at <= lost_at
         AND (m.state IN ('dispatching','running') OR (m.updated_at >= lost_at AND (
           m.state='unknown' OR EXISTS (SELECT 1 FROM session_recovery_gate g
             WHERE g.project_id=m.project_id AND g.session_id=m.session_id AND g.phase='blocked'
               AND g.cause_kind='message' AND g.cause_id=m.message_id))))
      UNION ALL
      SELECT r.session_id, r.run_id
        FROM runtime_run r
       WHERE r.project_id=NEW.project_id AND EXISTS (
         SELECT 1 FROM runtime_record_event e WHERE e.project_id=r.project_id AND e.run_id=r.run_id
           AND e.kind='run.dispatching' AND e.created_at <= lost_at)
         AND (r.state IN ('dispatching','running') OR (r.updated_at >= lost_at AND (
           r.state='unknown' OR EXISTS (SELECT 1 FROM session_recovery_gate g
             WHERE g.project_id=r.project_id AND g.session_id=r.session_id AND g.phase='blocked'
               AND g.cause_kind='run' AND g.cause_id=r.run_id))))
    )
    INSERT INTO session_attention(project_id,session_id,cause,event_id,created_at)
      SELECT NEW.project_id,s.session_id,'connection_unavailable',o.original_id,lost_at
        FROM occupied o
        JOIN runtime_session s ON s.project_id=NEW.project_id AND s.session_id=o.session_id
                               AND s.runtime_provider='codex' AND s.state IN ('ready','closing')
      ON CONFLICT (project_id,event_id) DO NOTHING
      RETURNING session_id,attention_id
  LOOP
    PERFORM sched_event_emit(NEW.project_id,'notice','runtime.execution_lost',affected.session_id,NULL,
      'system',NULL,'notice',affected.attention_id,NULL,'unknown');
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER execution_loss_attention AFTER INSERT ON runtime_record_event FOR EACH ROW
  WHEN (NEW.kind='native.childDiagnostic') EXECUTE FUNCTION record_execution_loss_attention();

-- Keep the signal visible while this exact original is being verified, or its recovery gate is blocked.
CREATE VIEW active_execution_loss_attention AS
  SELECT a.project_id,a.attention_id,a.session_id,a.event_id,a.created_at
    FROM session_attention a
    JOIN runtime_session s ON s.project_id=a.project_id AND s.session_id=a.session_id AND s.state IN ('ready','closing')
   WHERE a.cause='connection_unavailable' AND a.task_id IS NULL
     AND (
       EXISTS (SELECT 1 FROM session_recovery_gate g WHERE g.project_id=a.project_id AND g.session_id=a.session_id
               AND g.phase='blocked' AND g.cause_id=a.event_id)
       OR EXISTS (SELECT 1 FROM session_message_processing m WHERE m.project_id=a.project_id AND m.session_id=a.session_id
                  AND m.message_id=a.event_id AND m.state IN ('dispatching','running','unknown'))
       OR EXISTS (SELECT 1 FROM runtime_run r WHERE r.project_id=a.project_id AND r.session_id=a.session_id
                  AND r.run_id=a.event_id AND r.state IN ('dispatching','running','unknown'))
     );
