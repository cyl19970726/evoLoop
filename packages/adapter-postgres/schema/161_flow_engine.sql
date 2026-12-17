-- Flow engine (kind: Flow, version 1). A Task registered without its own acceptance pins the Flow revision that
-- claims its kind; a technically passed Delivery of a pinned Task queues one item per check step, each routed to a
-- team member's Session, through the same queue, reservation and receipt reconciliation as automatic acceptance.
-- Rows that existed before, and every Task without a pin, keep check_id '' and behave exactly as before.

-- 1. The pin travels with the acceptance policy of a Task revision.
ALTER TABLE task_proposal ADD COLUMN flow_name text, ADD COLUMN flow_version integer,
  ADD CONSTRAINT task_proposal_flow_pin CHECK ((flow_name IS NULL) = (flow_version IS NULL)),
  ADD CONSTRAINT task_proposal_flow_revision FOREIGN KEY (project_id, flow_name, flow_version)
    REFERENCES flow_revision(project_id, name, version);

-- 2. One queue item per Delivery and check step. '' is the declared consumer of a Task without a pin.
-- The two foreign keys onto the queue's old key have generated (and for one, truncated) names.
DO $$ DECLARE fk record; BEGIN
  FOR fk IN SELECT conrelid::regclass AS tbl, conname FROM pg_constraint
    WHERE confrelid='delivery_acceptance_queue'::regclass AND contype='f' LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', fk.tbl, fk.conname);
  END LOOP;
END $$;
ALTER TABLE delivery_acceptance_retired_reservation DROP CONSTRAINT delivery_acceptance_retired_reservation_pkey;
ALTER TABLE delivery_acceptance_queue ADD COLUMN check_id text NOT NULL DEFAULT '',
  DROP CONSTRAINT delivery_acceptance_queue_pkey, ADD PRIMARY KEY (project_id, delivery_id, check_id);
ALTER TABLE delivery_acceptance_change ADD COLUMN check_id text NOT NULL DEFAULT '',
  ADD FOREIGN KEY (project_id, delivery_id, check_id) REFERENCES delivery_acceptance_queue(project_id, delivery_id, check_id);
ALTER TABLE delivery_acceptance_retired_reservation ADD COLUMN check_id text NOT NULL DEFAULT '',
  ADD PRIMARY KEY (project_id, delivery_id, check_id),
  ADD FOREIGN KEY (project_id, delivery_id, check_id) REFERENCES delivery_acceptance_queue(project_id, delivery_id, check_id);
CREATE INDEX delivery_acceptance_flow_checks ON delivery_acceptance_queue(project_id, task_id, check_id) WHERE check_id <> '';

-- 3. The shared views gain the check step. A check item is settled by its own recipient's independent agent use or
-- failure; the declared-consumer row keeps its original rule.
CREATE OR REPLACE VIEW automatic_acceptance_source AS
SELECT q.project_id,q.delivery_id,q.message_id,
  (t.state IN ('done','cancelled') OR t.current_revision_id <> d.task_revision_id OR d.technical_result <> 'passed'
   OR d.submitted_by_actor_id IS NULL OR d.submitted_by_actor_id=q.recipient
   OR (d.run_id IS NOT NULL AND (author.state IS DISTINCT FROM 'completed'
       OR author.version IS DISTINCT FROM d.source_run_version OR author.task_id IS DISTINCT FROM d.task_id))
   OR EXISTS (SELECT 1 FROM delivery later WHERE later.project_id=d.project_id AND later.task_id=d.task_id
      AND (later.created_at,later.delivery_id)>(d.created_at,d.delivery_id))
   OR COALESCE((SELECT o.result IN ('used','failed') FROM consumer_observation o
      WHERE o.project_id=d.project_id AND o.delivery_id=d.delivery_id AND o.observer=q.recipient
        AND o.actor_id=o.observer AND o.observer_kind='agent'
        AND (q.check_id<>'' OR (policy.acceptance_mode='independent_agent' AND policy.consumer=q.recipient))
        AND o.actor_id<>d.submitted_by_actor_id
      ORDER BY o.created_at DESC,o.sequence DESC LIMIT 1),false)) AS obsolete,
  (COALESCE(policy.acceptance_precondition,'none')='none' OR EXISTS (
     SELECT 1 FROM task_acceptance_precondition_mark m WHERE m.project_id=d.project_id AND m.delivery_id=d.delivery_id
     AND NOT EXISTS (SELECT 1 FROM task_acceptance_precondition_mark_void v WHERE v.project_id=m.project_id AND v.mark_id=m.mark_id))) AS ready,
  q.check_id
FROM delivery_acceptance_queue q JOIN delivery d USING(project_id,delivery_id,task_id)
JOIN task t USING(project_id,task_id)
JOIN task_revision dr ON dr.project_id=d.project_id AND dr.revision_id=d.task_revision_id AND dr.task_id=d.task_id
LEFT JOIN runtime_run author ON author.project_id=d.project_id AND author.run_id=d.run_id
LEFT JOIN LATERAL (SELECT p.acceptance_precondition,p.acceptance_mode,p.consumer FROM task_proposal p JOIN task_revision r
  ON r.project_id=p.project_id AND r.task_id=p.task_id AND r.revision_id=p.task_revision_id
  WHERE p.project_id=d.project_id AND p.task_id=d.task_id AND r.version<=dr.version
  ORDER BY r.version DESC LIMIT 1) policy ON true;

CREATE OR REPLACE VIEW automatic_acceptance_message_source AS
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
        AND a.sender_actor_id=q.sender AND a.session_id=q.session_id AND a.state IN ('pending','linked'))),false) AS confirmed,
  q.check_id
FROM delivery_acceptance_queue q JOIN delivery d USING(project_id,delivery_id,task_id)
JOIN automatic_acceptance_source s ON s.project_id=q.project_id AND s.delivery_id=q.delivery_id AND s.check_id=q.check_id
JOIN session_message m ON m.project_id=q.project_id AND (m.operation_id=q.message_operation_id OR m.message_id=q.message_id)
LEFT JOIN operation_journal j ON j.project_id=q.project_id AND j.operation_id=q.message_operation_id
LEFT JOIN task_acceptance_relay a ON a.project_id=q.project_id AND a.relay_id=q.relay_id;

CREATE OR REPLACE VIEW automatic_acceptance_write_evidence AS
SELECT q.project_id, q.delivery_id, CASE
    WHEN EXISTS (SELECT 1 FROM automatic_acceptance_message_source s WHERE s.project_id=q.project_id
      AND s.delivery_id=q.delivery_id AND s.check_id=q.check_id AND s.confirmed) THEN 'committed'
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
    ELSE 'unwritten' END AS outcome, q.check_id FROM delivery_acceptance_queue q;

CREATE OR REPLACE VIEW automatic_acceptance_reservation_outcome AS
SELECT q.project_id,q.delivery_id,CASE
  WHEN q.state='reconciliation_required' THEN 'conflict'
  WHEN e.outcome='unwritten' AND j.operation_id IS NOT NULL AND (j.result->>'code'='OPERATION_REUSED' OR q.target IS DISTINCT FROM 'named_agent'
    OR j.command_hash IS DISTINCT FROM acceptance_direct_post_hash(q.sender,q.project_id,q.task_id,d.task_revision_id,
      q.delivery_id,q.recipient,q.session_id,q.message_operation_id,q.message_id)) THEN 'conflict'
  ELSE e.outcome END AS outcome, q.check_id
FROM delivery_acceptance_queue q
JOIN delivery d USING(project_id,delivery_id)
JOIN automatic_acceptance_write_evidence e ON e.project_id=q.project_id AND e.delivery_id=q.delivery_id AND e.check_id=q.check_id
LEFT JOIN operation_journal j ON j.project_id=q.project_id AND j.operation_id=q.message_operation_id;

-- 4. Pick one member for one check step. Order: the same step's recipient on an earlier Delivery of this Task (a
-- rework returns to the checker who saw it), the preferred actor (the consumer filled in when the Task was
-- registered), a ready Session with an open recovery gate, the fewest waiting or reserved items, the order written.
-- Never the author while anyone else is listed. With no listed member bound in the current team, the first name in
-- the team revision the Flow was checked against keeps the item visible until someone fixes the team.
CREATE FUNCTION flow_pick_member(p_project uuid, p_task uuid, p_check text, p_names text[], p_preferred text,
  p_author text, p_team_version integer) RETURNS text LANGUAGE sql STABLE AS $$
  WITH team AS (
    SELECT spec FROM team_revision WHERE project_id=p_project AND spec IS NOT NULL ORDER BY version DESC LIMIT 1
  ), listed AS (
    SELECT n.name, n.ord, m->>'actorId' AS actor, (m->>'sessionId')::uuid AS session_id
    FROM unnest(p_names) WITH ORDINALITY AS n(name, ord)
    JOIN team ON true CROSS JOIN LATERAL jsonb_array_elements(team.spec->'members') m
    WHERE m->>'name'=n.name AND m->>'sessionId' IS NOT NULL
  ), previous AS (
    SELECT q.recipient FROM delivery_acceptance_queue q WHERE q.project_id=p_project AND q.task_id=p_task AND q.check_id=p_check
    ORDER BY q.enqueued_at DESC, q.position DESC LIMIT 1
  ), picked AS (
    SELECT l.actor FROM listed l
    LEFT JOIN runtime_session s ON s.project_id=p_project AND s.session_id=l.session_id
    LEFT JOIN session_recovery_gate g ON g.project_id=p_project AND g.session_id=l.session_id
    ORDER BY (l.actor IS NOT DISTINCT FROM p_author),
      COALESCE(l.actor=(SELECT recipient FROM previous),false) DESC,
      COALESCE(l.actor=p_preferred,false) DESC,
      COALESCE(s.state='ready',false) DESC,
      COALESCE(g.phase,'open')='open' DESC,
      (SELECT count(*) FROM delivery_acceptance_queue w WHERE w.project_id=p_project AND w.recipient=l.actor
         AND w.state IN ('waiting','reserved')),
      l.ord
    LIMIT 1
  )
  SELECT COALESCE((SELECT actor FROM picked), (
    SELECT m->>'actorId' FROM team_revision t CROSS JOIN LATERAL jsonb_array_elements(t.spec->'members') m
    WHERE t.project_id=p_project AND t.version=p_team_version AND m->>'name'=p_names[1]))
$$;

-- 5. Delivery registration. A Task without a pin queues its declared consumer exactly as before; a pinned Task
-- queues one item per check step of the pinned Flow revision, sent directly to the picked member's Session.
CREATE OR REPLACE FUNCTION enqueue_delivery_acceptance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p task_proposal%ROWTYPE;
  flow flow_revision%ROWTYPE;
  step jsonb;
  first_required text;
  recipient text;
BEGIN
  IF NEW.technical_result IS DISTINCT FROM 'passed' THEN RETURN NEW; END IF;
  SELECT pr.* INTO p FROM task_proposal pr JOIN task_revision r ON r.project_id=pr.project_id AND r.task_id=pr.task_id AND r.revision_id=pr.task_revision_id
    WHERE pr.project_id=NEW.project_id AND pr.task_id=NEW.task_id AND r.version <= (SELECT version FROM task_revision
      WHERE project_id=NEW.project_id AND task_id=NEW.task_id AND revision_id=NEW.task_revision_id)
    ORDER BY r.version DESC LIMIT 1;
  IF NOT FOUND OR p.acceptance_mode IS DISTINCT FROM 'independent_agent' OR NOT p.use_required
     OR p.acceptance_purpose IS NOT DISTINCT FROM 'opinion' THEN RETURN NEW; END IF;
  IF p.flow_name IS NULL THEN
    INSERT INTO delivery_acceptance_queue(project_id,delivery_id,task_id,recipient,target,enqueued_at)
      VALUES (NEW.project_id,NEW.delivery_id,NEW.task_id,p.consumer,p.acceptance_target,NEW.created_at);
    RETURN NEW;
  END IF;
  SELECT * INTO flow FROM flow_revision WHERE project_id=NEW.project_id AND name=p.flow_name AND version=p.flow_version;
  SELECT s->>'id' INTO first_required FROM jsonb_array_elements(flow.spec->'checks') s
    WHERE COALESCE((s->>'required')::boolean,true) LIMIT 1;
  FOR step IN SELECT * FROM jsonb_array_elements(flow.spec->'checks') LOOP
    recipient := flow_pick_member(NEW.project_id, NEW.task_id, step->>'id',
      ARRAY(SELECT jsonb_array_elements_text(step->'to')),
      CASE WHEN step->>'id'=first_required THEN NULLIF(p.consumer,'') END,
      COALESCE(NEW.submitted_by_actor_id,NEW.actor_id), flow.team_version);
    IF recipient IS NOT NULL THEN
      INSERT INTO delivery_acceptance_queue(project_id,delivery_id,task_id,check_id,recipient,target,enqueued_at)
        VALUES (NEW.project_id,NEW.delivery_id,NEW.task_id,step->>'id',recipient,'named_agent',NEW.created_at);
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

-- 6. A check item that has waited longer than the Flow's escalate.notStarted without its message being taken up and
-- without its recipient's observation is an immediate Leader notice. One notice per item (its stable message id).
ALTER TABLE leader_result_notice DROP CONSTRAINT leader_result_notice_kind_check;
ALTER TABLE leader_result_notice ADD CONSTRAINT leader_result_notice_kind_check CHECK (kind IN
  ('task_todo','delivery','observation','observation_used','observation_failed','task_question','task_blocker',
   'run_without_submission','run_submission_blocked','task_attention','acceptance_blocked',
   'line_entry_suspended','line_confirmation_returned','direct_dispatch_blocked','direct_circuit_open','schedule_skips_escalated',
   'session_repeated_failure','check_not_started'));
DROP INDEX leader_result_notice_level_idx;
ALTER TABLE leader_result_notice DROP COLUMN level;
ALTER TABLE leader_result_notice ADD COLUMN level text GENERATED ALWAYS AS (CASE WHEN kind IN
  ('acceptance_blocked','run_submission_blocked','run_without_submission','task_question','task_blocker','observation_failed','line_entry_suspended',
   'direct_dispatch_blocked','direct_circuit_open','session_repeated_failure','check_not_started')
  THEN 'immediate' ELSE 'digest' END) STORED;
CREATE INDEX leader_result_notice_level_idx ON leader_result_notice(project_id,level,occurred_at);

CREATE FUNCTION flow_duration(p text) RETURNS interval LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN right(p,1)='h' THEN make_interval(hours => left(p,-1)::int) ELSE make_interval(mins => left(p,-1)::int) END
$$;

CREATE VIEW flow_check_not_started AS
SELECT q.project_id, q.delivery_id, q.check_id, q.task_id, d.task_revision_id, q.recipient, q.session_id, q.message_id,
  q.enqueued_at + flow_duration(f.spec->'escalate'->>'notStarted') AS due_at
FROM delivery_acceptance_queue q
JOIN delivery d USING(project_id,delivery_id,task_id)
JOIN automatic_acceptance_source s ON s.project_id=q.project_id AND s.delivery_id=q.delivery_id AND s.check_id=q.check_id
JOIN task_revision dr ON dr.project_id=d.project_id AND dr.task_id=d.task_id AND dr.revision_id=d.task_revision_id
JOIN LATERAL (SELECT p.flow_name,p.flow_version FROM task_proposal p JOIN task_revision r
  ON r.project_id=p.project_id AND r.task_id=p.task_id AND r.revision_id=p.task_revision_id
  WHERE p.project_id=d.project_id AND p.task_id=d.task_id AND r.version<=dr.version
  ORDER BY r.version DESC LIMIT 1) pin ON true
JOIN flow_revision f ON f.project_id=q.project_id AND f.name=pin.flow_name AND f.version=pin.flow_version
WHERE q.check_id<>'' AND q.state IN ('waiting','reserved','sent') AND NOT s.obsolete
  AND f.spec->'escalate'->>'notStarted' IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM session_message_processing x WHERE x.project_id=q.project_id AND x.message_id=q.message_id)
  AND NOT EXISTS (SELECT 1 FROM consumer_observation o WHERE o.project_id=q.project_id AND o.delivery_id=q.delivery_id
    AND o.observer=q.recipient);

CREATE FUNCTION escalate_flow_checks(p_now timestamptz) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer := 0; item record;
BEGIN
  FOR item IN SELECT * FROM flow_check_not_started WHERE due_at <= p_now
    AND NOT EXISTS (SELECT 1 FROM leader_result_notice l WHERE l.project_id=flow_check_not_started.project_id
      AND l.kind='check_not_started' AND l.source_event_id=flow_check_not_started.message_id) LOOP
    PERFORM enqueue_leader_result_notice(item.project_id,'check_not_started',item.message_id,item.task_id,item.task_revision_id,
      item.session_id,item.recipient,'flow-check:'||item.delivery_id||':'||item.check_id,item.due_at);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
