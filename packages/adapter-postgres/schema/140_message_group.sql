-- 群名册: one row per external chat group (or private chat) an assistant serves, with its own session under the one 群助手 duty. The channel
-- (provider) and 服务对象 (audience) are marks on the group, not duties. Health is the latest day's snapshot from the group's reporter
-- (the doorbell or the connector service): counts only, the messages themselves stay in the channel.
CREATE TABLE message_group (
  project_id uuid NOT NULL, group_id uuid NOT NULL,
  provider text NOT NULL CHECK(provider ~ '^[a-z][a-z0-9_-]{0,31}$'),
  connection_id text NOT NULL CHECK(length(connection_id) BETWEEN 1 AND 128),
  conversation_id text NOT NULL CHECK(length(conversation_id) BETWEEN 1 AND 128),
  label text NOT NULL CHECK(length(btrim(label)) BETWEEN 1 AND 200),
  conversation_kind text NOT NULL CHECK(conversation_kind IN ('group','private')),
  audience text NOT NULL CHECK(audience IN ('agency','customer','internal')),
  owner_actor_id text NOT NULL CHECK(length(btrim(owner_actor_id)) BETWEEN 1 AND 240),
  session_id uuid NOT NULL,
  wake text NOT NULL CHECK(wake IN ('doorbell','connector')),
  reporter_actor_id text CHECK(reporter_actor_id IS NULL OR length(btrim(reporter_actor_id)) BETWEEN 1 AND 240),
  reply_limit_minutes integer NOT NULL CHECK(reply_limit_minutes BETWEEN 1 AND 1440),
  connection_label text CHECK(connection_label IS NULL OR length(btrim(connection_label)) BETWEEN 1 AND 120),
  state text NOT NULL CHECK(state IN ('trial','active','human','paused','retired')),
  trial_until date,
  state_note text CHECK(state_note IS NULL OR length(btrim(state_note)) BETWEEN 1 AND 500),
  changed_by text NOT NULL,
  health jsonb CHECK(health IS NULL OR jsonb_typeof(health)='object'),
  health_reported_at timestamptz, health_reported_by text,
  registered_by text NOT NULL,
  version integer NOT NULL CHECK(version>0),
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
  PRIMARY KEY(project_id,group_id),
  CHECK((health IS NULL) = (health_reported_at IS NULL) AND (health IS NULL) = (health_reported_by IS NULL))
);
-- One live row per conversation and per session: two conversations never share one session's context.
CREATE UNIQUE INDEX message_group_source ON message_group(project_id,provider,connection_id,conversation_id) WHERE state<>'retired';
CREATE UNIQUE INDEX message_group_session ON message_group(project_id,session_id) WHERE state<>'retired';
