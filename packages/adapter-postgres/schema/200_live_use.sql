-- Three layers of done (DEC-073): acceptance items, the `used` completion boundary, "handed over", and live-use records.
-- Additive: no existing row changes. Old Tasks keep their free-text acceptance and their boundary (NULL, `delivered` or `merged`).
-- Four CHECK constraints are replaced by wider ones; every value and row that was valid stays valid.

ALTER TABLE task_proposal DROP CONSTRAINT task_proposal_completion_boundary_check;
ALTER TABLE task_proposal ADD CONSTRAINT task_proposal_completion_boundary_check
  CHECK(completion_boundary IS NULL OR completion_boundary IN ('delivered','merged','used'));
ALTER TABLE task_proposal
  ADD COLUMN acceptance_items jsonb CHECK(acceptance_items IS NULL OR jsonb_typeof(acceptance_items)='array'),
  ADD COLUMN not_pass text,
  ADD COLUMN task_size text CHECK(task_size IS NULL OR task_size IN ('small','normal','hard')),
  ADD COLUMN no_live_use_reason text;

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

-- The one definition of "handed over now", shared by the work index, the dependency gate and the queue: the latest Delivery of the
-- Task's current revision has a handover, no `bad` use, and no later `failed` observation that a later `used` did not answer.
CREATE FUNCTION task_handed_over_delivery(project uuid, task_ref uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT h.delivery_id FROM task k
    JOIN LATERAL (SELECT d.delivery_id,d.task_revision_id FROM delivery d
        JOIN task_revision r ON r.project_id=d.project_id AND r.task_id=d.task_id AND r.revision_id=d.task_revision_id
        WHERE d.project_id=k.project_id AND d.task_id=k.task_id ORDER BY r.version DESC,d.created_at DESC,d.delivery_id DESC LIMIT 1) latest
      ON latest.task_revision_id=k.current_revision_id
    JOIN task_handover h ON h.project_id=k.project_id AND h.delivery_id=latest.delivery_id
  WHERE k.project_id=project AND k.task_id=task_ref AND k.state='in_progress'
    AND NOT EXISTS (SELECT 1 FROM task_live_use u WHERE u.project_id=k.project_id AND u.delivery_id=h.delivery_id AND u.result='bad')
    AND NOT EXISTS (SELECT 1 FROM consumer_observation o
      WHERE o.project_id=k.project_id AND o.delivery_id=h.delivery_id AND o.result='failed' AND o.created_at>h.handed_over_at
        AND NOT EXISTS (SELECT 1 FROM consumer_observation n
          WHERE n.project_id=o.project_id AND n.delivery_id=o.delivery_id AND n.result='used' AND n.sequence>o.sequence))
$$;

-- Whether a prerequisite no longer holds its dependent back for being handed over. A `bad` use blocks dependents that have not
-- started; one that already started keeps going.
CREATE FUNCTION task_prerequisite_handed_over(project uuid, dependent uuid, prerequisite uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT task_handed_over_delivery(project,prerequisite) IS NOT NULL OR EXISTS (
    SELECT 1 FROM task d
      JOIN task pre ON pre.project_id=d.project_id AND pre.task_id=prerequisite AND pre.state='in_progress'
      JOIN task_live_use u ON u.project_id=d.project_id AND u.task_id=pre.task_id AND u.result='bad'
    WHERE d.project_id=project AND d.task_id=dependent AND d.state='in_progress')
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
