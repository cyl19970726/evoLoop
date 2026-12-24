-- 群助手, part 2 (docs/architecture/group-assistant-harness.md §5.9): add a group in a few lines. The Leader fills in the group and names an
-- existing group as its template; evoLoop works out the seven steps and writes nothing else until the project owner agrees. The three steps
-- evoLoop takes (open the Session, register the group, add the member and its channels to the team) run under fixed operations, each
-- recorded here; the other four are the instance's private files and are only shown as the lines to add, and looked at again on each read.

-- One plan: what was filled in (labels only: WeChat sender identifiers stay in the private configuration), what was worked out from the
-- template (a group on the roster, or an assistant's Session whose group is not registered yet: template_group_id null), the team version it
-- was worked out against, and the decision request that asks the owner (null: the owner wrote it). `session_id` is the new Session, or the
-- group's existing one when it already has its assistant.
-- Never changed: a different plan is a new plan, asked again.
CREATE TABLE group_add_plan (
  project_id uuid NOT NULL, plan_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  created_by text NOT NULL CHECK(length(btrim(created_by)) BETWEEN 1 AND 240),
  created_at timestamptz NOT NULL,
  template_group_id uuid, template_session_id uuid NOT NULL,
  group_id uuid NOT NULL, session_id uuid NOT NULL,
  team_version integer NOT NULL CHECK(team_version >= 0),
  input jsonb NOT NULL CHECK(jsonb_typeof(input)='object'),
  plan jsonb NOT NULL CHECK(jsonb_typeof(plan)='object'),
  approval_request_id uuid,
  PRIMARY KEY(project_id, plan_id),
  UNIQUE(project_id, operation_id),
  FOREIGN KEY(project_id, template_group_id) REFERENCES message_group(project_id, group_id),
  FOREIGN KEY(project_id, approval_request_id) REFERENCES decision_request(project_id, request_id)
);
CREATE INDEX group_add_plan_recent ON group_add_plan(project_id, created_at DESC);
CREATE TRIGGER group_add_plan_immutable BEFORE UPDATE OR DELETE ON group_add_plan
  FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();

-- One of the three steps evoLoop takes: its latest result. `attempts` gives each try its own operation (a refusal core recorded replays under
-- the same one); `state` applied, or refused with why.
CREATE TABLE group_add_step (
  project_id uuid NOT NULL, plan_id uuid NOT NULL,
  step text NOT NULL CHECK(step IN ('session','group','team')),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts >= 0),
  state text NOT NULL CHECK(state IN ('applied','refused')),
  operation_id uuid NOT NULL,
  refusal text CHECK(refusal IS NULL OR length(refusal) BETWEEN 1 AND 500),
  actor_id text NOT NULL CHECK(length(btrim(actor_id)) BETWEEN 1 AND 240),
  at timestamptz NOT NULL,
  PRIMARY KEY(project_id, plan_id, step),
  FOREIGN KEY(project_id, plan_id) REFERENCES group_add_plan(project_id, plan_id),
  CHECK((state='refused')=(refusal IS NOT NULL))
);
