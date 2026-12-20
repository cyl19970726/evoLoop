-- A Task that met every condition task.close checks, while nobody closed it, is one digest Leader notice per Delivery
-- (kind close_ready, source event = the Delivery). A merge leaves no event in this database, so the coordinator finds
-- these Tasks and runs the close rule itself; nothing here closes a Task or changes what closing needs.
ALTER TABLE leader_result_notice DROP CONSTRAINT leader_result_notice_kind_check;
ALTER TABLE leader_result_notice ADD CONSTRAINT leader_result_notice_kind_check CHECK (kind IN
  ('task_todo','delivery','observation','observation_used','observation_failed','task_question','task_blocker',
   'run_without_submission','run_submission_blocked','task_attention','acceptance_blocked',
   'line_entry_suspended','line_confirmation_returned','direct_dispatch_blocked','direct_circuit_open','schedule_skips_escalated',
   'session_repeated_failure','check_not_started','condition_failed_repeatedly','rework_not_converging','review_needs_owner',
   'close_ready'));
