-- 群助手 harness, part 4 (docs/architecture/group-assistant-harness.md §5.5): the send gate. Every message a group assistant sends to its group
-- through `evoloop group send` is judged here first by fixed rules, recorded with its verdict, and, when let through, with the send result.

-- One message the group assistant asked to send. A blocked message is kept with the rules it broke; a passed one waits for the CLI's send result.
-- While a project's gate only observes (the default), a message that breaks a rule is kept as would_block with its rules and is sent all the same.
CREATE TABLE group_outbound (
  project_id uuid NOT NULL, outbound_id uuid NOT NULL,
  group_id uuid NOT NULL, session_id uuid NOT NULL,
  text text NOT NULL CHECK(length(btrim(text)) BETWEEN 1 AND 2000),
  text_hash text NOT NULL CHECK(text_hash ~ '^[0-9a-f]{64}$'),
  kind text NOT NULL CHECK(kind IN ('message','daily_todo')),
  verdict text NOT NULL CHECK(verdict IN ('pass','blocked','would_block')),
  rules text[] NOT NULL DEFAULT '{}',
  findings jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(findings)='array'),
  is_question boolean NOT NULL,
  with_result boolean NOT NULL,
  -- The newest group message cursor the observer had seen when this was judged: a later one means the other side wrote since.
  seen_cursor text CHECK(seen_cursor IS NULL OR length(seen_cursor) BETWEEN 1 AND 200),
  actor_id text NOT NULL CHECK(length(btrim(actor_id)) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL,
  send_state text CHECK(send_state IS NULL OR send_state IN ('pending','sent','failed')),
  send_detail text CHECK(send_detail IS NULL OR length(send_detail)<=500),
  sent_at timestamptz,
  version integer NOT NULL CHECK(version>0),
  PRIMARY KEY(project_id,outbound_id),
  FOREIGN KEY(project_id,group_id) REFERENCES message_group(project_id,group_id),
  CHECK((verdict IN ('blocked','would_block'))=(cardinality(rules)>0)),
  CHECK((verdict IN ('pass','would_block'))=(send_state IS NOT NULL)),
  CHECK((send_state IN ('sent','failed'))=(sent_at IS NOT NULL))
);
CREATE INDEX group_outbound_recent ON group_outbound(project_id,group_id,created_at);
-- The text, verdict and rules never change; only the send result of a message let through is written, once.
CREATE FUNCTION guard_group_outbound() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR NEW.text IS DISTINCT FROM OLD.text OR NEW.verdict IS DISTINCT FROM OLD.verdict OR NEW.rules IS DISTINCT FROM OLD.rules
    OR NEW.group_id IS DISTINCT FROM OLD.group_id OR NEW.created_at IS DISTINCT FROM OLD.created_at OR OLD.send_state IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'group_outbound is immutable except for one send result' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER group_outbound_guard BEFORE UPDATE OR DELETE ON group_outbound FOR EACH ROW EXECUTE FUNCTION guard_group_outbound();

-- The newest incoming group message the observer has seen per group (from the group assistant's own read commands).
CREATE TABLE group_incoming_seen (
  project_id uuid NOT NULL, group_id uuid NOT NULL,
  last_cursor text NOT NULL CHECK(length(last_cursor) BETWEEN 1 AND 200),
  seen_at timestamptz NOT NULL,
  PRIMARY KEY(project_id,group_id),
  FOREIGN KEY(project_id,group_id) REFERENCES message_group(project_id,group_id)
);
