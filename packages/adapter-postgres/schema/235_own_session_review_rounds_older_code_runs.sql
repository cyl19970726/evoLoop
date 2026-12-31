-- What a review found goes back to the Session that wrote it, and is looked at again once that has changed it, three times at most
-- (docs/architecture/own-sessions.md, 让它改). Additive only.
ALTER TABLE own_session_review
  ADD COLUMN round integer NOT NULL DEFAULT 1 CHECK (round BETWEEN 1 AND 3),
  -- Begun by the service, after the changes the one before asked for.
  ADD COLUMN by_itself boolean NOT NULL DEFAULT false,
  -- The words that took the findings back, by their ID at the seat; the round that comes after them, and the files as they were when they were said.
  ADD COLUMN fix_message_id uuid,
  ADD COLUMN fix_state text CHECK (fix_state IN ('asked','over')),
  ADD COLUMN fix_round integer CHECK (fix_round BETWEEN 2 AND 3),
  ADD COLUMN fix_tree text,
  -- Why it went no further by itself.
  ADD COLUMN rest text CHECK (rest IN ('unchanged','stopped','failed','limit')),
  ADD CONSTRAINT own_session_review_fix CHECK ((fix_state IS NULL) = (fix_message_id IS NULL) AND (fix_state IS NULL) = (fix_round IS NULL)),
  ADD CONSTRAINT own_session_review_fix_after CHECK (fix_state IS NULL OR state = 'done');
CREATE INDEX own_session_review_fixing ON own_session_review(project_id) WHERE fix_state = 'asked';
