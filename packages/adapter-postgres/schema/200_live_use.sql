-- Three layers of done (DEC-073): acceptance items, the `used` completion boundary, "handed over", and live-use records.
-- Additive: no existing row changes. Old Tasks keep their free-text acceptance and their boundary (NULL, `delivered` or `merged`).
-- Five CHECK constraints are replaced by wider ones; every value and row that was valid stays valid. One function of an earlier
-- migration that decides what a release does is replaced as well.

ALTER TABLE task_proposal DROP CONSTRAINT task_proposal_completion_boundary_check;
ALTER TABLE task_proposal ADD CONSTRAINT task_proposal_completion_boundary_check
  CHECK(completion_boundary IS NULL OR completion_boundary IN ('delivered','merged','used'));
ALTER TABLE task_proposal
  ADD COLUMN acceptance_items jsonb CHECK(acceptance_items IS NULL OR jsonb_typeof(acceptance_items)='array'),
  ADD COLUMN not_pass text,
  ADD COLUMN task_size text CHECK(task_size IS NULL OR task_size IN ('small','normal','hard'));

-- A threshold can be set for the new waiting phase.
ALTER TABLE task_attention_threshold DROP CONSTRAINT task_attention_threshold_phase_check;
ALTER TABLE task_attention_threshold ADD CONSTRAINT task_attention_threshold_phase_check
  CHECK (phase IN ('unassigned','awaiting_ack','awaiting_run','run_reserved','running','awaiting_submission','awaiting_delivery',
    'awaiting_publication','awaiting_acceptance','awaiting_live_use','rework','blocked','closed','cancelled','unknown'));

-- The service's own finding that one Delivery is handed over (accepted, every condition checked, its PR on the main line).
-- Written once per Delivery; it counts only while that Delivery is the latest one on the Task's current revision and has no `bad` use.
CREATE TABLE task_handover (
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  delivery_id uuid NOT NULL,
  task_revision_id uuid NOT NULL,
  pull_request integer CHECK(pull_request IS NULL OR pull_request>0),
  head text,
  main_commit text,
  handed_over_at timestamptz NOT NULL,
  PRIMARY KEY(project_id,delivery_id),
  FOREIGN KEY(project_id,task_id) REFERENCES task(project_id,task_id),
  FOREIGN KEY(project_id,delivery_id) REFERENCES delivery(project_id,delivery_id)
);
CREATE INDEX task_handover_task_idx ON task_handover(project_id,task_id);

-- Who tries it, when and where. Append-only; the highest version is the plan in force.
CREATE TABLE task_live_use_plan (
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  version integer NOT NULL CHECK(version>0),
  by_actor_id text NOT NULL CHECK(length(btrim(by_actor_id))>0),
  due_at timestamptz NOT NULL,
  used_where text NOT NULL CHECK(length(btrim(used_where))>0),
  actor_id text NOT NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY(project_id,task_id,version),
  FOREIGN KEY(project_id,task_id) REFERENCES task(project_id,task_id)
);

-- What was seen when it was really used. Only a handed-over Delivery can be used.
CREATE TABLE task_live_use (
  project_id uuid NOT NULL,
  live_use_id uuid NOT NULL,
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  task_id uuid NOT NULL,
  task_revision_id uuid NOT NULL,
  delivery_id uuid NOT NULL,
  actor_id text NOT NULL,
  used_at timestamptz NOT NULL,
  used_where text NOT NULL CHECK(length(btrim(used_where))>0),
  seen text NOT NULL CHECK(length(btrim(seen))>0),
  result text NOT NULL CHECK(result IN ('good','bad')),
  created_at timestamptz NOT NULL,
  PRIMARY KEY(project_id,live_use_id),
  FOREIGN KEY(project_id,task_id) REFERENCES task(project_id,task_id),
  FOREIGN KEY(project_id,delivery_id) REFERENCES task_handover(project_id,delivery_id)
);
CREATE INDEX task_live_use_task_idx ON task_live_use(project_id,task_id,sequence);

CREATE TRIGGER task_handover_immutable BEFORE UPDATE OR DELETE ON task_handover FOR EACH ROW EXECUTE FUNCTION immutable_workflow_history();
CREATE TRIGGER task_live_use_plan_immutable BEFORE UPDATE OR DELETE ON task_live_use_plan FOR EACH ROW EXECUTE FUNCTION immutable_workflow_history();
CREATE TRIGGER task_live_use_immutable BEFORE UPDATE OR DELETE ON task_live_use FOR EACH ROW EXECUTE FUNCTION immutable_workflow_history();

-- Whether a Delivery was sent back: a `bad` use, or its latest observation that says something is not `used`. An observation that
-- only could not check something, or that waits for the user's decision, says nothing about the work. Order is `sequence`, not time.
-- The same rule as `deliverySentBack` in packages/core/src/live-use.ts.
CREATE FUNCTION task_delivery_sent_back(project uuid, delivery_ref uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM task_live_use u WHERE u.project_id=project AND u.delivery_id=delivery_ref AND u.result='bad')
    OR COALESCE((SELECT o.result<>'used' FROM consumer_observation o
      WHERE o.project_id=project AND o.delivery_id=delivery_ref
        AND (o.result IN ('used','failed') OR o.result='notUsed' AND o.review_verdict IS DISTINCT FROM 'owner'
          AND NOT (o.review_verdict IS NULL AND to_jsonb(o)->'condition_review'->>'outsideConditions' IS NULL
            AND jsonb_path_exists(to_jsonb(o),'$.condition_review.results[*] ? (@.result=="notChecked")')
            AND NOT jsonb_path_exists(to_jsonb(o),'$.condition_review.results[*] ? (@.result=="failed")')
            AND NULLIF((SELECT p.flow_name FROM task_proposal p JOIN task_revision r ON r.project_id=p.project_id
                AND r.task_id=p.task_id AND r.revision_id=p.task_revision_id
              WHERE p.project_id=o.project_id AND p.task_id=o.task_id ORDER BY r.version DESC LIMIT 1),'') IS NULL))
      ORDER BY o.sequence DESC LIMIT 1), false)
$$;

-- The one definition of "handed over now", shared by the work index, the dependency gate and the queue: the latest Delivery of the
-- Task's current revision has a handover and was not sent back.
CREATE FUNCTION task_handed_over_delivery(project uuid, task_ref uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT h.delivery_id FROM task k
    JOIN LATERAL (SELECT d.delivery_id,d.task_revision_id FROM delivery d
        JOIN task_revision r ON r.project_id=d.project_id AND r.task_id=d.task_id AND r.revision_id=d.task_revision_id
        WHERE d.project_id=k.project_id AND d.task_id=k.task_id ORDER BY r.version DESC,d.created_at DESC,d.delivery_id DESC LIMIT 1) latest
      ON latest.task_revision_id=k.current_revision_id
    JOIN task_handover h ON h.project_id=k.project_id AND h.delivery_id=latest.delivery_id
  WHERE k.project_id=project AND k.task_id=task_ref AND k.state='in_progress'
    AND NOT task_delivery_sent_back(k.project_id,h.delivery_id)
$$;

-- Whether a prerequisite no longer holds its dependent back for having been handed over. A dependent that reserved a Run after the
-- prerequisite was first handed over was let through and stays through, whatever the prerequisite does afterwards. A Run from
-- before that says nothing about this prerequisite: such a dependent needs a handover that still counts.
CREATE FUNCTION task_prerequisite_handed_over(project uuid, dependent uuid, prerequisite uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT task_handed_over_delivery(project,prerequisite) IS NOT NULL OR EXISTS (
    SELECT 1 FROM runtime_run r WHERE r.project_id=project AND r.task_id=dependent AND r.created_at>=
      (SELECT min(h.handed_over_at) FROM task_handover h WHERE h.project_id=project AND h.task_id=prerequisite))
$$;

-- The Leader work index sees a handover and a use as changes of the Task (and of the Tasks that wait for it).
ALTER TABLE leader_work_change DROP CONSTRAINT leader_work_change_entity_kind_check;
ALTER TABLE leader_work_change ADD CONSTRAINT leader_work_change_entity_kind_check
  CHECK(entity_kind IN ('task','document','assignment','personal_handoff','delivery','observation',
    'closure','run','submission','impact','queue','plan','dependency','review','handover','live_use'));

CREATE FUNCTION record_live_use_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  row_data jsonb:=to_jsonb(NEW);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('leader-work:'||(row_data->>'project_id'),0));
  INSERT INTO leader_work_change(project_id,entity_kind,entity_id,task_id,version,changed_at)
    VALUES((row_data->>'project_id')::uuid,
      CASE TG_TABLE_NAME WHEN 'task_handover' THEN 'handover' ELSE 'live_use' END,
      COALESCE(row_data->>'delivery_id',row_data->>'task_id')::uuid,(row_data->>'task_id')::uuid,
      NULLIF(row_data->>'version','')::integer,now());
  RETURN NEW;
END $$;
CREATE TRIGGER leader_work_handover_change AFTER INSERT ON task_handover FOR EACH ROW EXECUTE FUNCTION record_live_use_change();
CREATE TRIGGER leader_work_live_use_plan_change AFTER INSERT ON task_live_use_plan FOR EACH ROW EXECUTE FUNCTION record_live_use_change();
CREATE TRIGGER leader_work_live_use_change AFTER INSERT ON task_live_use FOR EACH ROW EXECUTE FUNCTION record_live_use_change();

-- A `bad` use sends the Delivery back to its author's Session line, like a failed observation. A rework entry names exactly one of the two.
ALTER TABLE session_line_entry ADD COLUMN rework_live_use_id uuid;
ALTER TABLE session_line_entry DROP CONSTRAINT session_line_entry_rework_source_check;
ALTER TABLE session_line_entry ADD CONSTRAINT session_line_entry_rework_source_check
  CHECK(CASE WHEN source='rework'
    THEN rework_delivery_id IS NOT NULL AND (rework_observation_id IS NULL) <> (rework_live_use_id IS NULL)
    ELSE (rework_observation_id IS NULL OR rework_delivery_id IS NULL) AND rework_live_use_id IS NULL END);
ALTER TABLE session_line_entry ADD CONSTRAINT session_line_entry_rework_live_use_fk
  FOREIGN KEY(project_id,rework_live_use_id) REFERENCES task_live_use(project_id,live_use_id);
-- One rework entry per Delivery and per kind of source: a Delivery an observation once sent back can still be sent back by a use.
DROP INDEX session_line_entry_rework_delivery;
CREATE UNIQUE INDEX session_line_entry_rework_delivery
  ON session_line_entry(project_id,rework_delivery_id,(rework_live_use_id IS NULL)) WHERE source='rework';

-- A queue item whose Task waits for live use is released by the handover, so the queue's next item does not wait for the use.
ALTER TABLE resident_queue_claim DROP CONSTRAINT resident_queue_claim_release_kind_check;
ALTER TABLE resident_queue_claim ADD CONSTRAINT resident_queue_claim_release_kind_check
  CHECK(release_kind IN ('accepted','handed_over','bounded','stopped'));
ALTER TABLE resident_queue_claim ADD CONSTRAINT resident_queue_claim_handover_evidence
  CHECK(release_kind IS DISTINCT FROM 'handed_over' OR delivery_id IS NOT NULL);

-- A handover releases a claim as an acceptance does, so it clears the Session's recovery gate the same way. The service releases a
-- handed-over claim only when the gate is open or waits for exactly this claim; otherwise the claim stays for a later round.
CREATE OR REPLACE FUNCTION session_recovery_release() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE gate record;
BEGIN
  IF OLD.released_at IS NOT NULL OR NEW.released_at IS NULL THEN RETURN NEW; END IF;
  PERFORM session_recovery_slot_lock(NEW.project_id,NEW.session_id);
  SELECT * INTO gate FROM session_recovery_gate WHERE project_id=NEW.project_id AND session_id=NEW.session_id FOR UPDATE;
  IF NEW.release_kind='bounded' THEN
    IF gate.phase='awaiting_acceptance' AND gate.claim_id=NEW.claim_id THEN
      UPDATE session_recovery_gate SET phase='blocked',
        reason='Bounded original claim release requires explicit recovery review',version=version+1,updated_at=now()
        WHERE project_id=NEW.project_id AND session_id=NEW.session_id;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.release_kind NOT IN ('accepted','handed_over') THEN RETURN NEW; END IF;
  IF gate.phase='open' THEN RETURN NEW; END IF;
  IF gate.phase<>'awaiting_acceptance' OR gate.claim_id IS DISTINCT FROM NEW.claim_id THEN
    RAISE EXCEPTION 'Session recovery awaits original message and accepted release' USING ERRCODE='23514';
  END IF;
  UPDATE session_recovery_gate SET phase='open',cause_kind=NULL,cause_id=NULL,cause_state=NULL,
    reason=CASE WHEN NEW.release_kind='handed_over' THEN 'Original queue claim released on handover' ELSE 'Accepted original queue claim released' END,
    queue_id=NULL,claim_id=NULL,retry_run_id=NULL,resume_message_id=NULL,decision_operation_id=NULL,version=version+1,updated_at=now()
    WHERE project_id=NEW.project_id AND session_id=NEW.session_id;
  RETURN NEW;
END $$;
