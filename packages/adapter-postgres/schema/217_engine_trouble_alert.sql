-- What the engine says about itself in a Session (apps/coordinator/src/runtime/engine-troubles.ts) is told outside the workbench too: that it does not
-- know the model, and that it compacts in circles. Two alert kinds, one row per episode, at most one open for each Session and kind; the subject is
-- the Session id. Only the kind check and a unique index change; no row is touched.
ALTER TABLE ops_alert DROP CONSTRAINT ops_alert_kind_check;
ALTER TABLE ops_alert ADD CONSTRAINT ops_alert_kind_check
  CHECK(kind IN ('provider_hold','stall','scheduling_stall','leader_session_ambiguous','session_quota_block','child_loss_block','child_loss',
    'model_unknown','compacting_in_circles'));
CREATE UNIQUE INDEX ops_alert_open_engine_trouble ON ops_alert(project_id,kind,subject)
  WHERE kind IN ('model_unknown','compacting_in_circles') AND state='open';
