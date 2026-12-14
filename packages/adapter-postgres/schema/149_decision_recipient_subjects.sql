-- Earlier rows have no evidence of which authority owned the name at creation.
ALTER TABLE decision_request ADD COLUMN recipient_subjects text[];

CREATE FUNCTION protect_decision_recipient() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.recipient_subjects IS DISTINCT FROM OLD.recipient_subjects OR NEW.requested_from IS DISTINCT FROM OLD.requested_from THEN
    RAISE EXCEPTION 'The original decision recipient is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER decision_recipient_immutable BEFORE UPDATE OF recipient_subjects, requested_from ON decision_request
  FOR EACH ROW EXECUTE FUNCTION protect_decision_recipient();
