-- What runs on a timer outside the service, remembered (docs/architecture/outside-schedules.md, 记得住): one row for each time it was due. Most of what it is
-- read from keeps only the last run. A row of the state `watched` says since when an entry is looked at; nothing before it is written down.
CREATE TABLE outside_schedule_run (
  project_id uuid NOT NULL REFERENCES project(project_id),
  schedule_id text NOT NULL CHECK(length(schedule_id) BETWEEN 1 AND 64),     -- its id in the list
  due_at timestamptz NOT NULL,                                               -- of one with an interval: when it ran, or should have
  state text NOT NULL CHECK(state IN ('watched','ran','failed','missed','seen','running')),
  seen_at timestamptz, found_at timestamptz NOT NULL,                        -- when it ran, as far as that is said; when the service saw it
  PRIMARY KEY(project_id,schedule_id,due_at)
);
CREATE UNIQUE INDEX outside_schedule_run_watched ON outside_schedule_run(project_id,schedule_id) WHERE state='watched';
-- Told outside the workbench too: that one was missed or went wrong (subject its id), and that the list does not fit any more. At most one open for each.
ALTER TABLE ops_alert DROP CONSTRAINT ops_alert_kind_check;
ALTER TABLE ops_alert ADD CONSTRAINT ops_alert_kind_check
  CHECK(kind IN ('provider_hold','stall','scheduling_stall','leader_session_ambiguous','session_quota_block','child_loss_block','child_loss',
    'model_unknown','compacting_in_circles','outside_schedule','outside_list'));
CREATE UNIQUE INDEX ops_alert_open_outside ON ops_alert(project_id,kind,subject) WHERE kind IN ('outside_schedule','outside_list') AND state='open';
