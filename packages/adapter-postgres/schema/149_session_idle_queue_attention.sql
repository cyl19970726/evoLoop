ALTER TABLE session_attention DROP CONSTRAINT session_attention_check;
ALTER TABLE session_attention ADD CONSTRAINT session_attention_scope_check CHECK (
  (task_id IS NOT NULL AND task_revision_id IS NOT NULL) OR
  (task_id IS NULL AND task_revision_id IS NULL AND cause IN
    ('recovery_blocked','message_unknown','queue_overdue','connection_unavailable','idle_queue'))
);
ALTER TABLE session_stall_incident ADD COLUMN cause_queue_entry_id uuid;
