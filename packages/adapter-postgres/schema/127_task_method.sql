-- A Task revision may name its method: the project skill that says how this kind of work is done and accepted,
-- or 'new' for a kind not done before. NULL: no method declared (every revision written before this migration).
ALTER TABLE task_revision ADD COLUMN IF NOT EXISTS method text
  CHECK (method IS NULL OR method ~ '^[a-z0-9][a-z0-9-]{0,63}$');
