-- 群助手 harness, part 1 (docs/architecture/group-assistant-harness.md): one row per observed group assistant Turn, and the problem cards
-- that count platform rejections by error code across groups. The second occurrence of a code makes a defect Task without a model's judgement.

-- One row per settled Turn of a group assistant Session, written once by the coordinator's turn observer. The key makes a repeated
-- round or a restart observe a Turn only once.
CREATE TABLE group_turn_observation (
  project_id uuid NOT NULL, session_id uuid NOT NULL,
  turn_id text NOT NULL CHECK(length(turn_id) BETWEEN 1 AND 200),
  group_id uuid NOT NULL, message_id uuid NOT NULL,
  turn_started_at timestamptz NOT NULL, turn_settled_at timestamptz NOT NULL,
  read_state text NOT NULL CHECK(read_state IN ('read','unreadable')),
  item_count integer NOT NULL CHECK(item_count>=0),
  platform_results integer NOT NULL CHECK(platform_results>=0),
  platform_rejections integer NOT NULL CHECK(platform_rejections>=0),
  observed_at timestamptz NOT NULL,
  PRIMARY KEY(project_id,session_id,turn_id),
  FOREIGN KEY(project_id,group_id) REFERENCES message_group(project_id,group_id),
  FOREIGN KEY(project_id,session_id) REFERENCES runtime_session(project_id,session_id),
  CHECK(read_state='read' OR (item_count=0 AND platform_results=0 AND platform_rejections=0))
);
CREATE INDEX group_turn_observation_group ON group_turn_observation(project_id,group_id,turn_settled_at);

-- A card per error code and generation. A generation ends when its defect Task is closed and the code is seen again: that recurrence
-- opens the next generation, counted from one.
CREATE TABLE group_problem_card (
  project_id uuid NOT NULL,
  error_code text NOT NULL CHECK(error_code ~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,99}$'),
  generation integer NOT NULL CHECK(generation>0),
  state text NOT NULL CHECK(state IN ('counting','task_pending','task_created','superseded')),
  occurrences integer NOT NULL CHECK(occurrences>=0),
  group_count integer NOT NULL CHECK(group_count>=0),
  threshold integer NOT NULL CHECK(threshold BETWEEN 1 AND 100),
  first_seen_at timestamptz NOT NULL, last_seen_at timestamptz NOT NULL,
  task_id uuid, task_created_at timestamptz, previous_task_id uuid,
  dispatched_to text, dispatched_at timestamptz,
  dispatch_refusal text CHECK(dispatch_refusal IS NULL OR length(dispatch_refusal)<=500),
  version integer NOT NULL CHECK(version>0),
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
  PRIMARY KEY(project_id,error_code,generation),
  CHECK(state<>'counting' OR task_id IS NULL),
  CHECK(state NOT IN ('task_pending','task_created') OR task_id IS NOT NULL),
  CHECK(state<>'task_created' OR task_created_at IS NOT NULL)
);
CREATE UNIQUE INDEX group_problem_card_current ON group_problem_card(project_id,error_code) WHERE state<>'superseded';
CREATE UNIQUE INDEX group_problem_card_task ON group_problem_card(project_id,task_id) WHERE task_id IS NOT NULL;
CREATE INDEX group_problem_card_pending ON group_problem_card(project_id,updated_at)
  WHERE state='task_pending' OR (state='task_created' AND dispatched_at IS NULL);

-- Each rejection as the observer recognised it. The same code for the same order in one Turn is one occurrence, so a retry loop does not
-- count as a second time. Only recognised fields are kept: no command text and no full output.
CREATE TABLE group_problem_occurrence (
  project_id uuid NOT NULL,
  occurrence_id text NOT NULL CHECK(occurrence_id ~ '^[a-f0-9]{64}$'),
  error_code text NOT NULL, generation integer NOT NULL,
  group_id uuid NOT NULL, session_id uuid NOT NULL, turn_id text NOT NULL,
  order_ref text CHECK(order_ref IS NULL OR length(order_ref) BETWEEN 1 AND 200),
  account_ref text CHECK(account_ref IS NULL OR length(account_ref) BETWEEN 1 AND 320),
  operation text CHECK(operation IS NULL OR length(operation) BETWEEN 1 AND 200),
  http_status integer CHECK(http_status IS NULL OR http_status BETWEEN 100 AND 599),
  source text NOT NULL CHECK(source IN ('envelope','pattern')),
  observed_at timestamptz NOT NULL,
  PRIMARY KEY(project_id,occurrence_id),
  FOREIGN KEY(project_id,error_code,generation) REFERENCES group_problem_card(project_id,error_code,generation),
  FOREIGN KEY(project_id,session_id,turn_id) REFERENCES group_turn_observation(project_id,session_id,turn_id)
);
CREATE INDEX group_problem_occurrence_card ON group_problem_occurrence(project_id,error_code,generation,observed_at);
CREATE TRIGGER group_problem_occurrence_immutable BEFORE UPDATE OR DELETE ON group_problem_occurrence
  FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();
CREATE TRIGGER group_turn_observation_no_delete BEFORE DELETE ON group_turn_observation
  FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();
