CREATE OR REPLACE FUNCTION enqueue_delivery_acceptance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO delivery_acceptance_queue(project_id,delivery_id,task_id,recipient,target,enqueued_at)
  SELECT NEW.project_id,NEW.delivery_id,NEW.task_id,p.consumer,p.acceptance_target,NEW.created_at
  FROM (SELECT p.* FROM task_proposal p JOIN task_revision r ON r.project_id=p.project_id AND r.task_id=p.task_id AND r.revision_id=p.task_revision_id
    WHERE p.project_id=NEW.project_id AND p.task_id=NEW.task_id AND r.version <= (SELECT version FROM task_revision WHERE project_id=NEW.project_id AND task_id=NEW.task_id AND revision_id=NEW.task_revision_id)
    ORDER BY r.version DESC LIMIT 1) p
  WHERE NEW.technical_result='passed' AND p.acceptance_mode='independent_agent' AND p.use_required AND p.acceptance_purpose IS DISTINCT FROM 'opinion';
  RETURN NEW;
END $$;

-- Shared by dispatch preflight and the final, project-locked processing claim.
CREATE VIEW automatic_acceptance_source AS
SELECT q.project_id,q.delivery_id,q.message_id,
  (t.state IN ('done','cancelled') OR t.current_revision_id <> d.task_revision_id OR d.technical_result <> 'passed'
   OR d.submitted_by_actor_id IS NULL OR d.submitted_by_actor_id=q.recipient
   OR (d.run_id IS NOT NULL AND (author.state IS DISTINCT FROM 'completed'
       OR author.version IS DISTINCT FROM d.source_run_version OR author.task_id IS DISTINCT FROM d.task_id))
   OR EXISTS (SELECT 1 FROM delivery later WHERE later.project_id=d.project_id AND later.task_id=d.task_id
      AND (later.created_at,later.delivery_id)>(d.created_at,d.delivery_id))
   OR COALESCE((SELECT o.result IN ('used','failed') FROM consumer_observation o
      WHERE o.project_id=d.project_id AND o.delivery_id=d.delivery_id AND o.observer=q.recipient
      ORDER BY o.created_at DESC,o.sequence DESC LIMIT 1),false)) AS obsolete,
  (COALESCE(policy.acceptance_precondition,'none')='none' OR EXISTS (
     SELECT 1 FROM task_acceptance_precondition_mark m WHERE m.project_id=d.project_id AND m.delivery_id=d.delivery_id
     AND NOT EXISTS (SELECT 1 FROM task_acceptance_precondition_mark_void v WHERE v.project_id=m.project_id AND v.mark_id=m.mark_id))) AS ready
FROM delivery_acceptance_queue q JOIN delivery d USING(project_id,delivery_id,task_id)
JOIN task t USING(project_id,task_id)
JOIN task_revision dr ON dr.project_id=d.project_id AND dr.revision_id=d.task_revision_id AND dr.task_id=d.task_id
LEFT JOIN runtime_run author ON author.project_id=d.project_id AND author.run_id=d.run_id
LEFT JOIN LATERAL (SELECT p.acceptance_precondition FROM task_proposal p JOIN task_revision r
  ON r.project_id=p.project_id AND r.task_id=p.task_id AND r.revision_id=p.task_revision_id
  WHERE p.project_id=d.project_id AND p.task_id=d.task_id AND r.version<=dr.version
  ORDER BY r.version DESC LIMIT 1) policy ON true;

-- Keep the stable message and relay IDs across reservation generations. Even a delayed
-- old writer must present the current operation and sender at its actual insert.
CREATE FUNCTION guard_automatic_acceptance_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q delivery_acceptance_queue%ROWTYPE;
BEGIN
  SELECT * INTO q FROM delivery_acceptance_queue WHERE project_id=NEW.project_id AND message_id=NEW.message_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF q.state NOT IN ('reserved','sent') OR NEW.sender_actor_id IS DISTINCT FROM q.sender
    OR NEW.session_id IS DISTINCT FROM q.session_id THEN
    RAISE EXCEPTION 'acceptance reservation changed' USING ERRCODE='23514';
  END IF;
  IF TG_TABLE_NAME='task_acceptance_relay' THEN
    IF NEW.operation_id<>q.operation_id OR NEW.relay_id<>q.relay_id OR NEW.message_operation_id<>q.message_operation_id THEN
      RAISE EXCEPTION 'acceptance relay operation changed' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.operation_id<>q.message_operation_id THEN
    RAISE EXCEPTION 'acceptance message operation changed' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER automatic_acceptance_message_write BEFORE INSERT ON session_message
FOR EACH ROW EXECUTE FUNCTION guard_automatic_acceptance_write();
CREATE TRIGGER automatic_acceptance_relay_write BEFORE INSERT ON task_acceptance_relay
FOR EACH ROW EXECUTE FUNCTION guard_automatic_acceptance_write();

CREATE FUNCTION guard_automatic_acceptance_start() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM delivery_acceptance_queue q JOIN automatic_acceptance_source s USING(project_id,delivery_id)
    WHERE q.project_id=NEW.project_id AND q.message_id=NEW.message_id AND
    (s.obsolete OR NOT s.ready OR q.state NOT IN ('reserved','sent') OR NEW.session_id<>q.session_id OR NEW.receiver_actor_id<>q.recipient)) THEN
    RAISE EXCEPTION 'automatic acceptance source changed before claim' USING ERRCODE='23514',CONSTRAINT='acceptance_source_current';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER automatic_acceptance_start BEFORE INSERT ON session_message_processing
FOR EACH ROW EXECUTE FUNCTION guard_automatic_acceptance_start();

-- Reservation time precedes the native start. Keep historical facts unchanged
-- when the original positive acknowledgement time was never recorded.
ALTER TABLE session_message_processing ADD COLUMN native_start_observed_at timestamptz;
