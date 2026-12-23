-- 群助手 harness, send gate (docs/architecture/group-assistant-harness.md §5.5): the incoming group messages the observer saw in a group
-- assistant's own read commands, with who wrote them. The "already answered" rule reads them: a question counts as answered only when the side
-- it asked wrote back about it. One row per group message (its wx-cli cursor); the text is cut to 1000 characters. seen_at is when the observer
-- stored it (the Turn's end); read_at is when the read that returned it started, null when the runtime did not say: only a message read after a
-- question was asked can answer it.
CREATE TABLE group_incoming_message (
  project_id uuid NOT NULL, group_id uuid NOT NULL,
  cursor text NOT NULL CHECK(length(cursor) BETWEEN 1 AND 200),
  sender text CHECK(sender IS NULL OR length(sender) BETWEEN 1 AND 200),
  text text NOT NULL CHECK(length(text) <= 1000),
  seen_at timestamptz NOT NULL,
  read_at timestamptz,
  PRIMARY KEY(project_id,group_id,cursor),
  FOREIGN KEY(project_id,group_id) REFERENCES message_group(project_id,group_id)
);
CREATE INDEX group_incoming_message_seen ON group_incoming_message(project_id,group_id,seen_at);
CREATE TRIGGER group_incoming_message_immutable BEFORE UPDATE ON group_incoming_message FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();
