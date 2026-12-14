CREATE OR REPLACE VIEW automatic_acceptance_source AS
SELECT q.project_id,q.delivery_id,q.message_id,
  (t.state IN ('done','cancelled') OR t.current_revision_id <> d.task_revision_id OR d.technical_result <> 'passed'
   OR d.submitted_by_actor_id IS NULL OR d.submitted_by_actor_id=q.recipient
   OR (d.run_id IS NOT NULL AND (author.state IS DISTINCT FROM 'completed'
       OR author.version IS DISTINCT FROM d.source_run_version OR author.task_id IS DISTINCT FROM d.task_id))
   OR EXISTS (SELECT 1 FROM delivery later WHERE later.project_id=d.project_id AND later.task_id=d.task_id
      AND (later.created_at,later.delivery_id)>(d.created_at,d.delivery_id))
   OR COALESCE((SELECT o.result IN ('used','failed') FROM consumer_observation o
      WHERE o.project_id=d.project_id AND o.delivery_id=d.delivery_id AND o.observer=policy.consumer
        AND o.actor_id=o.observer AND o.observer_kind='agent'
        AND policy.acceptance_mode='independent_agent' AND policy.consumer=q.recipient
        AND o.actor_id<>d.submitted_by_actor_id
      ORDER BY o.created_at DESC,o.sequence DESC LIMIT 1),false)) AS obsolete,
  (COALESCE(policy.acceptance_precondition,'none')='none' OR EXISTS (
     SELECT 1 FROM task_acceptance_precondition_mark m WHERE m.project_id=d.project_id AND m.delivery_id=d.delivery_id
     AND NOT EXISTS (SELECT 1 FROM task_acceptance_precondition_mark_void v WHERE v.project_id=m.project_id AND v.mark_id=m.mark_id))) AS ready
FROM delivery_acceptance_queue q JOIN delivery d USING(project_id,delivery_id,task_id)
JOIN task t USING(project_id,task_id)
JOIN task_revision dr ON dr.project_id=d.project_id AND dr.revision_id=d.task_revision_id AND dr.task_id=d.task_id
LEFT JOIN runtime_run author ON author.project_id=d.project_id AND author.run_id=d.run_id
LEFT JOIN LATERAL (SELECT p.acceptance_precondition,p.acceptance_mode,p.consumer FROM task_proposal p JOIN task_revision r
  ON r.project_id=p.project_id AND r.task_id=p.task_id AND r.revision_id=p.task_revision_id
  WHERE p.project_id=d.project_id AND p.task_id=d.task_id AND r.version<=dr.version
  ORDER BY r.version DESC LIMIT 1) policy ON true;

-- Keep the reservation for audit. Identify a posted message by the original operation
-- even while its relay is still reconciling the actual ID from the journal.
CREATE UNIQUE INDEX delivery_acceptance_message_operation
  ON delivery_acceptance_queue(project_id,message_operation_id);

CREATE VIEW automatic_acceptance_message_source AS
SELECT q.project_id,q.delivery_id,m.message_id,q.task_id,d.task_revision_id,
  q.sender,q.recipient,q.session_id,s.obsolete,s.ready,
  COALESCE(q.state IN ('reserved','sent') AND m.operation_id=q.message_operation_id
    AND m.sender_actor_id=q.sender AND m.target_kind='owned' AND m.session_id=q.session_id
    AND m.context_task_id=q.task_id AND m.context_task_revision_id=d.task_revision_id
    AND j.command_type='session.message.post' AND j.actor_id=q.sender
    AND j.result->>'status'='applied' AND j.result->>'entityId'=m.message_id::text
    AND ((q.target='named_agent' AND m.message_id=q.message_id)
      OR (a.operation_id=q.operation_id AND a.message_operation_id=q.message_operation_id
        AND a.delivery_id=q.delivery_id AND a.task_id=q.task_id AND a.task_revision_id=d.task_revision_id
        AND a.message_id=m.message_id AND a.recipient_actor_id=q.recipient
        AND a.sender_actor_id=q.sender AND a.session_id=q.session_id AND a.state IN ('pending','linked'))),false) AS confirmed
FROM delivery_acceptance_queue q JOIN delivery d USING(project_id,delivery_id,task_id)
JOIN automatic_acceptance_source s USING(project_id,delivery_id)
JOIN session_message m ON m.project_id=q.project_id AND (m.operation_id=q.message_operation_id OR m.message_id=q.message_id)
LEFT JOIN operation_journal j ON j.project_id=q.project_id AND j.operation_id=q.message_operation_id
LEFT JOIN task_acceptance_relay a ON a.project_id=q.project_id AND a.relay_id=q.relay_id;

CREATE OR REPLACE FUNCTION guard_automatic_acceptance_start() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM automatic_acceptance_message_source s
    WHERE s.project_id=NEW.project_id AND s.message_id=NEW.message_id
      AND (NOT s.confirmed OR s.obsolete OR NOT s.ready OR NEW.session_id IS DISTINCT FROM s.session_id
           OR NEW.receiver_actor_id IS DISTINCT FROM s.recipient)) THEN
    RAISE EXCEPTION 'automatic acceptance source changed before claim' USING ERRCODE='23514',CONSTRAINT='acceptance_source_current';
  END IF;
  RETURN NEW;
END $$;

-- Use the same durable evidence at upgrade and on the next worker poll.
-- Claims and read receipts reference an immutable session_message.
CREATE VIEW automatic_acceptance_reservation_outcome AS
SELECT q.project_id, q.delivery_id, CASE
    WHEN EXISTS (SELECT 1 FROM automatic_acceptance_message_source s WHERE s.project_id=q.project_id
      AND s.delivery_id=q.delivery_id AND s.confirmed) THEN 'committed'
    WHEN EXISTS (SELECT 1 FROM task_acceptance_relay a WHERE a.project_id=q.project_id AND a.relay_id=q.relay_id
      AND a.operation_id=q.operation_id AND a.delivery_id=q.delivery_id AND a.message_operation_id=q.message_operation_id
      AND a.session_id=q.session_id AND a.sender_actor_id=q.sender AND a.recipient_actor_id=q.recipient)
      AND NOT EXISTS (SELECT 1 FROM operation_journal j WHERE j.project_id=q.project_id AND j.operation_id=q.message_operation_id)
      AND NOT EXISTS (SELECT 1 FROM session_message m WHERE m.project_id=q.project_id
        AND (m.message_id=q.message_id OR m.operation_id=q.message_operation_id)) THEN 'committed'
    WHEN EXISTS (SELECT 1 FROM operation_journal j WHERE j.project_id=q.project_id AND j.operation_id=q.operation_id)
      OR EXISTS (SELECT 1 FROM operation_journal j WHERE j.project_id=q.project_id AND j.operation_id=q.message_operation_id
      AND (q.session_id IS NULL OR j.actor_id IS DISTINCT FROM q.sender OR j.command_type<>'session.message.post'
        OR j.result->>'operationId' IS DISTINCT FROM q.message_operation_id::text
        OR j.result->>'status' IS DISTINCT FROM 'rejected'))
      OR EXISTS (SELECT 1 FROM session_message m WHERE m.project_id=q.project_id AND
        (m.message_id=q.message_id OR m.operation_id=q.message_operation_id))
      OR EXISTS (SELECT 1 FROM task_acceptance_relay a WHERE a.project_id=q.project_id AND
        (a.relay_id=q.relay_id OR a.operation_id=q.operation_id OR a.message_operation_id=q.message_operation_id OR a.message_id=q.message_id)) THEN 'unknown'
    ELSE 'unwritten' END AS outcome FROM delivery_acceptance_queue q;

-- A rejected message operation remains bound to its original sender in the journal.
-- Keep the reservation that produced it before assigning the recovered item fresh operation IDs.
CREATE TABLE delivery_acceptance_retired_reservation (
  project_id uuid NOT NULL, delivery_id uuid NOT NULL, session_id uuid NOT NULL,
  operation_id uuid NOT NULL, message_operation_id uuid NOT NULL, message_id uuid NOT NULL,
  PRIMARY KEY (project_id, delivery_id),
  FOREIGN KEY (project_id, delivery_id) REFERENCES delivery_acceptance_queue(project_id, delivery_id),
  FOREIGN KEY (project_id, message_operation_id) REFERENCES operation_journal(project_id, operation_id)
);

-- Only 146's observation-based retirements can be revived. An original write
-- with unresolved or committed evidence stays reserved for reconciliation.
WITH retired AS (
  SELECT q.project_id,q.delivery_id,q.session_id,q.operation_id,q.message_operation_id,q.message_id,
    r.outcome='unwritten' AS unwritten, j.created_at AS receipt_at
  FROM delivery_acceptance_queue q
  JOIN automatic_acceptance_source s USING(project_id,delivery_id)
  JOIN automatic_acceptance_reservation_outcome r USING(project_id,delivery_id)
  LEFT JOIN operation_journal j ON j.project_id=q.project_id AND j.operation_id=q.message_operation_id
  WHERE q.state='superseded' AND q.last_reason='已处理或交付已变更' AND NOT s.obsolete
    AND EXISTS (SELECT 1 FROM consumer_observation o
      WHERE o.project_id=q.project_id AND o.delivery_id=q.delivery_id AND o.observer=q.recipient
        AND o.result IN ('used','failed') AND (o.actor_id<>o.observer OR o.observer_kind<>'agent'))
), rejected AS (
  INSERT INTO delivery_acceptance_retired_reservation
    (project_id,delivery_id,session_id,operation_id,message_operation_id,message_id)
  SELECT project_id,delivery_id,session_id,operation_id,message_operation_id,message_id
  FROM retired WHERE unwritten AND receipt_at IS NOT NULL
  RETURNING project_id,delivery_id
)
UPDATE delivery_acceptance_queue q
SET state=CASE WHEN r.unwritten THEN 'waiting' ELSE 'reserved' END,
    session_id=CASE WHEN NOT r.unwritten THEN q.session_id END,
    sender=CASE WHEN NOT r.unwritten THEN q.sender END,
    task_version=CASE WHEN NOT r.unwritten THEN q.task_version END,
    operation_id=CASE WHEN rejected.delivery_id IS NULL THEN q.operation_id ELSE gen_random_uuid() END,
    message_operation_id=CASE WHEN rejected.delivery_id IS NULL THEN q.message_operation_id ELSE gen_random_uuid() END,
    retry_after=CASE WHEN rejected.delivery_id IS NULL THEN q.retry_after
      ELSE greatest(q.retry_after,r.receipt_at + interval '1 minute') END,
    last_reason=NULL,version=q.version+1
FROM retired r LEFT JOIN rejected USING(project_id,delivery_id)
WHERE q.project_id=r.project_id AND q.delivery_id=r.delivery_id;
