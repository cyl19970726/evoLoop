ALTER TABLE ops_alert DROP CONSTRAINT ops_alert_kind_check;
ALTER TABLE ops_alert ADD CONSTRAINT ops_alert_kind_check
  CHECK(kind IN ('provider_hold','stall','scheduling_stall','leader_session_ambiguous'));
CREATE UNIQUE INDEX ops_alert_open_leader_ambiguity ON ops_alert(project_id)
  WHERE kind='leader_session_ambiguous' AND state='open';

-- Pin the original message, operation and text for each intended requirements Session.
CREATE TABLE leader_recipient_alert_delivery (
  project_id uuid NOT NULL, alert_key text NOT NULL, session_id uuid NOT NULL, actor_id text NOT NULL,
  content text NOT NULL, message_id uuid NOT NULL DEFAULT gen_random_uuid(),
  operation_id uuid NOT NULL DEFAULT gen_random_uuid(), posted_at timestamptz, rejection text,
  PRIMARY KEY (project_id,alert_key,session_id),
  UNIQUE (project_id,operation_id), UNIQUE (project_id,message_id),
  FOREIGN KEY (project_id,alert_key) REFERENCES ops_alert(project_id,alert_key),
  FOREIGN KEY (project_id,session_id) REFERENCES runtime_session(project_id,session_id)
);
