-- Flow escalation beyond "not started" (comm-change cases 反复打回同一条判据 and 来回不收敛). A Task pinned to a Flow
-- whose escalate block sets them gets one immediate Leader notice when
--   sameConditionFailed: N  - the same numbered acceptance condition, with the same wording, has failed in N observations
--                              of one Task (rework moves the Task to a new revision; a reworded condition counts afresh);
--   roundTrips: N           - N Deliveries of the Task have each been sent back (failed or notUsed) by a check recipient.
-- Both are decided in the observation's own transaction, once, when the count reaches N. "Beyond this Task" and "needs a
-- human" stay what they are today: a new Task and a decision request.

ALTER TABLE leader_result_notice DROP CONSTRAINT leader_result_notice_kind_check;
ALTER TABLE leader_result_notice ADD CONSTRAINT leader_result_notice_kind_check CHECK (kind IN
  ('task_todo','delivery','observation','observation_used','observation_failed','task_question','task_blocker',
   'run_without_submission','run_submission_blocked','task_attention','acceptance_blocked',
   'line_entry_suspended','line_confirmation_returned','direct_dispatch_blocked','direct_circuit_open','schedule_skips_escalated',
   'session_repeated_failure','check_not_started','condition_failed_repeatedly','rework_not_converging'));
DROP INDEX leader_result_notice_level_idx;
ALTER TABLE leader_result_notice DROP COLUMN level;
ALTER TABLE leader_result_notice ADD COLUMN level text GENERATED ALWAYS AS (CASE WHEN kind IN
  ('acceptance_blocked','run_submission_blocked','run_without_submission','task_question','task_blocker','observation_failed','line_entry_suspended',
   'direct_dispatch_blocked','direct_circuit_open','session_repeated_failure','check_not_started',
   'condition_failed_repeatedly','rework_not_converging')
  THEN 'immediate' ELSE 'digest' END) STORED;
CREATE INDEX leader_result_notice_level_idx ON leader_result_notice(project_id,level,occurred_at);

-- The Flow revision a Delivery's Task revision is pinned to (the latest proposal at or before that revision).
CREATE FUNCTION flow_of_delivery(p_project uuid, p_delivery uuid) RETURNS flow_revision LANGUAGE sql STABLE AS $$
  SELECT f.* FROM delivery d
  JOIN task_revision dr ON dr.project_id=d.project_id AND dr.task_id=d.task_id AND dr.revision_id=d.task_revision_id
  JOIN LATERAL (SELECT p.flow_name,p.flow_version FROM task_proposal p JOIN task_revision r
    ON r.project_id=p.project_id AND r.task_id=p.task_id AND r.revision_id=p.task_revision_id
    WHERE p.project_id=d.project_id AND p.task_id=d.task_id AND r.version<=dr.version
    ORDER BY r.version DESC LIMIT 1) pin ON true
  JOIN flow_revision f ON f.project_id=d.project_id AND f.name=pin.flow_name AND f.version=pin.flow_version
  WHERE d.project_id=p_project AND d.delivery_id=p_delivery
$$;

CREATE FUNCTION flow_escalate_from_observation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  f flow_revision%ROWTYPE;
  d delivery%ROWTYPE;
  same integer; trips integer; reached text; returned integer;
BEGIN
  IF NEW.result NOT IN ('failed','notUsed') THEN RETURN NEW; END IF;
  f := flow_of_delivery(NEW.project_id, NEW.delivery_id);
  IF f.name IS NULL OR f.spec IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO d FROM delivery WHERE project_id=NEW.project_id AND delivery_id=NEW.delivery_id;
  same := (f.spec->'escalate'->>'sameConditionFailed')::integer;
  trips := (f.spec->'escalate'->>'roundTrips')::integer;

  IF same IS NOT NULL AND NEW.condition_review IS NOT NULL THEN
    SELECT string_agg(c.number, ',' ORDER BY c.number::integer) INTO reached
    FROM (SELECT DISTINCT r->>'number' AS number, r->>'condition' AS condition FROM jsonb_array_elements(NEW.condition_review->'results') r
          WHERE r->>'result'='failed') c
    WHERE (SELECT count(*) FROM consumer_observation o CROSS JOIN LATERAL jsonb_array_elements(o.condition_review->'results') x
           WHERE o.project_id=NEW.project_id AND o.task_id=NEW.task_id AND o.result IN ('failed','notUsed')
             AND x->>'result'='failed' AND x->>'number'=c.number
             AND x->>'condition' IS NOT DISTINCT FROM c.condition) = same;
    IF reached IS NOT NULL THEN
      PERFORM enqueue_leader_result_notice(NEW.project_id,'condition_failed_repeatedly',NEW.observation_id,NEW.task_id,
        d.task_revision_id,NULL,NEW.observer,'flow-condition:'||NEW.task_id||':'||reached||' x'||same,NEW.created_at);
    END IF;
  END IF;

  -- A round trip is one Delivery sent back by a check recipient. Count it on the first return of each Delivery only.
  IF trips IS NOT NULL AND NOT EXISTS (SELECT 1 FROM consumer_observation o WHERE o.project_id=NEW.project_id
      AND o.delivery_id=NEW.delivery_id AND o.observation_id<>NEW.observation_id AND o.result IN ('failed','notUsed')
      AND EXISTS (SELECT 1 FROM delivery_acceptance_queue q WHERE q.project_id=o.project_id AND q.delivery_id=o.delivery_id
        AND q.check_id<>'' AND q.recipient=o.observer)) THEN
    SELECT count(DISTINCT o.delivery_id) INTO returned FROM consumer_observation o
    WHERE o.project_id=NEW.project_id AND o.task_id=NEW.task_id AND o.result IN ('failed','notUsed')
      AND EXISTS (SELECT 1 FROM delivery_acceptance_queue q WHERE q.project_id=o.project_id AND q.delivery_id=o.delivery_id
        AND q.check_id<>'' AND q.recipient=o.observer);
    IF returned = trips AND EXISTS (SELECT 1 FROM delivery_acceptance_queue q WHERE q.project_id=NEW.project_id
        AND q.delivery_id=NEW.delivery_id AND q.check_id<>'' AND q.recipient=NEW.observer) THEN
      PERFORM enqueue_leader_result_notice(NEW.project_id,'rework_not_converging',NEW.observation_id,NEW.task_id,
        d.task_revision_id,NULL,NEW.observer,'flow-rework:'||NEW.task_id||' x'||trips,NEW.created_at);
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER consumer_observation_flow_escalate AFTER INSERT ON consumer_observation
  FOR EACH ROW EXECUTE FUNCTION flow_escalate_from_observation();
