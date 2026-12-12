-- Revisions are append-only. WorkflowService holds the project lock and writes the journal in this transaction.
CREATE TABLE team_revision (
  project_id uuid NOT NULL REFERENCES project(project_id),
  version integer NOT NULL CHECK (version > 0),
  spec jsonb, actor_id text NOT NULL, reason text NOT NULL, at timestamptz NOT NULL,
  PRIMARY KEY (project_id, version)
);
CREATE TABLE task_handoff_revision (
  project_id uuid NOT NULL, task_id uuid NOT NULL, task_revision_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0), team_version integer NOT NULL,
  recipient_actor_id text NOT NULL, assigned_by text NOT NULL, actor_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('assigned','accepted','returned','submitted','released')),
  note text NOT NULL, at timestamptz NOT NULL,
  PRIMARY KEY(project_id, task_id, version),
  FOREIGN KEY(project_id, team_version) REFERENCES team_revision(project_id,version),
  FOREIGN KEY(project_id, task_id, task_revision_id) REFERENCES task_revision(project_id,task_id,revision_id)
);
CREATE INDEX task_handoff_inbox ON task_handoff_revision(project_id,recipient_actor_id,task_id)
  WHERE state IN ('assigned','accepted');
CREATE TRIGGER team_revision_immutable BEFORE UPDATE OR DELETE ON team_revision
  FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();
CREATE TRIGGER task_handoff_immutable BEFORE UPDATE OR DELETE ON task_handoff_revision
  FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();
ALTER TABLE session_line_entry ADD COLUMN pinned_actor_id text;

CREATE FUNCTION record_personal_handoff_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO leader_work_change(project_id,entity_kind,entity_id,task_id,version,changed_at)
    VALUES(NEW.project_id,'assignment',NEW.task_id,NEW.task_id,NEW.version,NEW.at);
  RETURN NEW;
END $$;
CREATE TRIGGER personal_handoff_change AFTER INSERT ON task_handoff_revision
  FOR EACH ROW EXECUTE FUNCTION record_personal_handoff_change();
