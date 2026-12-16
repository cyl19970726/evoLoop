-- A queued ordinary message can become an interjection into the Turn that is running: one direct input names the queued message it carries
-- (from_message_id). The message keeps its place until the native runtime accepts the steer; the acceptance cancels it in the same transaction,
-- so a crash or a lost reply cannot deliver the same words twice, and a refusal leaves it where it was.
ALTER TABLE session_direct_input
  ADD COLUMN from_message_id uuid,
  ADD FOREIGN KEY (project_id,from_message_id) REFERENCES session_message(project_id,message_id),
  ADD CHECK (from_message_id IS NULL OR (mode='steer' AND from_message_id<>input_id));
-- One live interjection per message: a refused one (state 'rejected') does not stop a later try.
CREATE UNIQUE INDEX session_direct_input_one_live_interjection ON session_direct_input(project_id,from_message_id)
  WHERE from_message_id IS NOT NULL AND state<>'rejected';

CREATE FUNCTION protect_direct_input_interjection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.from_message_id IS DISTINCT FROM OLD.from_message_id THEN
    RAISE EXCEPTION 'direct input interjection source is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER direct_input_interjection_identity BEFORE UPDATE OF from_message_id
  ON session_direct_input FOR EACH ROW EXECUTE FUNCTION protect_direct_input_interjection();
