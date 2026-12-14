-- The 146 direct-post packet, including the actor and every command field in canonicalJson order.
-- Old receipts must keep using this format even if a future sender changes the message.
CREATE FUNCTION acceptance_direct_post_hash(sender text, project_id uuid, task_id uuid, revision_id uuid,
    delivery_id uuid, recipient text, session_id uuid, operation_id uuid, message_id uuid)
RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT encode(sha256(convert_to(format(
    '{"actorId":%s,"command":{"content":%s,"context":{"taskId":"%s","taskRevisionId":"%s"},"messageId":"%s","operationId":"%s","projectId":"%s","target":{"kind":"owned","sessionId":"%s"},"type":"session.message.post"}}',
    to_json(sender), to_json(format('请独立验收任务 %s 的固定交付 %s。从任务的交付记录打开该成果，按固定修订的验收条件核对，再以 %s 在该交付上登记使用观察。',
    task_id,delivery_id,recipient)), task_id,revision_id,message_id,operation_id,project_id,session_id
  ),'UTF8')),'hex')
$$;

-- No pending worker selects this state. The existing insert and claim guards also fence late writers.
ALTER TABLE delivery_acceptance_queue DROP CONSTRAINT delivery_acceptance_queue_state_check,
  ADD COLUMN reservation_before_reconciliation jsonb,
  ADD CHECK (state IN ('waiting','reserved','sent','withdrawn','superseded','reconciliation_required'));

-- 148 archived the original reservation and gave the queue fresh IDs. Recover it while keeping
-- any subsequent write and its identifiers available for reconciliation as well.
WITH conflicts AS (
  SELECT a.*, j.actor_id, r.outcome='unwritten' AND NOT EXISTS (
    SELECT 1 FROM operation_journal later WHERE later.project_id=q.project_id
      AND later.operation_id IN (q.operation_id,q.message_operation_id)) AS restore_original
  FROM delivery_acceptance_retired_reservation a
  JOIN delivery_acceptance_queue q USING(project_id,delivery_id)
  JOIN delivery d USING(project_id,delivery_id)
  JOIN automatic_acceptance_reservation_outcome r USING(project_id,delivery_id)
  JOIN operation_journal j ON j.project_id=a.project_id AND j.operation_id=a.message_operation_id
  WHERE q.state IN ('waiting','reserved','sent') AND (j.result->>'code'='OPERATION_REUSED' OR q.target IS DISTINCT FROM 'named_agent'
    OR j.command_hash IS DISTINCT FROM acceptance_direct_post_hash(j.actor_id,q.project_id,q.task_id,d.task_revision_id,
      q.delivery_id,q.recipient,a.session_id,a.message_operation_id,a.message_id))
)
UPDATE delivery_acceptance_queue q
SET state='reconciliation_required',version=q.version+1,last_reason='原投递回执与命令不符，保留原操作待核',
    -- A worker can hold the replacement reservation before any journal entry exists.
    reservation_before_reconciliation=to_jsonb(q) - 'reservation_before_reconciliation',
    operation_id=CASE WHEN c.restore_original THEN c.operation_id ELSE q.operation_id END,
    message_operation_id=CASE WHEN c.restore_original THEN c.message_operation_id ELSE q.message_operation_id END,
    sender=CASE WHEN c.restore_original THEN c.actor_id ELSE q.sender END,
    session_id=CASE WHEN c.restore_original THEN c.session_id ELSE q.session_id END
FROM conflicts c WHERE q.project_id=c.project_id AND q.delivery_id=c.delivery_id;

-- 148's poller could rotate both IDs without archiving the original reservation.
-- A route-wide diagnostic overwrote the reason even on rows already in backoff.
-- Fresh waiting rows have no retry deadline and need no reconciliation.
WITH diagnosed AS (
  SELECT q.project_id,q.delivery_id,q.task_id,q.target,q.recipient,q.message_id,d.task_revision_id
  FROM delivery_acceptance_queue q JOIN delivery d USING (project_id,delivery_id)
  WHERE q.state='waiting' AND q.retry_after IS NOT NULL AND q.last_reason='SENDER_IDENTITY_UNAVAILABLE'
), possible_posts AS (
  -- The old queue no longer identifies a sender or operation. Keep ambiguity:
  -- neither the latest receipt nor a receipt with a nearby timestamp proves identity.
  SELECT p.project_id,j.*,count(*) OVER (PARTITION BY p.project_id) AS candidates
  FROM (SELECT DISTINCT project_id FROM diagnosed) p
  CROSS JOIN LATERAL (
    SELECT operation_id,actor_id,command_hash,result FROM operation_journal
    WHERE project_id=p.project_id AND command_type='session.message.post' AND result->>'status'='rejected'
    LIMIT 2
  ) j
), verified_refusals AS (
  SELECT d.project_id,d.delivery_id FROM diagnosed d
  JOIN automatic_acceptance_reservation_outcome current_write USING (project_id,delivery_id)
  JOIN possible_posts j USING (project_id)
  JOIN runtime_session s ON s.project_id=d.project_id
  WHERE current_write.outcome='unwritten' AND j.candidates=1 AND d.target='named_agent' AND j.result->>'operationId'=j.operation_id::text
    AND j.result->>'code'<>'OPERATION_REUSED'
    AND j.command_hash=acceptance_direct_post_hash(j.actor_id,d.project_id,d.task_id,d.task_revision_id,
      d.delivery_id,d.recipient,s.session_id,j.operation_id,d.message_id)
)
UPDATE delivery_acceptance_queue q
SET state='reconciliation_required', version=q.version+1,
    reservation_before_reconciliation=to_jsonb(q) - 'reservation_before_reconciliation'
WHERE q.state='waiting' AND (q.last_reason='OPERATION_REUSED' OR EXISTS (
  SELECT 1 FROM diagnosed d WHERE d.project_id=q.project_id AND d.delivery_id=q.delivery_id
  AND NOT EXISTS (SELECT 1 FROM verified_refusals v WHERE v.project_id=d.project_id AND v.delivery_id=d.delivery_id)
));

-- In a live reservation a rejection proves absence of a write only for the exact rejected command.
ALTER VIEW automatic_acceptance_reservation_outcome RENAME TO automatic_acceptance_write_evidence;
CREATE VIEW automatic_acceptance_reservation_outcome AS
SELECT q.project_id,q.delivery_id,CASE
  WHEN q.state='reconciliation_required' THEN 'conflict'
  WHEN e.outcome='unwritten' AND j.operation_id IS NOT NULL AND (j.result->>'code'='OPERATION_REUSED' OR q.target IS DISTINCT FROM 'named_agent'
    OR j.command_hash IS DISTINCT FROM acceptance_direct_post_hash(q.sender,q.project_id,q.task_id,d.task_revision_id,
      q.delivery_id,q.recipient,q.session_id,q.message_operation_id,q.message_id)) THEN 'conflict'
  ELSE e.outcome END AS outcome
FROM delivery_acceptance_queue q
JOIN delivery d USING(project_id,delivery_id)
JOIN automatic_acceptance_write_evidence e USING(project_id,delivery_id)
LEFT JOIN operation_journal j ON j.project_id=q.project_id AND j.operation_id=q.message_operation_id;
