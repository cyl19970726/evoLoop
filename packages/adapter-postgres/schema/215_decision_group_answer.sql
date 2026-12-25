-- 群里作答 (docs/product/decisions-and-authority.md, 群里作答): the asked identity answered an open decision request in a group, and someone
-- else recorded it. The recorder only points at the message (an incoming message by its cursor, or a message the asked identity sent itself
-- through the send gate); the service reads who wrote it and what it says from the group's own records and decides which request it answers.
-- Additive only: every request answered before keeps answer_relay null (answered by the identity itself through the service).

-- On the stored group messages: when the message itself was written (wx-cli message.create_time; null when the event did not say), and whether
-- it came from a plain read command whose whole output was one page. Only a verified message can answer a request; one without its own time
-- can answer only by naming the request's short id. Rows stored before this have neither (null, false).
ALTER TABLE group_incoming_message
  ADD COLUMN sent_at timestamptz,
  ADD COLUMN verified boolean NOT NULL DEFAULT false;

-- A stored message stays as it was, with one exception: a row first read by a read that was not plain (saved to a file, piped, chained) is
-- verified once by a later plain read of the same message. That read's sender, text and sent time replace the first read's, and the row is
-- marked verified. When the observer first saw it (seen_at) and when it was first read (read_at) stay as they were. A verified row never
-- changes again.
DROP TRIGGER group_incoming_message_immutable ON group_incoming_message;
CREATE FUNCTION guard_group_incoming_message() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT OLD.verified AND NEW.verified AND NEW.project_id = OLD.project_id AND NEW.group_id = OLD.group_id AND NEW.cursor = OLD.cursor
    AND NEW.seen_at = OLD.seen_at AND NEW.read_at IS NOT DISTINCT FROM OLD.read_at THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'group_incoming_message is immutable except for its one verification by a plain read' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER group_incoming_message_guard BEFORE UPDATE ON group_incoming_message FOR EACH ROW EXECUTE FUNCTION guard_group_incoming_message();

-- A fourth category, routine (普通事项: no money, nothing said outside in the user's name, nothing irreversible): the only one a group answer
-- settles. Requests marked before keep their category; an unmarked one stays unmarked (and is not answerable in a group).
ALTER TABLE decision_request DROP CONSTRAINT decision_request_category_check,
  ADD CONSTRAINT decision_request_category_check CHECK (category IN ('spend','outbound','irreversible','routine'));

-- On the request: who answered where and who recorded it. Only an answered request carries it.
ALTER TABLE decision_request
  ADD COLUMN answer_relay jsonb CHECK (answer_relay IS NULL OR jsonb_typeof(answer_relay) = 'object'),
  ADD CONSTRAINT decision_request_relay_answered CHECK (answer_relay IS NULL OR state = 'answered');

-- One submission per group message: the same message pointed at again returns this row. waiting: the message is not in the group's records yet
-- (the read that showed it is stored when its Turn settles); answered: it closed request_id; clarify: it fits several requests and waits for the
-- reply to one 是指哪一条 question (asked_in: the submission whose question that is, itself when it asked); resolved: such a reply settled it;
-- lapsed: its question went unanswered for a day, or every request it listed closed; refused: it answers nothing, refusal_code says why.
CREATE TABLE decision_group_answer (
  project_id uuid NOT NULL, claim_id uuid NOT NULL,
  group_id uuid NOT NULL,
  evidence_kind text NOT NULL CHECK (evidence_kind IN ('incoming','outbound')),
  evidence_ref text NOT NULL CHECK (length(evidence_ref) BETWEEN 1 AND 200),
  request_ref text CHECK (request_ref IS NULL OR length(request_ref) BETWEEN 1 AND 64),
  submitted_by text NOT NULL CHECK (length(btrim(submitted_by)) BETWEEN 1 AND 240),
  submitted_at timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN ('waiting','answered','clarify','resolved','lapsed','refused')),
  -- The identity the group's registration binds the sender to (or the send gate records as the sender), and its label there.
  speaker_actor_id text CHECK (speaker_actor_id IS NULL OR length(btrim(speaker_actor_id)) BETWEEN 1 AND 240),
  speaker_label text CHECK (speaker_label IS NULL OR length(speaker_label) <= 100),
  message_at timestamptz,
  request_id uuid,
  answer text CHECK (answer IS NULL OR length(answer) <= 4000),
  candidates uuid[] NOT NULL DEFAULT '{}',
  answer_text text CHECK (answer_text IS NULL OR length(answer_text) <= 4000),
  -- The one line to send to the group: the 是指哪一条 question of a clarify that asked it, or the hint of a refusal (at most one a day per person and request).
  question text CHECK (question IS NULL OR length(question) <= 2000),
  asked_in uuid,
  resolved_by uuid,
  -- Pointed at again after MESSAGE_NOT_VERIFIED (re-read by a plain read since): the same row starts over as waiting, one more attempt.
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts BETWEEN 1 AND 5),
  -- While waiting: what for. message: not in the group's records yet; plain_read: there, but not yet read by a plain read of this group.
  waiting_for text CHECK (waiting_for IS NULL OR waiting_for IN ('message','plain_read')),
  refusal_code text CHECK (refusal_code IS NULL OR refusal_code ~ '^[A-Z][A-Z_]{1,63}$'),
  refusal_message text CHECK (refusal_message IS NULL OR length(refusal_message) <= 500),
  settled_at timestamptz,
  -- Settled after the submission returned (by the harness, once the message was stored): the recorder is told once.
  notice_needed boolean NOT NULL DEFAULT false,
  notice_message_id uuid, noticed_at timestamptz,
  notice_refusal text CHECK (notice_refusal IS NULL OR length(notice_refusal) <= 500),
  version integer NOT NULL CHECK (version > 0),
  PRIMARY KEY (project_id, claim_id),
  UNIQUE (project_id, group_id, evidence_kind, evidence_ref),
  FOREIGN KEY (project_id, group_id) REFERENCES message_group(project_id, group_id),
  FOREIGN KEY (project_id, request_id) REFERENCES decision_request(project_id, request_id),
  CHECK ((state = 'waiting') = (settled_at IS NULL)),
  CHECK (state <> 'answered' OR (request_id IS NOT NULL AND answer IS NOT NULL AND speaker_actor_id IS NOT NULL)),
  CHECK (state <> 'clarify' OR (asked_in IS NOT NULL AND cardinality(candidates) > 0 AND answer_text IS NOT NULL)),
  CHECK (state <> 'resolved' OR resolved_by IS NOT NULL),
  CHECK (state <> 'refused' OR refusal_code IS NOT NULL)
);
-- At most one 是指哪一条 question waits per group and speaker: a second unclear answer joins it instead of asking again.
CREATE UNIQUE INDEX decision_group_answer_one_question ON decision_group_answer(project_id, group_id, speaker_actor_id)
  WHERE state = 'clarify' AND asked_in = claim_id;
CREATE INDEX decision_group_answer_waiting ON decision_group_answer(project_id, group_id) WHERE state = 'waiting';
CREATE INDEX decision_group_answer_notice ON decision_group_answer(project_id) WHERE notice_needed AND noticed_at IS NULL AND notice_refusal IS NULL;
