-- 群助手 harness, the group that raised a task (docs/architecture/group-assistant-harness.md §5.7): which group assistant Session raised a task,
-- told when the task is done, stopped, sent back or rescheduled. Also when the harness started acting on a project, so that what it acts on (Turns,
-- task changes) is only what came after that moment, across restarts. New tables only; nothing existing changes.

-- When the harness last moved a project to act: set when the pump first finds the entry acting, cleared when it records only again.
CREATE TABLE group_harness_acting (
  project_id uuid PRIMARY KEY REFERENCES project(project_id),
  acting_since timestamptz NOT NULL
);

-- The Session that sent a message, when the caller said which Session it runs in (a group assistant's CLI passes its Codex thread or evoLoop
-- Session). Lets "this task answers message X" find the group that asked. A message sent through an agent seat is kept under the seat
-- message's id (agent_seat_message maps it to the session message).
CREATE TABLE session_message_sender (
  project_id uuid NOT NULL, message_id uuid NOT NULL, sender_session_id uuid NOT NULL, recorded_at timestamptz NOT NULL,
  PRIMARY KEY(project_id, message_id),
  FOREIGN KEY(project_id, sender_session_id) REFERENCES runtime_session(project_id, session_id)
);
CREATE TRIGGER session_message_sender_immutable BEFORE UPDATE ON session_message_sender FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();

-- Where a task came from, one revision per record: the caller's own Session when it created the task, the sender of the message it answers,
-- or set afterwards (a later revision replaces it; the earlier ones stay).
CREATE TABLE task_origin (
  project_id uuid NOT NULL, task_id uuid NOT NULL, revision integer NOT NULL CHECK(revision > 0),
  session_id uuid NOT NULL, group_id uuid NOT NULL,
  source text NOT NULL CHECK(source IN ('caller', 'message', 'set')),
  message_id uuid,
  actor_id text NOT NULL CHECK(length(actor_id) BETWEEN 1 AND 200),
  reason text CHECK(reason IS NULL OR length(reason) BETWEEN 1 AND 500),
  recorded_at timestamptz NOT NULL,
  PRIMARY KEY(project_id, task_id, revision),
  FOREIGN KEY(project_id, task_id) REFERENCES task(project_id, task_id),
  FOREIGN KEY(project_id, group_id) REFERENCES message_group(project_id, group_id)
);
CREATE TRIGGER task_origin_immutable BEFORE UPDATE OR DELETE ON task_origin FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();

-- What the notifier last saw of a task with an origin: a change is a difference from this (its state and due time, the newest acceptance
-- observation, real use and hand-over). Refreshed while the harness only records, so a change made then is never told later.
CREATE TABLE task_origin_seen (
  project_id uuid NOT NULL, task_id uuid NOT NULL,
  state text NOT NULL, due_at timestamptz, observation_sequence bigint NOT NULL DEFAULT 0, live_use_sequence bigint NOT NULL DEFAULT 0,
  handover_at timestamptz, updated_at timestamptz NOT NULL,
  PRIMARY KEY(project_id, task_id),
  FOREIGN KEY(project_id, task_id) REFERENCES task(project_id, task_id)
);

-- One notice per change to the group the task came from, its message id fixed by the change: posted once, to the group's Session at the time
-- it is posted; a refusal for good is kept. `attempts` counts the posts refused because that Session was not ready: each retry is a new
-- operation, since the refused one stays on record. `failures` counts unexpected errors of this notice alone: after five it is given up
-- with the last error as its reason, and it never holds back the notices after it.
CREATE TABLE task_origin_notice (
  project_id uuid NOT NULL, task_id uuid NOT NULL, notice_key text NOT NULL CHECK(length(notice_key) BETWEEN 1 AND 200),
  kind text NOT NULL CHECK(kind IN ('done', 'awaiting_use', 'used_bad', 'returned', 'cancelled', 'rescheduled')),
  session_id uuid NOT NULL, group_id uuid NOT NULL, text text NOT NULL CHECK(length(text) BETWEEN 1 AND 2000),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts >= 0), failures integer NOT NULL DEFAULT 0 CHECK(failures >= 0),
  created_at timestamptz NOT NULL, message_id uuid, posted_at timestamptz, refusal text CHECK(refusal IS NULL OR length(refusal) BETWEEN 1 AND 200),
  PRIMARY KEY(project_id, task_id, notice_key),
  FOREIGN KEY(project_id, task_id) REFERENCES task(project_id, task_id)
);
CREATE INDEX task_origin_notice_waiting ON task_origin_notice(project_id, created_at) WHERE posted_at IS NULL AND refusal IS NULL;
