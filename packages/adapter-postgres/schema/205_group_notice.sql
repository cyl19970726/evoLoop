-- 群助手 harness, one notice to several groups (docs/architecture/group-assistant-harness.md §5.8): the Leader writes a notice once and picks
-- the groups; each group's assistant gets it once, and what became of it is kept per group. Two things are kept apart: delivered to the
-- assistant (its Session took the message, and later handled it) and sent into the group (the assistant sent it through the send gate,
-- naming the notice). New tables only; nothing existing changes.

-- The notice: its words and author, once per operation.
CREATE TABLE group_notice (
  project_id uuid NOT NULL REFERENCES project(project_id),
  notice_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  author_actor_id text NOT NULL CHECK(length(author_actor_id) BETWEEN 1 AND 200),
  text text NOT NULL CHECK(length(btrim(text)) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL,
  PRIMARY KEY(project_id, notice_id),
  UNIQUE(project_id, operation_id)
);
CREATE TRIGGER group_notice_immutable BEFORE UPDATE OR DELETE ON group_notice FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();

-- One delivery per group, its message id fixed: posted to the group's Session at the time, once. `attempts` counts the posts refused because
-- that Session was not ready, and the retries of a delivery refused for good: each is a new operation, since a refused one stays on record.
-- `failures` counts unexpected errors of this delivery alone; the fifth gives it up with that error as its refusal. `left_unhandled_at`: the
-- group moved to another Session before the one this copy went to handled it; nothing is posted again on its own, the Leader decides.
-- `told_at`: when the Leader was told this copy will not arrive or was left unhandled; `told_count` (tellings so far, each its own message)
-- and `told_tries` (tries refused because the Leader's Session was not ready; never goes back, so no try reuses an earlier operation). `earlier`: copies the
-- Leader had posted again (notice-retry) under a new message id, with where they went and what became of them.
CREATE TABLE group_notice_delivery (
  project_id uuid NOT NULL, notice_id uuid NOT NULL, group_id uuid NOT NULL,
  message_id uuid NOT NULL, session_id uuid,
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts >= 0), failures integer NOT NULL DEFAULT 0 CHECK(failures >= 0),
  posted_at timestamptz, refusal text CHECK(refusal IS NULL OR length(refusal) BETWEEN 1 AND 200), refused_at timestamptz, left_unhandled_at timestamptz,
  told_at timestamptz, told_count integer NOT NULL DEFAULT 0 CHECK(told_count >= 0), told_tries integer NOT NULL DEFAULT 0 CHECK(told_tries >= 0),
  earlier jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(earlier) = 'array'),
  PRIMARY KEY(project_id, notice_id, group_id),
  UNIQUE(project_id, message_id),
  FOREIGN KEY(project_id, notice_id) REFERENCES group_notice(project_id, notice_id),
  FOREIGN KEY(project_id, group_id) REFERENCES message_group(project_id, group_id)
);
CREATE INDEX group_notice_delivery_waiting ON group_notice_delivery(project_id) WHERE posted_at IS NULL AND refusal IS NULL;

-- A group send through the gate that named the notice: how a delivered notice reached the group (its send result is the gate's record).
CREATE TABLE group_notice_relay (
  project_id uuid NOT NULL, notice_id uuid NOT NULL, group_id uuid NOT NULL, outbound_id uuid NOT NULL, recorded_at timestamptz NOT NULL,
  PRIMARY KEY(project_id, outbound_id),
  FOREIGN KEY(project_id, notice_id, group_id) REFERENCES group_notice_delivery(project_id, notice_id, group_id)
);
CREATE TRIGGER group_notice_relay_immutable BEFORE UPDATE OR DELETE ON group_notice_relay FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();
