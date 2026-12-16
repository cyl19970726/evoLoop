-- Flow manifests (kind: Flow). One append-only history per project and Flow name, written by WorkflowService
-- under the project lock with the operation journal in the same transaction. spec NULL retires the name.
CREATE TABLE flow_revision (
  project_id uuid NOT NULL REFERENCES project(project_id),
  name text NOT NULL CHECK (name ~ '^[a-z][a-z0-9-]{0,62}$'),
  version integer NOT NULL CHECK (version > 0),
  spec jsonb, team_version integer,
  actor_id text NOT NULL, reason text NOT NULL, at timestamptz NOT NULL,
  PRIMARY KEY (project_id, name, version),
  FOREIGN KEY (project_id, team_version) REFERENCES team_revision(project_id, version)
);
CREATE TRIGGER flow_revision_immutable BEFORE UPDATE OR DELETE ON flow_revision
  FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();
-- The latest revision of each name; a NULL spec means the name is retired.
CREATE VIEW flow_current AS
SELECT DISTINCT ON (project_id, name) * FROM flow_revision ORDER BY project_id, name, version DESC;
