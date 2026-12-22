-- 群助手 harness, part 2 (docs/architecture/group-assistant-harness.md §5.2–5.3): takeovers (an owner corrects, asks or does it in the group,
-- and the group assistant must answer with the root cause) and the practice book (what an owner or the Leader decided, applied from the next Turn).

-- What an owner decided, as one line the group assistant is given at the start of every Turn. A null group applies to every group of the project.
CREATE TABLE group_practice (
  project_id uuid NOT NULL, practice_id uuid NOT NULL,
  group_id uuid,
  text text NOT NULL CHECK(length(btrim(text)) BETWEEN 1 AND 500),
  keywords text[] NOT NULL DEFAULT '{}' CHECK(cardinality(keywords)<=5),
  source_kind text NOT NULL CHECK(source_kind IN ('takeover','group_message','leader')),
  source_ref text CHECK(source_ref IS NULL OR length(source_ref) BETWEEN 1 AND 200),
  written_by text NOT NULL CHECK(length(btrim(written_by)) BETWEEN 1 AND 100),
  written_at timestamptz NOT NULL,
  retired_at timestamptz, retired_by text, retire_reason text CHECK(retire_reason IS NULL OR length(btrim(retire_reason)) BETWEEN 1 AND 500),
  version integer NOT NULL CHECK(version>0),
  PRIMARY KEY(project_id,practice_id),
  FOREIGN KEY(project_id,group_id) REFERENCES message_group(project_id,group_id),
  CHECK((retired_at IS NULL)=(retired_by IS NULL) AND (retired_at IS NULL)=(retire_reason IS NULL))
);
CREATE INDEX group_practice_active ON group_practice(project_id,group_id,written_at) WHERE retired_at IS NULL;
-- The text, scope and source of a practice never change; it can only be retired.
CREATE FUNCTION guard_group_practice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR NEW.text IS DISTINCT FROM OLD.text OR NEW.group_id IS DISTINCT FROM OLD.group_id OR NEW.keywords IS DISTINCT FROM OLD.keywords
    OR NEW.source_kind IS DISTINCT FROM OLD.source_kind OR NEW.source_ref IS DISTINCT FROM OLD.source_ref OR NEW.written_by IS DISTINCT FROM OLD.written_by
    OR NEW.written_at IS DISTINCT FROM OLD.written_at OR OLD.retired_at IS NOT NULL THEN
    RAISE EXCEPTION 'group_practice is immutable except for retiring it once' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER group_practice_guard BEFORE UPDATE OR DELETE ON group_practice FOR EACH ROW EXECUTE FUNCTION guard_group_practice();

-- One owner message that corrects, asks or takes the work over, as the turn observer read it. The sender is kept as its configured label only,
-- never as the WeChat identifier. The group assistant answers it once with a root cause and a change (a practice) or why there is none.
CREATE TABLE group_takeover (
  project_id uuid NOT NULL, takeover_id uuid NOT NULL,
  group_id uuid NOT NULL, session_id uuid NOT NULL, turn_id text NOT NULL,
  event_cursor text NOT NULL CHECK(length(event_cursor) BETWEEN 1 AND 200),
  sender_label text NOT NULL CHECK(length(btrim(sender_label)) BETWEEN 1 AND 100),
  signal text NOT NULL CHECK(length(signal) BETWEEN 1 AND 50),
  category text NOT NULL CHECK(category IN ('ask','correct','do')),
  excerpt text NOT NULL CHECK(length(excerpt) BETWEEN 1 AND 200),
  observed_at timestamptz NOT NULL,
  state text NOT NULL CHECK(state IN ('open','answered')),
  cause text CHECK(cause IS NULL OR length(btrim(cause)) BETWEEN 1 AND 1000),
  practice_id uuid,
  no_practice_reason text CHECK(no_practice_reason IS NULL OR length(btrim(no_practice_reason)) BETWEEN 1 AND 500),
  answered_by text, answered_at timestamptz,
  notice_message_id uuid, noticed_at timestamptz, notice_refusal text CHECK(notice_refusal IS NULL OR length(notice_refusal)<=500),
  version integer NOT NULL CHECK(version>0),
  PRIMARY KEY(project_id,takeover_id),
  UNIQUE(project_id,group_id,event_cursor),
  FOREIGN KEY(project_id,group_id) REFERENCES message_group(project_id,group_id),
  FOREIGN KEY(project_id,session_id,turn_id) REFERENCES group_turn_observation(project_id,session_id,turn_id),
  FOREIGN KEY(project_id,practice_id) REFERENCES group_practice(project_id,practice_id),
  CHECK(state='open' OR (cause IS NOT NULL AND answered_by IS NOT NULL AND answered_at IS NOT NULL AND ((practice_id IS NULL)<>(no_practice_reason IS NULL)))),
  CHECK(state='answered' OR (cause IS NULL AND practice_id IS NULL AND no_practice_reason IS NULL AND answered_at IS NULL))
);
CREATE INDEX group_takeover_open ON group_takeover(project_id,session_id,observed_at) WHERE state='open';
CREATE INDEX group_takeover_group ON group_takeover(project_id,group_id,observed_at);
CREATE TRIGGER group_takeover_no_delete BEFORE DELETE ON group_takeover FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();
