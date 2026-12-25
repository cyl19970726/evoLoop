-- After the Codex child is lost, a Session whose Turn it cut off opens again by itself once the child is back.
--
-- 1. The execution-loss record (migration 152) keeps why the connection was lost. The adapter now names its own line bound
--    `line_limit` instead of `protocol_error`, and such a loss is recorded too. Rows made before this keep no reason, so the
--    gates they explain stay with the person they were left to, as before.
--    It also keeps which child it was (`loss_start_id`, the diagnostic's startId), so one on-call notice can list every Turn one loss cut off.
ALTER TABLE session_attention ADD COLUMN loss_reason text CHECK (loss_reason IS NULL OR length(loss_reason) BETWEEN 1 AND 40),
  ADD COLUMN loss_start_id uuid;
CREATE INDEX session_attention_loss_start ON session_attention(project_id,loss_start_id) WHERE loss_start_id IS NOT NULL;

CREATE OR REPLACE FUNCTION record_execution_loss_attention() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  diagnostic jsonb := NEW.detail::jsonb;
  lost_at timestamptz;
  affected record;
BEGIN
  -- A confirmed exit carries the original loss facts even if its first snapshot was missed.
  -- The separate probe does not write owned execution diagnostics.
  IF COALESCE(diagnostic->>'firstLossReason','') NOT IN ('protocol_error','line_limit','process_exited','stdout_closed','stdin_error') THEN RETURN NEW;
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
    INSERT INTO session_attention(project_id,session_id,cause,event_id,created_at,loss_reason,loss_start_id)
      SELECT NEW.project_id,s.session_id,'connection_unavailable',o.original_id,lost_at,diagnostic->>'firstLossReason',
             (diagnostic->>'startId')::uuid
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

-- 1b. A loss record speaks only of the attempt that was running when the child was lost. A message the provider had no room for goes back to
--     the queue under its own id (migration 190) and keeps this record; its next attempt, started after the loss, is not this loss, whether it
--     runs long or ends in an interrupt of its own. Same columns as migration 152's view.
CREATE OR REPLACE VIEW active_execution_loss_attention AS
  SELECT a.project_id,a.attention_id,a.session_id,a.event_id,a.created_at
    FROM session_attention a
    JOIN runtime_session s ON s.project_id=a.project_id AND s.session_id=a.session_id AND s.state IN ('ready','closing')
   WHERE a.cause='connection_unavailable' AND a.task_id IS NULL
     AND (
       (EXISTS (SELECT 1 FROM session_recovery_gate g WHERE g.project_id=a.project_id AND g.session_id=a.session_id
               AND g.phase='blocked' AND g.cause_id=a.event_id)
        AND NOT EXISTS (SELECT 1 FROM session_message_processing n WHERE n.project_id=a.project_id AND n.message_id=a.event_id
               AND n.started_at > a.created_at))
       OR EXISTS (SELECT 1 FROM session_message_processing m WHERE m.project_id=a.project_id AND m.session_id=a.session_id
                  AND m.message_id=a.event_id AND m.state IN ('dispatching','running','unknown') AND m.started_at <= a.created_at)
       OR EXISTS (SELECT 1 FROM runtime_run r WHERE r.project_id=a.project_id AND r.session_id=a.session_id
                  AND r.run_id=a.event_id AND r.state IN ('dispatching','running','unknown'))
     );

-- 2. Gates the system opens by itself (provider-recovery/pump.ts, through the ordinary runtime.session.recovery.resume).
--    All of these hold:
--    - the gate is blocked by exactly the original Run or message that was in flight when the child was lost (the record above);
--    - the loss was the child or its pipes going away, or our own line bound: not a protocol violation of the child;
--    - native history says the Turn was interrupted, and nobody asked for that (no stop, no interrupt), with no failure category;
--      an unknown outcome is not here: it waits for a person, who has to judge whether the Turn happened;
--    - no queue claim (the queue's controller decides a retry), no unconfirmed model settings, no paused provider;
--    - the system has not already opened this Session's gate after a child loss in the 30 minutes before it closed again,
--      so a Session whose own work keeps ending the child is left to a person.
--    The interrupted message or Run itself is not sent again: only a model service without room sends a message again.
CREATE VIEW child_loss_recoverable_gate AS
  SELECT g.project_id,g.session_id,g.version,g.cause_kind,g.cause_id,g.resume_message_id,g.blocked_since,
         a.attention_id,a.loss_reason,a.created_at AS lost_at
    FROM session_recovery_gate g
    JOIN runtime_session s ON s.project_id=g.project_id AND s.session_id=g.session_id AND s.state='ready'
    JOIN session_attention a ON a.project_id=g.project_id AND a.event_id=g.cause_id AND a.session_id=g.session_id
                            AND a.cause='connection_unavailable' AND a.task_id IS NULL
   WHERE g.phase='blocked' AND g.queue_id IS NULL AND g.claim_id IS NULL AND g.blocked_since IS NOT NULL
     AND a.loss_reason IN ('process_exited','stdout_closed','stdin_error','line_limit')
     AND (
       (g.cause_kind='message' AND g.cause_state='failed' AND EXISTS (SELECT 1 FROM session_message_processing p
          WHERE p.project_id=g.project_id AND p.message_id=g.cause_id AND p.session_id=g.session_id AND p.state='failed'
            -- The very attempt the child was lost under: a message sent again later (after a service without room) keeps its id and this record.
            AND p.started_at <= a.created_at
            AND p.native_turn_id IS NOT NULL AND p.failure_category IS NULL AND p.interrupt_operation_id IS NULL
            AND (p.failure='Native Turn interrupted' OR p.failure LIKE '原生一侧已中断，没有完成时间%')))
       OR (g.cause_kind='run' AND g.cause_state='interrupted' AND EXISTS (SELECT 1 FROM runtime_run r
          WHERE r.project_id=g.project_id AND r.run_id=g.cause_id AND r.session_id=g.session_id AND r.state='interrupted'
            AND r.native_turn_id IS NOT NULL AND NOT r.interrupt_requested AND r.stop_requested_at IS NULL AND r.failure_category IS NULL
            AND EXISTS (SELECT 1 FROM runtime_record_event e WHERE e.project_id=r.project_id AND e.run_id=r.run_id AND e.kind='run.dispatching'
              AND e.created_at <= a.created_at)))
     )
     AND NOT EXISTS (SELECT 1 FROM session_execution_profile e WHERE e.project_id=g.project_id AND e.session_id=g.session_id
                     AND e.activation_state<>'active')
     AND NOT EXISTS (SELECT 1 FROM runtime_provider_hold h WHERE h.project_id=g.project_id AND h.provider=s.runtime_provider AND h.state='held')
     AND NOT EXISTS (SELECT 1 FROM session_recovery_decision d WHERE d.project_id=g.project_id AND d.session_id=g.session_id
                     AND d.actor_id='system:runtime-recovery' AND d.created_at > g.blocked_since - interval '30 minutes');

-- 3. The operations on-call hears of it (ops-alerts/pump.ts, stacked on migration 211's `session_quota_block`):
--    `child_loss_block`: one Session the system did not get going again after a loss, one row per original (key
--      `child-loss:<session>:<original message or Run>`), opened when the execution-loss notice would go out and resolved when the gate no
--      longer waits on that original;
--    `child_loss`: a record of one lost child (key `child-loss-child:<startId>`) listing every Session and Turn it cut off, written once and
--      already over (`resolved` from the start; only its opening message is sent), so losses far apart are never invisible.
ALTER TABLE ops_alert DROP CONSTRAINT ops_alert_kind_check;
ALTER TABLE ops_alert ADD CONSTRAINT ops_alert_kind_check
  CHECK(kind IN ('provider_hold','stall','scheduling_stall','leader_session_ambiguous','session_quota_block','child_loss_block','child_loss'));
