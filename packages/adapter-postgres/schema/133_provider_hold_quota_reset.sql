ALTER TABLE runtime_provider_hold ADD COLUMN quota_reset_at timestamptz,
  ADD COLUMN quota_reset_text text;
