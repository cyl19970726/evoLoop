-- The owner's own Sessions (docs/architecture/own-sessions.md). Each is a seat of kind `own`, so talking to it reuses the seat
-- messages and timeline; it is not a team member, and neither is the fixed Role its Sessions carry.
-- Additive only: every seat that existed before is a team seat.
ALTER TABLE agent_seat ADD COLUMN kind text NOT NULL DEFAULT 'team' CHECK (kind IN ('team','own'));

-- The one Role per runtime that own Sessions run under. Everything that lists the team's Roles or Sessions leaves these out.
CREATE TABLE own_session_role (
  project_id uuid NOT NULL,
  runtime_provider text NOT NULL CHECK (runtime_provider IN ('codex','claude')),
  role_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY(project_id, runtime_provider),
  UNIQUE(project_id, role_id),
  FOREIGN KEY(project_id, role_id) REFERENCES role_definition(project_id, role_id)
);

CREATE TABLE own_session (
  project_id uuid NOT NULL,
  own_session_id uuid NOT NULL,
  seat_id uuid NOT NULL,
  -- The Session the seat has, or is about to get. It changes only when a Session could not be created and another is made.
  session_id uuid NOT NULL,
  role_id uuid NOT NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
  mode text NOT NULL CHECK (mode IN ('branch_new','branch_existing','look','talk')),
  repository_id text,
  repository_name text,
  repository_path text,
  -- The branch this Session works on; null when it only looks or only talks.
  branch text,
  -- What was checked out to make the worktree, and the commit it was at.
  base_ref text,
  base_commit text,
  cwd text NOT NULL,
  model text NOT NULL,
  model_name text NOT NULL,
  runtime_provider text NOT NULL CHECK (runtime_provider IN ('codex','claude')),
  state text NOT NULL CHECK (state IN ('preparing','open','kept','ending','ended','failed')),
  problem text,
  -- How it is being ended, so that a restart carries on.
  end_how text CHECK (end_how IN ('pull_request','discard','plain')),
  -- What the working tree held when the owner chose it; anything written after that stops the ending.
  end_tree text,
  -- The worktree is being taken away: what was to be kept is kept, and is not saved a second time.
  removing boolean NOT NULL DEFAULT false,
  -- The working tree and branch are made and `prepare` has run.
  prepared boolean NOT NULL DEFAULT false,
  first_message_id uuid NOT NULL,
  owner_actor_id text NOT NULL CHECK (length(btrim(owner_actor_id)) > 0),
  -- The message asking for a pull request, while its answer is awaited.
  pull_request_message_id uuid,
  pull_request_number integer,
  pull_request_url text,
  pull_request_state text CHECK (pull_request_state IN ('open','merged','closed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL,
  last_at timestamptz NOT NULL,
  PRIMARY KEY(project_id, own_session_id),
  UNIQUE(project_id, seat_id),
  UNIQUE(project_id, session_id),
  FOREIGN KEY(project_id, seat_id) REFERENCES agent_seat(project_id, seat_id),
  FOREIGN KEY(project_id, role_id) REFERENCES role_definition(project_id, role_id)
);
CREATE INDEX own_session_recent ON own_session(project_id, last_at DESC);
-- A client reads an own Session again on the event of its seat.
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON own_session
  FOR EACH ROW EXECUTE FUNCTION project_event_object('seat','seat_id','-','session_id');

-- One row per write request, so that a repeat of it is answered and not done again.
CREATE TABLE own_session_operation (
  project_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  own_session_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('create','retry','rename','resume','end','pull_request')),
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL,
  PRIMARY KEY(project_id, operation_id),
  FOREIGN KEY(project_id, own_session_id) REFERENCES own_session(project_id, own_session_id)
);
CREATE TRIGGER own_session_operation_immutable BEFORE UPDATE OR DELETE ON own_session_operation
  FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();
