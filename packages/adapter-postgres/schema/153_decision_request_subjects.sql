-- Earlier rows have no evidence of which authority owned either name at creation.
ALTER TABLE decision_request
  ADD COLUMN recipient_subjects text[],
  ADD COLUMN requester_subject text,
  ADD COLUMN recipient_resolution jsonb CHECK (jsonb_typeof(recipient_resolution) = 'object'),
  DROP CONSTRAINT decision_request_state_check,
  ADD CHECK (state IN ('pending_recipient', 'open', 'answered', 'withdrawn')),
  ADD CHECK (state <> 'pending_recipient' OR (task_id IS NOT NULL AND recipient_resolution IS NULL));

CREATE FUNCTION protect_decision_subjects() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.requested_from IS DISTINCT FROM OLD.requested_from
    OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
    OR NEW.requester_subject IS DISTINCT FROM OLD.requester_subject THEN
    RAISE EXCEPTION 'The original decision participants are immutable';
  END IF;
  IF OLD.state = 'pending_recipient' AND NEW.state = 'open' THEN
    IF NEW.recipient_resolution IS NULL OR COALESCE(cardinality(NEW.recipient_subjects), 0) = 0
      OR NEW.version <> OLD.version + 1
      OR (OLD.recipient_subjects IS NOT NULL AND NEW.recipient_subjects IS DISTINCT FROM OLD.recipient_subjects) THEN
      RAISE EXCEPTION 'Opening a pending review requires a verified original recipient and a recorded resolution';
    END IF;
  ELSIF NEW.recipient_subjects IS DISTINCT FROM OLD.recipient_subjects
    OR NEW.recipient_resolution IS DISTINCT FROM OLD.recipient_resolution
    OR (NEW.state = 'pending_recipient' AND OLD.state <> NEW.state) THEN
    RAISE EXCEPTION 'The original decision recipient is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER decision_subjects_immutable BEFORE UPDATE ON decision_request
  FOR EACH ROW EXECUTE FUNCTION protect_decision_subjects();
