-- Another AI looks at what an own Session changed (docs/architecture/own-sessions.md, 请另一个 AI 审). One row each time it was asked to. Additive only.
CREATE TABLE own_session_review (
  project_id uuid NOT NULL,
  review_id uuid NOT NULL,
  own_session_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('waiting','looking','done','failed','stopped')),
  runtime_provider text NOT NULL CHECK (runtime_provider IN ('codex','claude')),
  model text NOT NULL,
  model_name text NOT NULL,
  -- The tree of the working copy it looked at, committed or not.
  tree text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  files_read integer,
  commands_run integer,
  -- [{id, says, how, file, line, text, skipped}]
  findings jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(findings) = 'array'),
  untried jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(untried) = 'array'),
  problem text,
  created_at timestamptz NOT NULL,
  ended_at timestamptz,
  PRIMARY KEY (project_id, review_id),
  FOREIGN KEY (project_id, own_session_id) REFERENCES own_session(project_id, own_session_id),
  CHECK ((state IN ('waiting','looking')) = (ended_at IS NULL)),
  CHECK (state <> 'done' OR tree IS NOT NULL)
);
CREATE INDEX own_session_review_of ON own_session_review(project_id, own_session_id, created_at DESC);
-- One at a time for each Session.
CREATE UNIQUE INDEX own_session_review_under_way ON own_session_review(project_id, own_session_id) WHERE ended_at IS NULL;
