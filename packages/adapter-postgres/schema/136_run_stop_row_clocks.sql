-- A millisecond stop request can precede a related row's microsecond update.
-- Keep 079's stop and supersession times, but never move either row clock back.
CREATE OR REPLACE FUNCTION runtime_run_stop_effects() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE ordinary_run_submission SET state='rejected',reason='RUN_STOPPED',version=version+1,
      updated_at_utc=GREATEST(updated_at_utc,NEW.stop_requested_at)
    WHERE project_id=NEW.project_id AND run_id=NEW.run_id AND state IN ('submitted','blocked');
  UPDATE session_message SET superseded_at=NEW.stop_requested_at,superseded_by_run=NEW.run_id,
      blocked_reason='SUPERSEDED: its Task Run was stopped on request ('||left(NEW.stop_reason,300)||'); the sender cancels or confirms it',
      version=version+1,updated_at=GREATEST(updated_at,NEW.stop_requested_at)
    WHERE project_id=NEW.project_id AND session_id=NEW.session_id AND context_task_id=NEW.task_id AND state='queued'
      AND superseded_at IS NULL;
  RETURN NEW;
END $$;
