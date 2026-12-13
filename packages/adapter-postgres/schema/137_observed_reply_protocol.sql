-- Null metadata is the original protocol. Never infer a publisher or upgrade an old claim.
ALTER TABLE connector_claim_attempt
  ADD COLUMN observed_pin jsonb,
  ADD COLUMN claim_token_hash text,
  ADD CONSTRAINT connector_claim_observed_pin CHECK (
    (observed_pin IS NULL AND claim_token_hash IS NULL) OR
    (observed_pin IS NOT NULL AND (
      jsonb_typeof(observed_pin)='object' AND observed_pin->>'protocol'='observed-v1'
      AND observed_pin->>'applicationId' ~ '^[A-Za-z][A-Za-z0-9_-]{0,39}$'
      AND observed_pin->>'conversationId' ~ '^[0-9a-f]{32}$'
      AND observed_pin->>'connectionId' ~ '^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$'
      AND observed_pin->>'threadId' ~ '^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$'
      AND observed_pin->>'policyHash' ~ '^[0-9a-f]{64}$'
      AND ((observed_at IS NULL AND claim_token_hash IS NULL)
        OR (observed_at IS NOT NULL AND claim_token_hash ~ '^[0-9a-f]{64}$'))
    ) IS TRUE));
CREATE UNIQUE INDEX connector_claim_observed_source ON connector_claim_attempt
  ((observed_pin->>'connectionId'),(observed_pin->>'conversationId'),delivery_id) WHERE observed_pin IS NOT NULL;
CREATE UNIQUE INDEX connector_claim_observed_publisher ON connector_claim_attempt
  ((observed_pin->>'applicationId'),(observed_pin->>'conversationId'),delivery_id) WHERE observed_pin IS NOT NULL;

ALTER TABLE connector_delivery_decision ADD COLUMN observed_reply jsonb,
  ADD CONSTRAINT connector_decision_observed_identity CHECK (observed_reply IS NULL OR (
    jsonb_typeof(observed_reply)='object' AND observed_reply->>'protocol'='observed-v1'
    AND decision='reply' AND request_id='reply-'||conversation_id||'-'||delivery_id::text
    AND observed_reply->>'applicationId' ~ '^[A-Za-z][A-Za-z0-9_-]{0,39}$'
    AND observed_reply->>'creationId' ~ '^[0-9a-f]{32}$'
    AND observed_reply->>'turnId' ~ '^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$'
    AND observed_reply->>'threadId' ~ '^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$'
    AND observed_reply->>'policyHash' ~ '^[0-9a-f]{64}$'
    AND observed_reply->>'claimTokenHash' ~ '^[0-9a-f]{64}$'
    AND observed_reply->>'transportTokenHash' ~ '^[0-9a-f]{64}$'
    AND observed_reply->>'sourcesHash' ~ '^[0-9a-f]{64}$'
  ) IS TRUE);
CREATE UNIQUE INDEX connector_decision_observed_origin ON connector_delivery_decision
  ((observed_reply->>'applicationId'),conversation_id,delivery_id) WHERE observed_reply IS NOT NULL;
CREATE UNIQUE INDEX connector_decision_observed_creation ON connector_delivery_decision
  ((observed_reply->>'creationId')) WHERE observed_reply IS NOT NULL;

-- A legacy row cannot be relabelled as a new creation. Preserve original intent and
-- the one permitted direction through each pre-write checkpoint.
CREATE FUNCTION protect_connector_reply_origin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='connector_claim_attempt' THEN
    IF NEW.observed_pin IS DISTINCT FROM OLD.observed_pin OR
      (OLD.observed_pin IS NOT NULL AND (OLD.observed_at IS NOT NULL OR
        ROW(NEW.project_id,NEW.binding_id,NEW.delivery_id,NEW.route_version,NEW.attempted_at)
        IS DISTINCT FROM ROW(OLD.project_id,OLD.binding_id,OLD.delivery_id,OLD.route_version,OLD.attempted_at))) THEN
      RAISE EXCEPTION 'connector claim identity is immutable' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.observed_reply IS DISTINCT FROM OLD.observed_reply OR
    (OLD.observed_reply IS NOT NULL AND (
      (to_jsonb(NEW)-'state'-'updated_at') IS DISTINCT FROM (to_jsonb(OLD)-'state'-'updated_at')
      OR NOT ((OLD.state='prepared' AND NEW.state='attempted') OR
        (OLD.state='attempted' AND NEW.state='observed') OR
        (OLD.state='observed' AND NEW.state='complete_attempted') OR
        (OLD.state='complete_attempted' AND NEW.state='complete_unknown') OR
        (OLD.state IN ('complete_attempted','complete_unknown') AND NEW.state='completed')))) THEN
    RAISE EXCEPTION 'connector reply identity or transition is invalid' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER connector_claim_pin_guard BEFORE UPDATE ON connector_claim_attempt
  FOR EACH ROW EXECUTE FUNCTION protect_connector_reply_origin();
CREATE TRIGGER connector_reply_origin_guard BEFORE UPDATE ON connector_delivery_decision
  FOR EACH ROW EXECUTE FUNCTION protect_connector_reply_origin();
CREATE TRIGGER connector_claim_observed_retain BEFORE DELETE ON connector_claim_attempt
  FOR EACH ROW WHEN (OLD.observed_pin IS NOT NULL) EXECUTE FUNCTION deny_immutable_change();
CREATE TRIGGER connector_reply_observed_retain BEFORE DELETE ON connector_delivery_decision
  FOR EACH ROW WHEN (OLD.observed_reply IS NOT NULL) EXECUTE FUNCTION deny_immutable_change();
