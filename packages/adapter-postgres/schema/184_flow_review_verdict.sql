-- Flow review steps (flow YAML round 2, gaps 2 and 5). A check step may say
--   when: nominated  - it exists only for a Task the Leader or requirements nominated for architecture review (181), or
--                      one a reviewer already gave a verdict on;
--   accept: verdict  - it is settled by the reviewer's named verdict on the Delivery's commit, not by plain use.
-- A verdict is one of 通过 / 要改 / 不通过 / 要使用者定 for one commit of one Task. It comes from either source:
--   * an observation on the Delivery carrying review_verdict (the commit is the Delivery's artifact_revision), recorded
--     by the reviewer directly on the reviewed Delivery, so no review Task has to be registered for it;
--   * the line the merge gate already reads in a reviewer's own sealed Delivery: `架构审核 <repo>#<n> <task> <commit> <结论>`.
-- Rule for a nominated Task: every technically passed Delivery whose commit has no verdict yet gets a review item; a
-- commit that already has one is not queued again. A nomination after the Delivery queues the item then. The
-- nomination message itself dispatches nothing.

-- 1. The verdict on an observation, and how it lines up with the result.
ALTER TABLE consumer_observation ADD COLUMN review_verdict text
  CHECK (review_verdict IN ('pass','changes','reject','owner')),
  ADD CONSTRAINT consumer_observation_verdict_result CHECK (review_verdict IS NULL
    OR (review_verdict='pass' AND result='used') OR (review_verdict IN ('changes','reject') AND result='failed')
    OR (review_verdict='owner' AND result='notUsed'));

-- 2. The identities a step's member names stand for in the current team (or the team the Flow revision was checked against).
CREATE FUNCTION flow_step_actors(p_project uuid, p_names text[], p_team_version integer) RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT COALESCE(array_agg(DISTINCT m->>'actorId'), '{}') FROM team_revision t CROSS JOIN LATERAL jsonb_array_elements(t.spec->'members') m
  WHERE t.project_id=p_project AND m->>'name'=ANY(p_names)
    AND t.version IN ((SELECT max(version) FROM team_revision WHERE project_id=p_project AND spec IS NOT NULL), p_team_version)
$$;

-- 3. Every verdict on one Task, from both sources, newest first. A tie puts a non-passing verdict first (conservative).
CREATE VIEW flow_review_verdicts AS
SELECT o.project_id, o.task_id, d.artifact_revision AS commit, o.actor_id AS reviewer, o.review_verdict AS verdict,
  o.created_at AS at, o.delivery_id, o.observation_id AS source_id, 'observation'::text AS source
FROM consumer_observation o JOIN delivery d ON d.project_id=o.project_id AND d.delivery_id=o.delivery_id
WHERE o.review_verdict IS NOT NULL AND o.actor_id=o.observer AND o.observer_kind='agent'
UNION ALL
SELECT d.project_id, (m)[2]::uuid, (m)[3], d.submitted_by_actor_id,
  CASE (m)[4] WHEN '通过' THEN 'pass' WHEN '要改' THEN 'changes' WHEN '不通过' THEN 'reject' ELSE 'owner' END,
  d.created_at, d.delivery_id, d.delivery_id, 'line'::text
FROM delivery d
JOIN ordinary_run_submission s ON s.project_id=d.project_id AND s.delivery_id=d.delivery_id AND s.state='sealed'
CROSS JOIN LATERAL regexp_matches(d.technical_evidence,
  '^架构审核 (\S+) ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}) ([0-9a-f]{40}) (通过|要改|要使用者定|不通过)$', 'gn') m
WHERE strpos(d.technical_evidence, '架构审核 ')>0 AND d.submitted_by_actor_id IS NOT NULL
  AND (d.technical_result='passed' OR (m)[4]<>'通过');  -- as the gate: 通过 counts only from a passed Delivery

-- The latest verdict by these reviewers on this commit of this Task, and the observation it was recorded in (null for a
-- gate line). No row: no verdict yet.
CREATE FUNCTION flow_latest_verdict(p_project uuid, p_task uuid, p_commit text, p_reviewers text[])
RETURNS TABLE(verdict text, observation_id uuid) LANGUAGE sql STABLE AS $$
  SELECT verdict, CASE WHEN source='observation' THEN source_id END FROM flow_review_verdicts
  WHERE project_id=p_project AND task_id=p_task AND commit=p_commit AND reviewer=ANY(p_reviewers)
  ORDER BY at DESC, (verdict='pass') LIMIT 1
$$;
CREATE FUNCTION flow_verdict(p_project uuid, p_task uuid, p_commit text, p_reviewers text[]) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT verdict FROM flow_latest_verdict(p_project, p_task, p_commit, p_reviewers)
$$;

-- Nominated: the Leader or requirements asked for architecture review of this Task, or these reviewers gave a verdict on it.
CREATE FUNCTION flow_task_nominated(p_project uuid, p_task uuid, p_reviewers text[]) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM session_message_review_nomination n WHERE n.project_id=p_project AND n.context_task_id=p_task)
    OR EXISTS (SELECT 1 FROM flow_review_verdicts v WHERE v.project_id=p_project AND v.task_id=p_task AND v.reviewer=ANY(p_reviewers))
$$;

-- Whether one step of a Flow revision applies to this Delivery now, and whether it still needs an item.
CREATE FUNCTION flow_step_wanted(f flow_revision, step jsonb, d delivery) RETURNS boolean LANGUAGE sql STABLE AS $$
  WITH a AS (SELECT array_remove(flow_step_actors(f.project_id, ARRAY(SELECT jsonb_array_elements_text(step->'to')), f.team_version),
    COALESCE(d.submitted_by_actor_id, d.actor_id)) AS actors)
  SELECT (step->>'when' IS DISTINCT FROM 'nominated' OR flow_task_nominated(d.project_id, d.task_id, a.actors))
     AND (step->>'accept' IS DISTINCT FROM 'verdict' OR flow_verdict(d.project_id, d.task_id, d.artifact_revision, a.actors) IS NULL)
  FROM a
$$;

-- The verdict a nominated step already has on this Delivery's commit (null: not nominated, or none yet).
CREATE FUNCTION flow_verdict_again(f flow_revision, step jsonb, d delivery) RETURNS text LANGUAGE sql STABLE AS $$
  WITH a AS (SELECT array_remove(flow_step_actors(f.project_id, ARRAY(SELECT jsonb_array_elements_text(step->'to')), f.team_version),
    COALESCE(d.submitted_by_actor_id, d.actor_id)) AS actors)
  SELECT CASE WHEN step->>'when' IS DISTINCT FROM 'nominated' OR flow_task_nominated(d.project_id, d.task_id, a.actors)
    THEN flow_verdict(d.project_id, d.task_id, d.artifact_revision, a.actors) END FROM a
$$;

-- 4. Queue one check item for one step of one Delivery (shared by the Delivery and nomination triggers).
CREATE FUNCTION flow_enqueue_step(f flow_revision, step jsonb, d delivery, p_preferred text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE seat record;
BEGIN
  SELECT * INTO seat FROM flow_pick_seat(d.project_id, d.task_id, step->>'id', ARRAY(SELECT jsonb_array_elements_text(step->'to')),
    p_preferred, COALESCE(d.submitted_by_actor_id,d.actor_id), f.team_version);
  IF seat.actor IS NOT NULL THEN
    INSERT INTO delivery_acceptance_queue(project_id,delivery_id,task_id,check_id,recipient,seat_session_id,target,enqueued_at)
      VALUES (d.project_id,d.delivery_id,d.task_id,step->>'id',seat.actor,seat.session_id,'named_agent',d.created_at)
      ON CONFLICT DO NOTHING;
  END IF;
END $$;

-- 5. Delivery registration as in 183, with steps that do not apply (yet) or whose commit already has a verdict skipped.
CREATE OR REPLACE FUNCTION enqueue_delivery_acceptance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p task_proposal%ROWTYPE;
  flow flow_revision%ROWTYPE;
  step jsonb;
  first_required text;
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
    IF flow_step_wanted(flow, step, NEW) THEN
      PERFORM flow_enqueue_step(flow, step, NEW, CASE WHEN step->>'id'=first_required THEN NULLIF(p.consumer,'') END);
    ELSIF step->>'accept'='verdict' AND flow_verdict_again(flow, step, NEW)='owner' THEN
      -- The same commit delivered again while it waits for 要使用者定: the Leader is told again (a 要改 / 不通过 commit
      -- goes back to the author from delivery.record, which reuses the verdict's observation for the rework).
      PERFORM enqueue_leader_result_notice(NEW.project_id,'review_needs_owner',NEW.delivery_id,NEW.task_id,
        NEW.task_revision_id,NULL,COALESCE(NEW.submitted_by_actor_id,NEW.actor_id),'flow-review-again:'||NEW.delivery_id,NEW.created_at);
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

-- 6. A nomination after the Delivery: the Task's current Delivery gets the nominated steps it does not have yet.
CREATE FUNCTION flow_enqueue_on_nomination() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  d delivery%ROWTYPE;
  f flow_revision%ROWTYPE;
  step jsonb;
BEGIN
  SELECT x.* INTO d FROM delivery x JOIN task t ON t.project_id=x.project_id AND t.task_id=x.task_id
    WHERE x.project_id=NEW.project_id AND x.task_id=NEW.context_task_id AND t.state NOT IN ('done','cancelled')
    ORDER BY x.created_at DESC, x.delivery_id DESC LIMIT 1;
  IF NOT FOUND OR d.technical_result IS DISTINCT FROM 'passed' THEN RETURN NEW; END IF;
  f := flow_of_delivery(d.project_id, d.delivery_id);
  IF f.name IS NULL OR f.spec IS NULL THEN RETURN NEW; END IF;
  FOR step IN SELECT * FROM jsonb_array_elements(f.spec->'checks') LOOP
    IF step->>'when'='nominated' AND NOT EXISTS (SELECT 1 FROM delivery_acceptance_queue q WHERE q.project_id=d.project_id
        AND q.delivery_id=d.delivery_id AND q.check_id=step->>'id') AND flow_step_wanted(f, step, d) THEN
      PERFORM flow_enqueue_step(f, step, d, NULL);
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER review_nomination_flow_enqueue AFTER INSERT ON session_message_review_nomination
  FOR EACH ROW EXECUTE FUNCTION flow_enqueue_on_nomination();

-- 7. 要使用者定 is one immediate Leader notice and no rework: the author has nothing to change until someone decides.
-- It is not a round trip either. Otherwise as in 171.
ALTER TABLE leader_result_notice DROP CONSTRAINT leader_result_notice_kind_check;
ALTER TABLE leader_result_notice ADD CONSTRAINT leader_result_notice_kind_check CHECK (kind IN
  ('task_todo','delivery','observation','observation_used','observation_failed','task_question','task_blocker',
   'run_without_submission','run_submission_blocked','task_attention','acceptance_blocked',
   'line_entry_suspended','line_confirmation_returned','direct_dispatch_blocked','direct_circuit_open','schedule_skips_escalated',
   'session_repeated_failure','check_not_started','condition_failed_repeatedly','rework_not_converging','review_needs_owner'));
DROP INDEX leader_result_notice_level_idx;
ALTER TABLE leader_result_notice DROP COLUMN level;
ALTER TABLE leader_result_notice ADD COLUMN level text GENERATED ALWAYS AS (CASE WHEN kind IN
  ('acceptance_blocked','run_submission_blocked','run_without_submission','task_question','task_blocker','observation_failed','line_entry_suspended',
   'direct_dispatch_blocked','direct_circuit_open','session_repeated_failure','check_not_started',
   'condition_failed_repeatedly','rework_not_converging','review_needs_owner')
  THEN 'immediate' ELSE 'digest' END) STORED;
CREATE INDEX leader_result_notice_level_idx ON leader_result_notice(project_id,level,occurred_at);

CREATE OR REPLACE FUNCTION flow_escalate_from_observation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  f flow_revision%ROWTYPE;
  d delivery%ROWTYPE;
  same integer; trips integer; reached text; returned integer;
BEGIN
  IF NEW.result NOT IN ('failed','notUsed') THEN RETURN NEW; END IF;
  f := flow_of_delivery(NEW.project_id, NEW.delivery_id);
  IF f.name IS NULL OR f.spec IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO d FROM delivery WHERE project_id=NEW.project_id AND delivery_id=NEW.delivery_id;
  IF NEW.review_verdict='owner' THEN
    PERFORM enqueue_leader_result_notice(NEW.project_id,'review_needs_owner',NEW.observation_id,NEW.task_id,
      d.task_revision_id,NULL,NEW.observer,'flow-review:'||NEW.task_id||':'||d.artifact_revision,NEW.created_at);
    RETURN NEW;
  END IF;
  same := (f.spec->'escalate'->>'sameConditionFailed')::integer;
  trips := (f.spec->'escalate'->>'roundTrips')::integer;

  IF same IS NOT NULL AND NEW.condition_review IS NOT NULL THEN
    SELECT string_agg(c.number, ',' ORDER BY c.number::integer) INTO reached
    FROM (SELECT DISTINCT r->>'number' AS number, r->>'condition' AS condition FROM jsonb_array_elements(NEW.condition_review->'results') r
          WHERE r->>'result'='failed') c
    WHERE (SELECT count(*) FROM consumer_observation o CROSS JOIN LATERAL jsonb_array_elements(o.condition_review->'results') x
           WHERE o.project_id=NEW.project_id AND o.task_id=NEW.task_id AND o.result IN ('failed','notUsed')
             AND o.review_verdict IS DISTINCT FROM 'owner'
             AND x->>'result'='failed' AND x->>'number'=c.number
             AND x->>'condition' IS NOT DISTINCT FROM c.condition) = same;
    IF reached IS NOT NULL THEN
      PERFORM enqueue_leader_result_notice(NEW.project_id,'condition_failed_repeatedly',NEW.observation_id,NEW.task_id,
        d.task_revision_id,NULL,NEW.observer,'flow-condition:'||NEW.task_id||':'||reached||' x'||same,NEW.created_at);
    END IF;
  END IF;

  IF trips IS NOT NULL AND NOT EXISTS (SELECT 1 FROM consumer_observation o WHERE o.project_id=NEW.project_id
      AND o.delivery_id=NEW.delivery_id AND o.observation_id<>NEW.observation_id AND o.result IN ('failed','notUsed')
      AND o.review_verdict IS DISTINCT FROM 'owner'
      AND EXISTS (SELECT 1 FROM delivery_acceptance_queue q WHERE q.project_id=o.project_id AND q.delivery_id=o.delivery_id
        AND q.check_id<>'' AND q.recipient=o.observer)) THEN
    SELECT count(DISTINCT o.delivery_id) INTO returned FROM consumer_observation o
    WHERE o.project_id=NEW.project_id AND o.task_id=NEW.task_id AND o.result IN ('failed','notUsed')
      AND o.review_verdict IS DISTINCT FROM 'owner'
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

-- 8. A 要使用者定 verdict reaches the Leader once, as review_needs_owner above, not also as a failed observation.
CREATE OR REPLACE FUNCTION leader_result_notice_from_observation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE delivered delivery%ROWTYPE;
BEGIN
  SELECT * INTO delivered FROM delivery WHERE project_id=NEW.project_id AND delivery_id=NEW.delivery_id;
  -- A reviewer attesting for someone else and the submitting actor's own report
  -- are not independent personal-use results for the Leader.
  IF NEW.observer IS DISTINCT FROM NEW.actor_id OR NEW.review_verdict='owner' OR
     NEW.actor_id=COALESCE(delivered.submitted_by_actor_id,delivered.actor_id) THEN RETURN NEW; END IF;
  PERFORM enqueue_leader_result_notice(NEW.project_id,CASE WHEN NEW.result='used' THEN 'observation_used' ELSE 'observation_failed' END,
    NEW.observation_id,NEW.task_id,delivered.task_revision_id,NULL,NEW.actor_id,'observation:'||NEW.observation_id,NEW.created_at);
  RETURN NEW;
END $$;

-- 9. One query for the engine: does a step apply to this Task, who may give its verdict, and what is the verdict on this commit.
CREATE FUNCTION flow_review_state(p_project uuid, p_task uuid, p_commit text, p_names text[], p_team_version integer, p_author text)
RETURNS TABLE(nominated boolean, verdict text, reviewers text[], observation_id uuid) LANGUAGE sql STABLE AS $$
  WITH a AS (SELECT array_remove(flow_step_actors(p_project, p_names, p_team_version), p_author) AS actors)
  SELECT flow_task_nominated(p_project, p_task, a.actors), v.verdict, a.actors, v.observation_id
  FROM a LEFT JOIN LATERAL flow_latest_verdict(p_project, p_task, p_commit, a.actors) v ON true
$$;

-- 10. The dispatch message of an `accept: verdict` step says how to give the verdict, so the reviewer does not record plain
-- use that never settles the step. The receipt check compares against the same text.
CREATE FUNCTION flow_check_accepts_verdict(p_project uuid, p_delivery uuid, p_check text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT p_check<>'' AND EXISTS (SELECT 1 FROM jsonb_array_elements((flow_of_delivery(p_project, p_delivery)).spec->'checks') s
    WHERE s->>'id'=p_check AND s->>'accept'='verdict')
$$;
CREATE FUNCTION acceptance_dispatch_content(task_id uuid, delivery_id uuid, recipient text, verdict boolean)
RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT format('请独立验收任务 %s 的固定交付 %s。从任务的交付记录打开该成果，按固定修订的验收条件核对，再以 %s 在该交付上登记使用观察。',
    task_id, delivery_id, recipient) || CASE WHEN verdict THEN
    '这一步要给结论：记观察时带 verdict（pass 配 result used，changes 或 reject 配 failed，owner 配 notUsed），不带 verdict 会被拒。' ELSE '' END
$$;
CREATE FUNCTION acceptance_direct_post_hash(sender text, project_id uuid, task_id uuid, revision_id uuid,
    delivery_id uuid, recipient text, session_id uuid, operation_id uuid, message_id uuid, verdict boolean)
RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT encode(sha256(convert_to(format(
    '{"actorId":%s,"command":{"content":%s,"context":{"taskId":"%s","taskRevisionId":"%s"},"messageId":"%s","operationId":"%s","projectId":"%s","target":{"kind":"owned","sessionId":"%s"},"type":"session.message.post"}}',
    to_json(sender), to_json(acceptance_dispatch_content(task_id,delivery_id,recipient,verdict)), task_id,revision_id,message_id,operation_id,project_id,session_id
  ),'UTF8')),'hex')
$$;
CREATE OR REPLACE VIEW automatic_acceptance_reservation_outcome AS
SELECT q.project_id,q.delivery_id,CASE
  WHEN q.state='reconciliation_required' THEN 'conflict'
  WHEN e.outcome='unwritten' AND j.operation_id IS NOT NULL AND (j.result->>'code'='OPERATION_REUSED' OR q.target IS DISTINCT FROM 'named_agent'
    OR j.command_hash IS DISTINCT FROM acceptance_direct_post_hash(q.sender,q.project_id,q.task_id,d.task_revision_id,
      q.delivery_id,q.recipient,q.session_id,q.message_operation_id,q.message_id,flow_check_accepts_verdict(q.project_id,q.delivery_id,q.check_id))) THEN 'conflict'
  ELSE e.outcome END AS outcome, q.check_id
FROM delivery_acceptance_queue q
JOIN delivery d USING(project_id,delivery_id)
JOIN automatic_acceptance_write_evidence e ON e.project_id=q.project_id AND e.delivery_id=q.delivery_id AND e.check_id=q.check_id
LEFT JOIN operation_journal j ON j.project_id=q.project_id AND j.operation_id=q.message_operation_id;
