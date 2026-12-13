-- Only an explicit wx-cli no-claim receipt can reopen an attempt. Keep the original identity pin.
ALTER TABLE connector_claim_attempt
  ADD COLUMN retry_allowed boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT connector_claim_retry_is_unobserved CHECK (NOT retry_allowed OR observed_at IS NULL);
