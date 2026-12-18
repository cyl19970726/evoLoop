-- Flow seats (flow YAML round 2). One identity may sign for several seats of one Role (team.yml members with the same
-- actorId and their own Sessions), so a check item is picked for a seat, not only an identity: the item keeps the
-- picked member's Session and only that Session's route dispatches it. Items queued before this, and every declared
-- consumer item, keep seat_session_id NULL and are dispatched by recipient exactly as before.
-- A seat the current team no longer has for the item's identity (its Session swapped, the member removed) counts as no
-- seat when routes look for work (acceptance-queue.ts), so the item is never stranded on a Session nobody routes.

ALTER TABLE delivery_acceptance_queue ADD COLUMN seat_session_id uuid;
CREATE INDEX delivery_acceptance_seat ON delivery_acceptance_queue(project_id, seat_session_id, state) WHERE seat_session_id IS NOT NULL;

-- Pick one seat for one check step. Order as in 161, with the load counted per seat: the same step's seat on an
-- earlier Delivery of this Task while that seat is ready with an open recovery gate (a rework returns to the checker
-- who saw it; otherwise another seat of the identity takes it), the preferred actor, a ready Session with an open
-- recovery gate, the fewest open items of that seat (waiting, reserved, or a sent check of a Task's current Delivery
-- its identity has not observed yet: the seat is still on it; a sent check of a replaced Delivery or a closed Task no
-- longer counts), the order written. Never the author while anyone else is listed. With no listed member bound in the
-- current team, the first name in the team revision the Flow was checked against keeps the item visible with no seat,
-- so the identity's route takes it once someone fixes the team.
CREATE FUNCTION flow_pick_seat(p_project uuid, p_task uuid, p_check text, p_names text[], p_preferred text,
  p_author text, p_team_version integer) RETURNS TABLE(actor text, session_id uuid) LANGUAGE sql STABLE AS $$
  WITH team AS (
    SELECT spec FROM team_revision WHERE project_id=p_project AND spec IS NOT NULL ORDER BY version DESC LIMIT 1
  ), listed AS (
    SELECT n.name, n.ord, m->>'actorId' AS actor, (m->>'sessionId')::uuid AS session_id
    FROM unnest(p_names) WITH ORDINALITY AS n(name, ord)
    JOIN team ON true CROSS JOIN LATERAL jsonb_array_elements(team.spec->'members') m
    WHERE m->>'name'=n.name AND m->>'sessionId' IS NOT NULL
  ), previous AS (
    SELECT q.recipient, q.seat_session_id FROM delivery_acceptance_queue q
    WHERE q.project_id=p_project AND q.task_id=p_task AND q.check_id=p_check
    ORDER BY q.enqueued_at DESC, q.position DESC LIMIT 1
  ), picked AS (
    SELECT l.actor, l.session_id FROM listed l
    LEFT JOIN runtime_session s ON s.project_id=p_project AND s.session_id=l.session_id
    LEFT JOIN session_recovery_gate g ON g.project_id=p_project AND g.session_id=l.session_id
    LEFT JOIN previous p ON true
    ORDER BY (l.actor IS NOT DISTINCT FROM p_author),
      COALESCE(l.actor=p.recipient AND (p.seat_session_id IS NULL OR p.seat_session_id=l.session_id)
        AND s.state='ready' AND COALESCE(g.phase,'open')='open', false) DESC,
      COALESCE(l.actor=p_preferred,false) DESC,
      COALESCE(s.state='ready',false) DESC,
      COALESCE(g.phase,'open')='open' DESC,
      (SELECT count(*) FROM delivery_acceptance_queue w WHERE w.project_id=p_project AND w.recipient=l.actor
         AND (w.seat_session_id=l.session_id OR w.seat_session_id IS NULL)
         AND (w.state IN ('waiting','reserved') OR (w.state='sent' AND w.check_id<>'' AND NOT EXISTS (SELECT 1 FROM consumer_observation o
           WHERE o.project_id=w.project_id AND o.delivery_id=w.delivery_id AND o.observer=w.recipient)
           AND EXISTS (SELECT 1 FROM task t WHERE t.project_id=w.project_id AND t.task_id=w.task_id AND t.state NOT IN ('done','cancelled'))
           AND w.delivery_id=(SELECT d.delivery_id FROM delivery d WHERE d.project_id=w.project_id AND d.task_id=w.task_id
             ORDER BY d.created_at DESC, d.delivery_id DESC LIMIT 1)))),
      l.ord
    LIMIT 1
  )
  SELECT actor, session_id FROM picked
  UNION ALL
  SELECT m->>'actorId', NULL::uuid FROM team_revision t CROSS JOIN LATERAL jsonb_array_elements(t.spec->'members') m
  WHERE NOT EXISTS (SELECT 1 FROM picked) AND t.project_id=p_project AND t.version=p_team_version AND m->>'name'=p_names[1]
  LIMIT 1
$$;

-- The identity alone, for the consumer a Task is registered with (161's signature, now by the seat rule).
CREATE OR REPLACE FUNCTION flow_pick_member(p_project uuid, p_task uuid, p_check text, p_names text[], p_preferred text,
  p_author text, p_team_version integer) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT actor FROM flow_pick_seat(p_project, p_task, p_check, p_names, p_preferred, p_author, p_team_version)
$$;

-- Delivery registration as in 161; a check item also keeps the picked seat's Session.
CREATE OR REPLACE FUNCTION enqueue_delivery_acceptance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p task_proposal%ROWTYPE;
  flow flow_revision%ROWTYPE;
  step jsonb;
  first_required text;
  seat record;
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
    SELECT * INTO seat FROM flow_pick_seat(NEW.project_id, NEW.task_id, step->>'id',
      ARRAY(SELECT jsonb_array_elements_text(step->'to')),
      CASE WHEN step->>'id'=first_required THEN NULLIF(p.consumer,'') END,
      COALESCE(NEW.submitted_by_actor_id,NEW.actor_id), flow.team_version);
    IF seat.actor IS NOT NULL THEN
      INSERT INTO delivery_acceptance_queue(project_id,delivery_id,task_id,check_id,recipient,seat_session_id,target,enqueued_at)
        VALUES (NEW.project_id,NEW.delivery_id,NEW.task_id,step->>'id',seat.actor,seat.session_id,'named_agent',NEW.created_at);
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

-- The not-started notice names the seat's Session before the item is reserved.
CREATE OR REPLACE VIEW flow_check_not_started AS
SELECT q.project_id, q.delivery_id, q.check_id, q.task_id, d.task_revision_id, q.recipient, COALESCE(q.session_id, q.seat_session_id) AS session_id, q.message_id,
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
