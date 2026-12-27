-- 群助手 harness, part 5 (docs/architecture/group-assistant-harness.md §5.6): when the messages a group assistant sent past the send gate were sent, so
-- that how long a group waits for its first word can be told. One time for each such command of the Turn that ended well (exit code 0), when it began;
-- when it ended where the runtime says only that, and NULL within where it says neither. NULL altogether: the Turn was unreadable, or observed before
-- this. bypass_sends stays the count of all of them, whatever became of them. The release before neither reads nor writes it, and leaves it NULL.
ALTER TABLE group_turn_observation
  ADD COLUMN bypass_sent_at timestamptz[],
  ADD CONSTRAINT group_turn_observation_bypass_sent_at CHECK(bypass_sent_at IS NULL OR (read_state='read' AND cardinality(bypass_sent_at)<=COALESCE(bypass_sends,0)));
