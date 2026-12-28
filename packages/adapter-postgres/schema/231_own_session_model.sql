-- Another model, or how deep it thinks, for an own Session (docs/architecture/own-sessions.md). Additive only: every Session there is goes on with the
-- engine's own default, as it did.
-- How deep it thinks; null is the engine's own default. What it runs with is its execution profile; this is what one that has yet to be made gets.
ALTER TABLE own_session ADD COLUMN effort text;
-- The change asked for last: {from, to, at, refused}. Null once a Turn was answered with it, and while none was asked for.
ALTER TABLE own_session ADD COLUMN model_change jsonb CHECK (model_change IS NULL OR jsonb_typeof(model_change)='object');

ALTER TABLE own_session_operation DROP CONSTRAINT own_session_operation_action_check;
ALTER TABLE own_session_operation ADD CONSTRAINT own_session_operation_action_check
  CHECK (action IN ('create','retry','rename','resume','end','pull_request','ask','model'));
