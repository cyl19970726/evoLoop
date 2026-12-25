-- 群助手 harness, part 5 (docs/architecture/group-assistant-harness.md §5.6): the per-turn ledger. What only the Turn's own items show is
-- stored on its observation: platform writes and messages sent to the group directly, around the send gate. Messages through the gate, blocked
-- ones and takeovers are counted from their own tables when the ledger is read, so a send result that arrives after the observation still counts.
-- Observations made before this migration have no value (null), not zero.
ALTER TABLE group_turn_observation
  ADD COLUMN platform_writes integer CHECK(platform_writes IS NULL OR platform_writes>=0),
  ADD COLUMN bypass_sends integer CHECK(bypass_sends IS NULL OR bypass_sends>=0),
  ADD CONSTRAINT group_turn_observation_ledger_unreadable CHECK(read_state='read' OR (COALESCE(platform_writes,0)=0 AND COALESCE(bypass_sends,0)=0));
-- The ledger reads the gate's messages by Session and time, and the takeovers by Turn.
CREATE INDEX group_outbound_session ON group_outbound(project_id,session_id,created_at);
CREATE INDEX group_takeover_turn ON group_takeover(project_id,session_id,turn_id);
