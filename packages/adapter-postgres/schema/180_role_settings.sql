-- Role settings (the skills, can and runtime of role.yml). One append-only history per project and Role, written by
-- WorkflowService under the project lock with the operation journal in the same transaction. spec NULL clears them,
-- and the private integrations file applies to the Role again.
CREATE TABLE role_settings_revision (
  project_id uuid NOT NULL REFERENCES project(project_id),
  role_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  spec jsonb,
  actor_id text NOT NULL, reason text NOT NULL, at timestamptz NOT NULL,
  PRIMARY KEY (project_id, role_id, version),
  FOREIGN KEY (project_id, role_id) REFERENCES role_definition(project_id, role_id)
);
CREATE TRIGGER role_settings_revision_immutable BEFORE UPDATE OR DELETE ON role_settings_revision
  FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();
CREATE VIEW role_settings_current AS
SELECT DISTINCT ON (project_id, role_id) * FROM role_settings_revision ORDER BY project_id, role_id, version DESC;
