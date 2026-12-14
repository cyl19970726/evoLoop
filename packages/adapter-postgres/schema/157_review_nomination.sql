ALTER TABLE session_message ADD COLUMN review_nominator_class text
  CHECK (review_nominator_class IS NULL OR review_nominator_class IN ('leader','requirements') AND target_kind='owned'
    AND sender_origin IS NULL AND context_task_id IS NOT NULL AND context_task_revision_id IS NOT NULL);

CREATE FUNCTION protect_review_nomination() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.review_nominator_class IS DISTINCT FROM NEW.review_nominator_class OR
    (OLD.review_nominator_class IS NOT NULL AND
      (OLD.content, OLD.sender_actor_id, OLD.context_task_id, OLD.context_task_revision_id, OLD.project_id, OLD.session_id)
      IS DISTINCT FROM
      (NEW.content, NEW.sender_actor_id, NEW.context_task_id, NEW.context_task_revision_id, NEW.project_id, NEW.session_id)) THEN
    RAISE EXCEPTION 'architecture nomination is fixed at posting' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER review_nomination_immutable BEFORE UPDATE ON session_message
  FOR EACH ROW EXECUTE FUNCTION protect_review_nomination();
