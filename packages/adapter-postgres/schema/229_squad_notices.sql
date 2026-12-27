-- A squad's leader hears of the squad's work first. What the leader leaves lying, passes on, or cannot be reached for becomes a notice of its own
-- to the coordinator: `squad_raised`, one per notice (source_event_id is that notice's id, so the unique key keeps it at one). The leader's stays the leader's.
ALTER TABLE leader_result_notice DROP CONSTRAINT leader_result_notice_kind_check;
ALTER TABLE leader_result_notice ADD CONSTRAINT leader_result_notice_kind_check CHECK (kind IN
  ('task_todo','delivery','observation','observation_used','observation_failed','task_question','task_blocker',
   'run_without_submission','run_submission_blocked','task_attention','acceptance_blocked',
   'line_entry_suspended','line_confirmation_returned','direct_dispatch_blocked','direct_circuit_open','schedule_skips_escalated',
   'session_repeated_failure','check_not_started','condition_failed_repeatedly','rework_not_converging','review_needs_owner',
   'close_ready','check_not_recorded','squad_raised'));
DROP INDEX leader_result_notice_level_idx;
ALTER TABLE leader_result_notice DROP COLUMN level;
ALTER TABLE leader_result_notice ADD COLUMN level text GENERATED ALWAYS AS (CASE WHEN kind IN
  ('acceptance_blocked','run_submission_blocked','run_without_submission','task_question','task_blocker','observation_failed','line_entry_suspended',
   'direct_dispatch_blocked','direct_circuit_open','session_repeated_failure','check_not_started',
   'condition_failed_repeatedly','rework_not_converging','review_needs_owner','check_not_recorded','squad_raised')
  THEN 'immediate' ELSE 'digest' END) STORED;
CREATE INDEX leader_result_notice_level_idx ON leader_result_notice(project_id,level,occurred_at);

-- Whose packet it is: the squad's name when it went to that squad's leader, null when it went to the coordinator (every packet before this).
-- Without it a notice an earlier coordinator Session read and never decided about could not be told from one a leader left lying.
ALTER TABLE leader_notice_packet ADD COLUMN squad text CHECK (length(btrim(squad)) > 0);
CREATE INDEX leader_notice_packet_squad ON leader_notice_packet(project_id) WHERE squad IS NOT NULL;
