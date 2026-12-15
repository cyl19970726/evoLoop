-- 决定请求：答复后送回发起的会话（要求 1、2），到期默认（3），理由可不填（4），卡片标记（6）。
-- 请求记下发起的会话和那一轮；到期时间和默认答案成对出现；到期后状态为 expired，答案取默认。
ALTER TABLE decision_request
  ADD COLUMN session_id uuid,
  ADD COLUMN anchor_turn_id text CHECK (anchor_turn_id IS NULL OR length(btrim(anchor_turn_id)) BETWEEN 1 AND 256),
  ADD COLUMN expires_at timestamptz,
  ADD COLUMN default_answer text CHECK (default_answer IS NULL OR length(btrim(default_answer)) BETWEEN 1 AND 4000),
  ADD COLUMN category text CHECK (category IN ('spend','outbound','irreversible')),
  ADD COLUMN expired_at timestamptz,
  ADD COLUMN expiry_note text,
  DROP CONSTRAINT decision_request_state_check,
  ADD CONSTRAINT decision_request_state_check CHECK (state IN ('pending_recipient','open','answered','withdrawn','expired')),
  ADD CONSTRAINT decision_request_expiry_pair CHECK ((expires_at IS NULL) = (default_answer IS NULL)),
  ADD CONSTRAINT decision_request_expired_evidence CHECK (state <> 'expired' OR (expired_at IS NOT NULL AND default_answer IS NOT NULL)),
  ADD CONSTRAINT decision_request_session_fk FOREIGN KEY (project_id, session_id) REFERENCES runtime_session(project_id, session_id);
CREATE INDEX decision_request_due ON decision_request(expires_at) WHERE state = 'open' AND expires_at IS NOT NULL;

-- 一条已答复或已到期的请求至多投一次。行在第一次尝试前就固定了消息编号和操作编号，所以协调服务在
-- 投递中途重启，重试用的是同一个操作，不会重投也不会漏投。
-- state: pending 还没投；posted 消息已进入目标会话的队列；blocked 上次被明确拒绝，稍后换新编号再试；
-- skipped 不需要投（旧请求，或发起时没有会话）。target 会话与发起会话不同时 origin_reached=false。
CREATE TABLE decision_request_delivery (
  project_id uuid NOT NULL, request_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('answered','expired')),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','posted','blocked','skipped')),
  target_session_id uuid, origin_reached boolean,
  message_id uuid NOT NULL DEFAULT gen_random_uuid(),
  operation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  reason text CHECK (reason IS NULL OR length(reason) <= 500),
  attempts integer NOT NULL DEFAULT 0,
  attempted_at timestamptz, delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, request_id),
  FOREIGN KEY (project_id, request_id) REFERENCES decision_request(project_id, request_id),
  FOREIGN KEY (project_id, target_session_id) REFERENCES runtime_session(project_id, session_id),
  CHECK (state <> 'posted' OR (target_session_id IS NOT NULL AND delivered_at IS NOT NULL))
);
CREATE INDEX decision_request_delivery_open ON decision_request_delivery(project_id, state) WHERE state IN ('pending','blocked');
CREATE UNIQUE INDEX decision_request_delivery_message ON decision_request_delivery(project_id, message_id);

-- 升级前已经答复、撤回的请求当时没有送回机制，上线后不补投，免得把旧答案当新消息塞给会话。
INSERT INTO decision_request_delivery(project_id, request_id, kind, state, reason, origin_reached)
  SELECT project_id, request_id, 'answered', 'skipped', 'BEFORE_DELIVERY_EXISTED', NULL
  FROM decision_request WHERE state = 'answered';
