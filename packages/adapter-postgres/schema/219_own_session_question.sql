-- What the owner asked the team from an own Session, and what came back. Only the owner reads it (own-sessions.ts, ownOpeners).
-- The words themselves are an ordinary message at the seat asked, under another, random ID: nothing on the team's side names the
-- own Session, and nothing there leads to this row.
CREATE TABLE own_session_question (
  project_id uuid NOT NULL,
  question_id uuid NOT NULL,
  own_session_id uuid NOT NULL,
  seat_id uuid NOT NULL,
  team_message_id uuid NOT NULL,
  -- The seat answered a chat group when it was asked. Kept, so that the opening line of these words stays the same when they are sent again.
  to_group boolean NOT NULL,
  content text NOT NULL,
  documents jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(documents) = 'array'),
  asked_at timestamptz NOT NULL,
  -- Null until the one Turn that took the question is over. What is written then is not changed again.
  outcome text CHECK (outcome IN ('answered','silent','failed','too_long','withdrawn')),
  answer text,
  answered_by text,
  answered_at timestamptz,
  -- Other words joined that Turn, so the answer may be to them as well.
  mixed boolean NOT NULL DEFAULT false,
  -- The words of the owner that carried this answer to the agent of the own Session.
  given_to uuid,
  PRIMARY KEY (project_id, question_id),
  UNIQUE (project_id, team_message_id),
  FOREIGN KEY (project_id, own_session_id) REFERENCES own_session(project_id, own_session_id),
  FOREIGN KEY (project_id, seat_id) REFERENCES agent_seat(project_id, seat_id),
  FOREIGN KEY (project_id, team_message_id) REFERENCES agent_seat_message(project_id, message_id),
  CHECK (question_id <> team_message_id),
  CHECK ((outcome IS NULL) = (answered_at IS NULL)),
  CHECK ((outcome IS NOT DISTINCT FROM 'answered') = (answer IS NOT NULL))
);
CREATE INDEX own_session_question_of ON own_session_question(project_id, own_session_id, asked_at);
CREATE INDEX own_session_question_waiting ON own_session_question(project_id, question_id) WHERE outcome IS NULL;

ALTER TABLE own_session_operation DROP CONSTRAINT own_session_operation_action_check;
ALTER TABLE own_session_operation ADD CONSTRAINT own_session_operation_action_check
  CHECK (action IN ('create','retry','rename','resume','end','pull_request','ask'));
