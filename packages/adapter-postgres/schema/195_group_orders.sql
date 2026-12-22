-- 群助手 harness, part 3 (docs/architecture/group-assistant-harness.md §5.4): each order's step and how long it has been there, reminders the
-- machine owes the group assistant (a second failure on the same account, 48 hours without progress, an agreed reminder time), and the 10:00
-- todo list once a day per group.

-- One order a group assistant works on, as the platform results in its Turns and its own `group order set` show it.
CREATE TABLE group_order (
  project_id uuid NOT NULL, group_id uuid NOT NULL,
  order_ref text NOT NULL CHECK(length(order_ref) BETWEEN 1 AND 200),
  session_id uuid NOT NULL,
  account_ref text CHECK(account_ref IS NULL OR length(account_ref) BETWEEN 1 AND 200),
  step text CHECK(step IS NULL OR length(btrim(step)) BETWEEN 1 AND 100),
  step_since timestamptz NOT NULL,
  last_progress_at timestamptz NOT NULL,
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK(consecutive_failures>=0),
  last_failure_at timestamptz,
  last_error_code text CHECK(last_error_code IS NULL OR length(last_error_code) BETWEEN 1 AND 100),
  -- The Turn whose failure was counted last: a retry loop inside one Turn is one failure.
  last_failure_turn text,
  waiting_on text CHECK(waiting_on IS NULL OR waiting_on IN ('them','us')),
  remind_at timestamptz,
  remind_note text CHECK(remind_note IS NULL OR length(btrim(remind_note)) BETWEEN 1 AND 300),
  note text CHECK(note IS NULL OR length(btrim(note)) BETWEEN 1 AND 300),
  state text NOT NULL CHECK(state IN ('open','done')),
  done_at timestamptz, done_by text,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
  version integer NOT NULL CHECK(version>0),
  PRIMARY KEY(project_id,group_id,order_ref),
  FOREIGN KEY(project_id,group_id) REFERENCES message_group(project_id,group_id),
  CHECK((state='done')=(done_at IS NOT NULL) AND (done_at IS NULL)=(done_by IS NULL)),
  CHECK(remind_note IS NULL OR remind_at IS NOT NULL)
);
CREATE INDEX group_order_open ON group_order(project_id,group_id,step_since) WHERE state='open';
CREATE INDEX group_order_remind ON group_order(project_id,remind_at) WHERE state='open' AND remind_at IS NOT NULL;
CREATE TRIGGER group_order_no_delete BEFORE DELETE ON group_order FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();

-- One reminder for one order, once per reason and basis: the second failure (basis: that failure's time), a stall (basis: the last progress
-- time), or the agreed reminder time (basis: that time). A context reminder is delivered by being put into the next Turn's context; a wake
-- reminder is a message posted to the group assistant's Session with ids fixed by the reminder.
CREATE TABLE group_order_reminder (
  project_id uuid NOT NULL, reminder_id uuid NOT NULL,
  group_id uuid NOT NULL, order_ref text NOT NULL, session_id uuid NOT NULL,
  reason text NOT NULL CHECK(reason IN ('second_failure','stalled','remind_at')),
  basis timestamptz NOT NULL,
  text text NOT NULL CHECK(length(text) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL,
  delivered_at timestamptz,
  message_id uuid,
  refusal text CHECK(refusal IS NULL OR length(refusal)<=500),
  PRIMARY KEY(project_id,reminder_id),
  UNIQUE(project_id,group_id,order_ref,reason,basis),
  FOREIGN KEY(project_id,group_id,order_ref) REFERENCES group_order(project_id,group_id,order_ref),
  CHECK(reason='remind_at' OR (message_id IS NULL AND refusal IS NULL)),
  CHECK(message_id IS NULL OR delivered_at IS NOT NULL)
);
CREATE INDEX group_order_reminder_pending ON group_order_reminder(project_id,session_id,created_at) WHERE delivered_at IS NULL AND refusal IS NULL;
CREATE TRIGGER group_order_reminder_no_delete BEFORE DELETE ON group_order_reminder FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();

-- The 10:00 todo list of one group on one local day, at most once. A day with nothing open is recorded with no message.
CREATE TABLE group_daily_todo (
  project_id uuid NOT NULL, group_id uuid NOT NULL, day date NOT NULL,
  session_id uuid NOT NULL,
  open_orders integer NOT NULL CHECK(open_orders>=0),
  listed integer NOT NULL CHECK(listed>=0 AND listed<=open_orders),
  -- The message sent to the group assistant, kept so a retry after a lost answer posts the same text under the same id.
  text text CHECK(text IS NULL OR length(text) BETWEEN 1 AND 3000),
  created_at timestamptz NOT NULL,
  message_id uuid, posted_at timestamptz,
  refusal text CHECK(refusal IS NULL OR length(refusal)<=500),
  PRIMARY KEY(project_id,group_id,day),
  FOREIGN KEY(project_id,group_id) REFERENCES message_group(project_id,group_id),
  CHECK((message_id IS NULL)=(posted_at IS NULL)),
  CHECK((text IS NULL)=(listed=0) AND (message_id IS NULL OR text IS NOT NULL))
);
CREATE TRIGGER group_daily_todo_no_delete BEFORE DELETE ON group_daily_todo FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();
