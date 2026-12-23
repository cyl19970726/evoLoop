-- Agent seats (DEC-072, docs/architecture/agent-seats.md): the chat follows the agent, the Session follows the work.
-- A seat is one resident agent of a Role. It has a current main Session; who held it, from when and why, is only appended.
-- New tables only: a database upgraded to this migration has no seats until someone registers them.
CREATE TABLE agent_seat (
  project_id uuid NOT NULL REFERENCES project(project_id),
  seat_id uuid NOT NULL,
  role_id uuid NOT NULL,
  name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 63),
  current_seq integer NOT NULL DEFAULT 0 CHECK(current_seq >= 0),
  -- Null for a seat that never had a Session, and briefly inside one transaction while two seats exchange Sessions.
  current_session_id uuid,
  operation_id uuid NOT NULL,
  -- Why it was registered, to tell a repeat of the request from another one; null for a seat imported from team history.
  create_reason text,
  created_by text NOT NULL CHECK(length(btrim(created_by)) > 0),
  created_at timestamptz NOT NULL,
  PRIMARY KEY(project_id, seat_id),
  UNIQUE(project_id, name),
  UNIQUE(project_id, operation_id),
  FOREIGN KEY(project_id, role_id) REFERENCES role_definition(project_id, role_id),
  FOREIGN KEY(project_id, current_session_id) REFERENCES runtime_session(project_id, session_id),
  CHECK(current_session_id IS NULL OR current_seq > 0)
);
-- One Session is the main Session of at most one seat.
CREATE UNIQUE INDEX agent_seat_main_session ON agent_seat(project_id, current_session_id) WHERE current_session_id IS NOT NULL;

CREATE TABLE agent_seat_tenure (
  project_id uuid NOT NULL,
  seat_id uuid NOT NULL,
  seq integer NOT NULL CHECK(seq > 0),
  session_id uuid NOT NULL,
  started_at timestamptz NOT NULL,
  actor_id text NOT NULL CHECK(length(btrim(actor_id)) > 0),
  reason text NOT NULL CHECK(length(btrim(reason)) > 0),
  source text NOT NULL CHECK(source IN ('register','assign','team','history')),
  team_version integer,
  operation_id uuid NOT NULL,
  -- What happened to the predecessor's unprocessed messages, and what it had that this Session lacked when it took over.
  transfers jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(transfers) = 'array'),
  missing_grants jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(missing_grants) = 'array'),
  PRIMARY KEY(project_id, seat_id, seq),
  FOREIGN KEY(project_id, seat_id) REFERENCES agent_seat(project_id, seat_id),
  FOREIGN KEY(project_id, session_id) REFERENCES runtime_session(project_id, session_id)
);
CREATE INDEX agent_seat_tenure_session ON agent_seat_tenure(project_id, session_id);
CREATE TRIGGER agent_seat_tenure_immutable BEFORE UPDATE OR DELETE ON agent_seat_tenure
  FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();

-- Words sent to a seat. They are saved here first, so they are not lost when no Session can take them.
CREATE TABLE agent_seat_message (
  project_id uuid NOT NULL,
  seat_id uuid NOT NULL,
  message_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  sender_actor_id text NOT NULL CHECK(length(btrim(sender_actor_id)) > 0),
  sender_origin text CHECK(sender_origin = 'hub'),
  content text NOT NULL CHECK(length(btrim(content)) BETWEEN 1 AND 16000),
  context_task_id uuid,
  context_task_revision_id uuid,
  when_busy text NOT NULL CHECK(when_busy IN ('interject','queue')),
  state text NOT NULL CHECK(state IN ('held','sent','cancelled')),
  delivery text CHECK(delivery IN ('interjected','posted')),
  -- The Session that has the words; null while they are held.
  session_id uuid,
  -- The ordinary message (or interjection) they are in that Session. While held after a move: the ID it will get.
  session_message_id uuid,
  held_code text,
  held jsonb,
  wait_code text CHECK(wait_code IN ('SESSION_BUSY','STEER_UNSUPPORTED','STEER_NOT_GRANTED','PROVIDER_HELD')),
  -- Words moved from a predecessor keep their old place in line.
  ordered_at timestamptz NOT NULL,
  position bigint GENERATED ALWAYS AS IDENTITY,
  version integer NOT NULL CHECK(version > 0),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY(project_id, message_id),
  UNIQUE(project_id, operation_id),
  FOREIGN KEY(project_id, seat_id) REFERENCES agent_seat(project_id, seat_id),
  FOREIGN KEY(project_id, session_id) REFERENCES runtime_session(project_id, session_id),
  FOREIGN KEY(project_id, context_task_id, context_task_revision_id) REFERENCES task_revision(project_id, task_id, revision_id),
  CHECK((context_task_id IS NULL) = (context_task_revision_id IS NULL)),
  CHECK(state <> 'sent' OR (session_id IS NOT NULL AND session_message_id IS NOT NULL AND delivery IS NOT NULL)),
  CHECK(state = 'sent' OR (session_id IS NULL AND delivery IS NULL))
);
CREATE INDEX agent_seat_message_held ON agent_seat_message(project_id, seat_id, ordered_at, position) WHERE state = 'held';
CREATE INDEX agent_seat_message_session ON agent_seat_message(project_id, session_message_id) WHERE session_message_id IS NOT NULL;

-- Project events (migration 199): registering a seat, a change of its Session, a new tenure and words held or sent all say
-- "read this seat again". Only the seat's own row names a Session: its current main one.
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON agent_seat
  FOR EACH ROW EXECUTE FUNCTION project_event_object('seat','seat_id','-','current_session_id');
CREATE TRIGGER project_event_change AFTER INSERT ON agent_seat_tenure
  FOR EACH ROW EXECUTE FUNCTION project_event_object('seat','seat_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON agent_seat_message
  FOR EACH ROW EXECUTE FUNCTION project_event_object('seat','seat_id','-','-');
