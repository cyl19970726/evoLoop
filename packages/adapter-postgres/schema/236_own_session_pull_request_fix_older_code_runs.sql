-- An own Session is asked to make the checks of its pull request pass, or to take in the main line it conflicts with
-- (docs/architecture/own-sessions.md, 让它去修、让它解决冲突). One row each time it was told; three times at most for one press. Additive only.
CREATE TABLE own_session_pull_request_fix (
  project_id uuid NOT NULL,
  -- The words that told it, by their ID at the seat.
  fix_id uuid NOT NULL,
  own_session_id uuid NOT NULL,
  pull_request_number integer NOT NULL CHECK (pull_request_number > 0),
  what text NOT NULL CHECK (what IN ('checks','conflict')),
  -- Which run of the checks comes of it.
  round integer NOT NULL CHECK (round BETWEEN 2 AND 3),
  state text NOT NULL CHECK (state IN ('changing','checking','over')),
  -- The commit something was wrong with, and the one that came of it.
  from_head text NOT NULL,
  head text,
  -- Why it went no further by itself.
  rest text CHECK (rest IN ('unchanged','stopped','failed','limit','gone','unseen')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, fix_id),
  FOREIGN KEY (project_id, own_session_id) REFERENCES own_session(project_id, own_session_id),
  CHECK (state <> 'checking' OR head IS NOT NULL),
  CHECK (rest IS NULL OR state = 'over')
);
CREATE INDEX own_session_pull_request_fix_of ON own_session_pull_request_fix(project_id, own_session_id, created_at DESC);
-- One at a time for each Session.
CREATE UNIQUE INDEX own_session_pull_request_fix_under_way ON own_session_pull_request_fix(project_id, own_session_id) WHERE state <> 'over';
