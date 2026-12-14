-- Only an explicit wx-cli no-claim receipt can reopen an attempt. Keep the original identity pin.
ALTER TABLE connector_claim_attempt
  ADD COLUMN retry_allowed boolean NOT NULL DEFAULT false,
  ADD COLUMN retry_route_version integer CHECK (retry_route_version > route_version),
  ADD COLUMN claim_route_policy jsonb CHECK (jsonb_typeof(claim_route_policy)='object'),
  ADD COLUMN standard_claim_token_hash text CHECK (
    standard_claim_token_hash IS NULL OR
    (observed_pin IS NULL AND observed_at IS NOT NULL AND standard_claim_token_hash ~ '^[0-9a-f]{64}$')),
  ADD CONSTRAINT connector_claim_retry_is_unobserved CHECK (NOT retry_allowed OR observed_at IS NULL);

-- A later version may act only on a proved no-acquisition receipt. Keep the first route version and policy.
CREATE FUNCTION protect_connector_claim_retry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.claim_route_policy IS DISTINCT FROM OLD.claim_route_policy
    OR NEW.route_version <> OLD.route_version
    OR (OLD.claim_route_policy IS NOT NULL AND OLD.observed_at IS NOT NULL AND NEW IS DISTINCT FROM OLD)
    OR (OLD.standard_claim_token_hash IS NOT NULL AND
      NEW.standard_claim_token_hash IS DISTINCT FROM OLD.standard_claim_token_hash)
    OR (NEW.retry_route_version IS DISTINCT FROM OLD.retry_route_version AND
      (NOT OLD.retry_allowed OR NEW.retry_allowed OR NEW.observed_at IS NOT NULL OR
        OLD.claim_route_policy IS NULL OR NEW.retry_route_version IS NULL OR
        NEW.retry_route_version <= COALESCE(OLD.retry_route_version, OLD.route_version))) THEN
    RAISE EXCEPTION 'connector claim retry identity is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER connector_claim_retry_guard BEFORE UPDATE ON connector_claim_attempt
  FOR EACH ROW EXECUTE FUNCTION protect_connector_claim_retry();
