-- A checker can start a Flow check item, end the turn, and record nothing (12-20: a read was refused and the seat stopped).
-- check_not_started no longer looks at an item once its message was started, so the Delivery waited with nobody told.
-- Such an item is now one immediate Leader notice, five minutes after the turn ended.
-- close_ready belongs to 189; it is listed so that rebuilding the constraint here does not take it away.
ALTER TABLE leader_result_notice DROP CONSTRAINT leader_result_notice_kind_check;
ALTER TABLE leader_result_notice ADD CONSTRAINT leader_result_notice_kind_check CHECK (kind IN
  ('task_todo','delivery','observation','observation_used','observation_failed','task_question','task_blocker',
   'run_without_submission','run_submission_blocked','task_attention','acceptance_blocked',
   'line_entry_suspended','line_confirmation_returned','direct_dispatch_blocked','direct_circuit_open','schedule_skips_escalated',
   'session_repeated_failure','check_not_started','condition_failed_repeatedly','rework_not_converging','review_needs_owner',
   'close_ready','check_not_recorded'));
DROP INDEX leader_result_notice_level_idx;
ALTER TABLE leader_result_notice DROP COLUMN level;
ALTER TABLE leader_result_notice ADD COLUMN level text GENERATED ALWAYS AS (CASE WHEN kind IN
  ('acceptance_blocked','run_submission_blocked','run_without_submission','task_question','task_blocker','observation_failed','line_entry_suspended',
   'direct_dispatch_blocked','direct_circuit_open','session_repeated_failure','check_not_started',
   'condition_failed_repeatedly','rework_not_converging','review_needs_owner','check_not_recorded')
  THEN 'immediate' ELSE 'digest' END) STORED;
CREATE INDEX leader_result_notice_level_idx ON leader_result_notice(project_id,level,occurred_at);

-- due_at: five minutes after the turn ended. An item is held back while the checker has another message of the same Task in
-- hand (someone already asked them to go on). A verdict step is also answered without an observation here, by the gate line a
-- member writes in a Delivery of their own (flow_review_verdicts).
CREATE VIEW flow_check_not_recorded AS
SELECT q.project_id, q.delivery_id, q.check_id, q.task_id, d.task_revision_id, q.recipient, q.session_id, q.message_id,
  x.updated_at + interval '5 minutes' AS due_at
FROM delivery_acceptance_queue q
JOIN delivery d USING(project_id,delivery_id,task_id)
JOIN automatic_acceptance_source s ON s.project_id=q.project_id AND s.delivery_id=q.delivery_id AND s.check_id=q.check_id
JOIN session_message_processing x ON x.project_id=q.project_id AND x.message_id=q.message_id AND x.state IN ('completed','failed')
WHERE q.check_id<>'' AND q.state='sent' AND NOT s.obsolete
  AND NOT EXISTS (SELECT 1 FROM consumer_observation o WHERE o.project_id=q.project_id AND o.delivery_id=q.delivery_id
    AND o.observer=q.recipient)
  AND NOT EXISTS (SELECT 1 FROM flow_of_delivery(q.project_id,q.delivery_id) f CROSS JOIN LATERAL jsonb_array_elements(f.spec->'checks') c(step)
    WHERE c.step->>'id'=q.check_id AND c.step->>'accept'='verdict' AND flow_verdict_again(f,c.step,d) IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM session_message_processing busy JOIN session_message m
      ON m.project_id=busy.project_id AND m.message_id=busy.message_id
    WHERE busy.project_id=q.project_id AND busy.session_id=q.session_id AND busy.state IN ('dispatching','running','unknown')
      AND m.context_task_id=q.task_id);

CREATE OR REPLACE FUNCTION escalate_flow_checks(p_now timestamptz) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer := 0; item record;
BEGIN
  FOR item IN SELECT w.*, 'check_not_started' AS kind FROM flow_check_not_started w WHERE w.due_at <= p_now
      AND NOT EXISTS (SELECT 1 FROM leader_result_notice l WHERE l.project_id=w.project_id
        AND l.kind='check_not_started' AND l.source_event_id=w.message_id)
    UNION ALL SELECT w.*, 'check_not_recorded' FROM flow_check_not_recorded w WHERE w.due_at <= p_now
      AND NOT EXISTS (SELECT 1 FROM leader_result_notice l WHERE l.project_id=w.project_id
        AND l.kind='check_not_recorded' AND l.source_event_id=w.message_id) LOOP
    PERFORM enqueue_leader_result_notice(item.project_id,item.kind,item.message_id,item.task_id,item.task_revision_id,
      item.session_id,item.recipient,'flow-check:'||item.delivery_id||':'||item.check_id,item.due_at);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
