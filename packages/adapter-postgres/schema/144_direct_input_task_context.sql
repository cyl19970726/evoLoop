-- Preserve the authorized source when an insertion becomes an ordinary message.
ALTER TABLE session_direct_input
  ADD COLUMN context_task_id uuid,
  ADD COLUMN context_task_revision_id uuid,
  ADD COLUMN sender_origin text CHECK (sender_origin = 'hub'),
  ADD CHECK ((context_task_id IS NULL) = (context_task_revision_id IS NULL)),
  ADD FOREIGN KEY (project_id,context_task_id,context_task_revision_id)
    REFERENCES task_revision(project_id,task_id,revision_id);

CREATE FUNCTION protect_direct_input_context() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.context_task_id,NEW.context_task_revision_id,NEW.sender_origin)
    IS DISTINCT FROM ROW(OLD.context_task_id,OLD.context_task_revision_id,OLD.sender_origin) THEN
    RAISE EXCEPTION 'direct input context is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER direct_input_context_identity BEFORE UPDATE OF context_task_id,context_task_revision_id,sender_origin
  ON session_direct_input FOR EACH ROW EXECUTE FUNCTION protect_direct_input_context();
