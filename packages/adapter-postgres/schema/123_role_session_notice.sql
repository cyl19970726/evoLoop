-- Each row reserves one ordinary message ID. Only the coordinator may post it through
-- the usual sender/recipient grants. Reserving an ID is not a delivery receipt.
CREATE TABLE role_session_notice (
  project_id uuid NOT NULL, role_id uuid NOT NULL, session_id uuid NOT NULL, revision_id uuid NOT NULL,
  message_id uuid NOT NULL DEFAULT gen_random_uuid(), initial boolean NOT NULL,
  eligible boolean NOT NULL DEFAULT true, delivered_at timestamptz,
  PRIMARY KEY(project_id, session_id, revision_id), UNIQUE(project_id, message_id),
  FOREIGN KEY(project_id, session_id) REFERENCES role_session_binding(project_id, session_id),
  FOREIGN KEY(project_id, role_id, revision_id) REFERENCES role_revision(project_id, role_id, revision_id)
);

-- The binding pins the initial description. A later candidate does not replace the last
-- accepted one. An administrative revision for a different Session is not a new acceptance.
CREATE VIEW session_effective_role_description AS
SELECT b.project_id, b.session_id, b.role_id, accepted.revision_id, accepted.version
FROM role_session_binding b
CROSS JOIN LATERAL (
  SELECT r.revision_id, r.version FROM role_revision r
  WHERE r.project_id=b.project_id AND r.role_id=b.role_id AND r.state IN ('active','trial')
    AND (r.revision_id=b.role_revision_id
      OR EXISTS (SELECT 1 FROM role_decision d WHERE d.project_id=r.project_id AND d.role_id=r.role_id
        AND d.revision_id=r.revision_id AND d.decision='accept-trial')
      OR EXISTS (SELECT 1 FROM role_trial_review v WHERE v.project_id=r.project_id AND v.role_id=r.role_id
        AND v.revision_id=r.revision_id AND v.decision IN ('activate','continue-trial')))
  ORDER BY r.version DESC LIMIT 1
) accepted;

-- The coordinator selects pending work before posting through the ordinary command.
-- Recheck eligibility inside that command's project-locked transaction after any intervening recovery.
CREATE FUNCTION validate_role_notice_post() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM role_session_notice n WHERE n.project_id=NEW.project_id AND n.message_id=NEW.message_id
    AND (NOT n.eligible OR n.session_id IS DISTINCT FROM NEW.session_id)) THEN
    RAISE EXCEPTION 'role notice recipient or readiness changed' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER role_notice_recipient BEFORE INSERT ON session_message
  FOR EACH ROW EXECUTE FUNCTION validate_role_notice_post();

CREATE FUNCTION queue_bound_role_description() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO role_session_notice(project_id,role_id,session_id,revision_id,initial)
  VALUES(NEW.project_id,NEW.role_id,NEW.session_id,NEW.role_revision_id,true);
  RETURN NEW;
END $$;
CREATE TRIGGER role_notice_binding AFTER INSERT ON role_session_binding
  FOR EACH ROW EXECUTE FUNCTION queue_bound_role_description();

CREATE FUNCTION queue_accepted_role_description() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO role_session_notice(project_id,role_id,session_id,revision_id,initial)
  SELECT b.project_id,b.role_id,b.session_id,NEW.revision_id,false FROM role_session_binding b
    JOIN runtime_session s USING(project_id,session_id)
    WHERE b.project_id=NEW.project_id AND b.role_id=NEW.role_id AND s.state='ready'
    ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER role_notice_accept AFTER INSERT ON role_decision FOR EACH ROW
  WHEN (NEW.decision='accept-trial') EXECUTE FUNCTION queue_accepted_role_description();
CREATE TRIGGER role_notice_review AFTER INSERT ON role_trial_review FOR EACH ROW
  WHEN (NEW.decision IN ('activate','continue-trial')) EXECUTE FUNCTION queue_accepted_role_description();

CREATE FUNCTION reconcile_ready_role_description() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE role_session_notice SET eligible=false WHERE project_id=NEW.project_id AND session_id=NEW.session_id AND eligible;
  IF NEW.state='ready' THEN
    INSERT INTO role_session_notice(project_id,role_id,session_id,revision_id,initial)
    SELECT project_id,role_id,session_id,revision_id,false FROM session_effective_role_description
      WHERE project_id=NEW.project_id AND session_id=NEW.session_id
    ON CONFLICT(project_id,session_id,revision_id) DO UPDATE SET eligible=true;

    -- A message may already be queued when its Session becomes unavailable. Preserve that
    -- original message and withdraw it only if it has not started and a newer revision is due.
    UPDATE session_message m SET state='cancelled', version=m.version+1, updated_at=NEW.updated_at,
      blocked_reason='A newer accepted role description is due after Session recovery'
    FROM role_session_notice n WHERE n.project_id=NEW.project_id AND n.session_id=NEW.session_id
      AND NOT n.eligible AND m.project_id=n.project_id AND m.message_id=n.message_id AND m.state='queued'
      AND NOT EXISTS (SELECT 1 FROM session_message_processing p WHERE p.project_id=m.project_id AND p.message_id=m.message_id);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER role_notice_readiness AFTER UPDATE OF state ON runtime_session FOR EACH ROW
  WHEN (NEW.state IS DISTINCT FROM OLD.state) EXECUTE FUNCTION reconcile_ready_role_description();

INSERT INTO role_session_notice(project_id,role_id,session_id,revision_id,initial)
SELECT e.project_id,e.role_id,e.session_id,e.revision_id,true FROM session_effective_role_description e
  JOIN runtime_session s USING(project_id,session_id) WHERE s.state='ready';

CREATE FUNCTION record_role_notice_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE role_session_notice SET delivered_at=NEW.updated_at WHERE project_id=NEW.project_id
    AND session_id=NEW.session_id AND message_id=NEW.message_id AND delivered_at IS NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER role_notice_native_turn AFTER INSERT OR UPDATE OF native_turn_id ON session_message_processing
  FOR EACH ROW WHEN (NEW.native_turn_id IS NOT NULL) EXECUTE FUNCTION record_role_notice_delivery();
