ALTER TABLE consumer_observation ADD COLUMN condition_review jsonb
  CHECK (condition_review IS NULL OR jsonb_typeof(condition_review) = 'object');
