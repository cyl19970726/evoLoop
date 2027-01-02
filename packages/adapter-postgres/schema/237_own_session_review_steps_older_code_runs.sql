-- What whoever looked at the changes of an own Session did, step by step (docs/architecture/own-sessions.md, 看它怎么审的). Additive only.
-- False for what was looked at before, or by an older version of the service: nothing is kept of it, which is not the same as nothing done.
ALTER TABLE own_session_review ADD COLUMN steps_kept boolean NOT NULL DEFAULT false;
CREATE TABLE own_session_review_step (
  project_id uuid NOT NULL,
  review_id uuid NOT NULL,
  n integer NOT NULL CHECK (n > 0),
  -- Grows with every write to the steps of one review: a reader asks for what was written after the last it knows.
  written integer NOT NULL CHECK (written > 0),
  -- OwnSessionReviewStep of packages/contracts, without credentials; and what only the reader of this one step gets, cut.
  step jsonb NOT NULL CHECK (jsonb_typeof(step) = 'object'),
  detail jsonb,
  PRIMARY KEY (project_id, review_id, n),
  FOREIGN KEY (project_id, review_id) REFERENCES own_session_review(project_id, review_id)
);
CREATE INDEX own_session_review_step_written ON own_session_review_step(project_id, review_id, written);
