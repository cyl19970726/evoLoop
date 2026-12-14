-- Finish in-flight handoffs before replacing the trigger and correcting their old change rows.
LOCK TABLE task_handoff_revision IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE leader_work_change DROP CONSTRAINT leader_work_change_entity_kind_check;
ALTER TABLE leader_work_change ADD CONSTRAINT leader_work_change_entity_kind_check
  CHECK(entity_kind IN ('task','document','assignment','personal_handoff','delivery','observation',
    'closure','run','submission','impact','queue','plan','dependency','review'));

CREATE OR REPLACE FUNCTION record_personal_handoff_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('leader-work:'||NEW.project_id::text,0));
  INSERT INTO leader_work_change(project_id,entity_kind,entity_id,task_id,version,changed_at)
    VALUES(NEW.project_id,'personal_handoff',NEW.task_id,NEW.task_id,NEW.version,NEW.at);
  RETURN NEW;
END $$;

-- Migration 135 logged handoffs as assignments, with exactly the handoff's timestamp.
-- Correct unique matches in place so their original cursor positions are preserved.
-- Identical timestamps for the same Task and version cannot establish which row is which.
UPDATE leader_work_change c SET entity_kind='personal_handoff'
FROM task_handoff_revision h
WHERE c.entity_kind='assignment' AND c.project_id=h.project_id AND c.task_id=h.task_id
  AND c.entity_id=h.task_id AND c.version=h.version AND c.changed_at=h.at
  AND NOT EXISTS (
    SELECT 1 FROM leader_work_change other
    WHERE other.project_id=c.project_id AND other.task_id=c.task_id AND other.entity_id=c.entity_id
      AND other.version=c.version AND other.changed_at=c.changed_at AND other.sequence<>c.sequence
      AND other.entity_kind IN ('assignment','personal_handoff')
  );
