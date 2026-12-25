-- A Session whose recovery gate a spent model quota closed, while no provider pause explains it, is its own alert kind: one row per blocked
-- span (key `quota-block:<session>:<cause>`), opened by the alert pump and resolved when the gate opens again. Subject is the Session id.
-- Only the kind check and a unique index change; no row is touched.
ALTER TABLE ops_alert DROP CONSTRAINT ops_alert_kind_check;
ALTER TABLE ops_alert ADD CONSTRAINT ops_alert_kind_check
  CHECK(kind IN ('provider_hold','stall','scheduling_stall','leader_session_ambiguous','session_quota_block'));
CREATE UNIQUE INDEX ops_alert_open_session_quota_block ON ops_alert(project_id,subject) WHERE kind='session_quota_block' AND state='open';
