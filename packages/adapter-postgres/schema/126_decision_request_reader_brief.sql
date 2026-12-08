-- Only the request author writes this optional text for the named reader's Today card. Existing requests have no brief.
ALTER TABLE decision_request ADD COLUMN reader_brief jsonb
  CHECK (reader_brief IS NULL OR jsonb_typeof(reader_brief) = 'object');
