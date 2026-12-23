-- Project event stream (DEC-076): one small row per changed object, written by AFTER triggers in the same transaction as the change itself,
-- so no application write path changes and none can forget it. A row says WHICH object changed and its version, never its title or text.
-- Chat text and native entries are never stored here. Client rules: docs/architecture/project-events.md.
--
-- Order. The triggers on the tables only note WHAT changed and wait for nothing. `seq` is given at COMMIT by deferred triggers on project_event,
-- under a lock that is taken nowhere else. So within a project seqs commit in order and a reader that has seen seq N has seen everything below it.
-- That lock must be the last thing the transaction waits for, or it could deadlock with a writer that holds what this one still wants. Being
-- deferred is not enough: foreign keys checked at commit wait for rows, and those queued later would run after it. Hence two steps, see
-- project_event_queue. The deferred triggers sit here and not on the other tables because a later migration that backfills a table and then
-- alters it would fail on "pending trigger events".
-- SET CONSTRAINTS ALL IMMEDIATE runs both steps on the spot: the seq is given and the lock held from there to the commit, so it is no longer the
-- last wait, and a session.state row written a second time after that would keep 'unknown'. Only migrations use it; do not use it in a write path.
--
-- One transaction, one row per object: several writes to the same object in a transaction update the row they already wrote.
-- Retention: 7 days (purge_project_event). A position below project_event_floor is told to reset.
CREATE SEQUENCE project_event_seq;
CREATE TABLE project_event (
  -- No foreign key: its check would lock the project row (KEY SHARE) in every write, wait for the writers that hold that row FOR UPDATE (division
  -- decisions, new queues), and deadlock when such a writer then wants the object being written. The tables the events come from have the key.
  project_id uuid NOT NULL,
  seq bigint UNIQUE,               -- null only inside the transaction that writes the row
  at timestamptz NOT NULL DEFAULT now(),
  tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  kind text NOT NULL CHECK(kind IN ('object.changed','decision.changed','session.state')),
  object_type text NOT NULL CHECK(object_type IN ('task','document','goal','stage','role','discussion','message','direct_input','run','session','seat','decision_request','session_question')),
  object_id uuid NOT NULL,
  revision integer,                -- the object's version; null: only something that belongs to it changed, which its version does not count
  state text,
  session_id uuid,
  audience text[],                 -- actor IDs a decision request names; null for everything else
  -- xid and transaction start together: after a restore into another cluster transaction IDs start again and may repeat.
  PRIMARY KEY(project_id,tx,at,kind,object_type,object_id),
  CHECK((kind='object.changed') = (object_type NOT IN ('decision_request','session_question') AND state IS NULL)),
  CHECK(object_type<>'decision_request' OR audience IS NOT NULL)
);
CREATE INDEX project_event_project_seq ON project_event(project_id,seq);
CREATE INDEX project_event_unnumbered ON project_event(tx) WHERE seq IS NULL;
CREATE TABLE project_event_floor (project_id uuid PRIMARY KEY REFERENCES project(project_id), floor_seq bigint NOT NULL);

CREATE FUNCTION project_event_emit(p uuid, k text, ot text, oid uuid, rev integer, st text, sess uuid, aud text[]) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO project_event(project_id,kind,object_type,object_id,revision,state,session_id,audience) VALUES(p,k,ot,oid,rev,st,sess,aud)
    ON CONFLICT(project_id,tx,at,kind,object_type,object_id) DO UPDATE SET
      -- greatest ignores nulls: when the object's own version went up, a client's copy is older than it, whatever else changed with it.
      revision=greatest(project_event.revision,EXCLUDED.revision),
      state=EXCLUDED.state, session_id=COALESCE(EXCLUDED.session_id,project_event.session_id), audience=EXCLUDED.audience;
END $$;

-- Generic object trigger, also for tables that later migrations add (docs/architecture/project-events.md, section 7). Arguments: object type, its ID column, `version` when the row's own version is the object's version (else '-'),
-- and the Session column ('-' for none).
CREATE FUNCTION project_event_object() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r jsonb:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
BEGIN
  IF r->>TG_ARGV[1] IS NOT NULL THEN
    PERFORM project_event_emit((r->>'project_id')::uuid,'object.changed',TG_ARGV[0],(r->>TG_ARGV[1])::uuid,
      CASE WHEN TG_ARGV[2]='-' THEN NULL ELSE (r->>TG_ARGV[2])::integer END,NULL,CASE WHEN TG_ARGV[3]='-' THEN NULL ELSE (r->>TG_ARGV[3])::uuid END,NULL);
  END IF;
  RETURN NULL;
END $$;

-- ---- Tasks and Documents ----
-- leader_work_change already receives one row for every change of some twenty tables that belong to a Task or a Document. Only the Task's own
-- rows and the Document's own rows carry a version the object counts by; the others (delivery, assignment, dependency …) give a null revision.
CREATE FUNCTION project_event_work_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.task_id IS NOT NULL THEN
    PERFORM project_event_emit(NEW.project_id,'object.changed','task',NEW.task_id,CASE WHEN NEW.entity_kind='task' THEN NEW.version END,NULL,NULL,NULL);
  END IF;
  IF NEW.document_id IS NOT NULL THEN
    PERFORM project_event_emit(NEW.project_id,'object.changed','document',NEW.document_id,
      CASE WHEN NEW.entity_kind='document' AND NEW.task_id IS NULL
        THEN COALESCE(NEW.version,(SELECT version FROM process_document d WHERE d.project_id=NEW.project_id AND d.document_id=NEW.document_id)) END,NULL,NULL,NULL);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER project_event_change AFTER INSERT ON leader_work_change FOR EACH ROW EXECUTE FUNCTION project_event_work_change();
-- Task facts that write no work change.
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE OR DELETE ON task_stage FOR EACH ROW EXECUTE FUNCTION project_event_object('task','task_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON task_acceptance_relay FOR EACH ROW EXECUTE FUNCTION project_event_object('task','task_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON delivery_acceptance_queue FOR EACH ROW EXECUTE FUNCTION project_event_object('task','task_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT ON task_assignment_confirmation FOR EACH ROW EXECUTE FUNCTION project_event_object('task','task_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON session_line_entry FOR EACH ROW EXECUTE FUNCTION project_event_object('task','task_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT ON task_judgement FOR EACH ROW EXECUTE FUNCTION project_event_object('task','task_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE OR DELETE ON task_timing FOR EACH ROW EXECUTE FUNCTION project_event_object('task','task_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON task_external_ref_head FOR EACH ROW EXECUTE FUNCTION project_event_object('task','task_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON task_attention_follow_up FOR EACH ROW EXECUTE FUNCTION project_event_object('task','task_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE OF state,severity ON task_attention_item FOR EACH ROW EXECUTE FUNCTION project_event_object('task','task_id','-','-');

-- ---- goals, stages, roles, discussions ----
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON project_goal FOR EACH ROW EXECUTE FUNCTION project_event_object('goal','goal_id','version','-');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON project_stage FOR EACH ROW EXECUTE FUNCTION project_event_object('stage','stage_id','version','-');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON stage_milestone FOR EACH ROW EXECUTE FUNCTION project_event_object('stage','stage_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT ON stage_review FOR EACH ROW EXECUTE FUNCTION project_event_object('stage','stage_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE OR DELETE ON stage_phase_key FOR EACH ROW EXECUTE FUNCTION project_event_object('stage','stage_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON role_definition FOR EACH ROW EXECUTE FUNCTION project_event_object('role','role_id','version','-');
CREATE TRIGGER project_event_change AFTER INSERT ON role_decision FOR EACH ROW EXECUTE FUNCTION project_event_object('role','role_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT ON role_settings_revision FOR EACH ROW EXECUTE FUNCTION project_event_object('role','role_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON role_host_link FOR EACH ROW EXECUTE FUNCTION project_event_object('role','role_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT ON role_session_binding FOR EACH ROW EXECUTE FUNCTION project_event_object('role','role_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON direct_dispatch_list FOR EACH ROW EXECUTE FUNCTION project_event_object('role','role_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON discussion FOR EACH ROW EXECUTE FUNCTION project_event_object('discussion','discussion_id','version','-');
CREATE TRIGGER project_event_change AFTER INSERT ON discussion_event FOR EACH ROW EXECUTE FUNCTION project_event_object('discussion','discussion_id','version','-');

-- ---- messages, inputs, Runs, Sessions ----
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON session_message FOR EACH ROW EXECUTE FUNCTION project_event_object('message','message_id','version','session_id');
-- That a stop was asked for, and that it was sent, is written on the processing row alone.
CREATE TRIGGER project_event_change AFTER UPDATE OF interrupt_requested_at,interrupt_attempted_at ON session_message_processing FOR EACH ROW
  WHEN ((OLD.interrupt_requested_at,OLD.interrupt_attempted_at) IS DISTINCT FROM (NEW.interrupt_requested_at,NEW.interrupt_attempted_at)) EXECUTE FUNCTION project_event_object('message','message_id','-','session_id');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON session_direct_input FOR EACH ROW EXECUTE FUNCTION project_event_object('direct_input','input_id','version','session_id');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON runtime_run FOR EACH ROW EXECUTE FUNCTION project_event_object('run','run_id','version','session_id');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON runtime_session FOR EACH ROW EXECUTE FUNCTION project_event_object('session','session_id','version','session_id');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON session_execution_profile FOR EACH ROW EXECUTE FUNCTION project_event_object('session','session_id','-','session_id');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON session_profile FOR EACH ROW WHEN (NEW.target_kind='owned')
  EXECUTE FUNCTION project_event_object('session','target_id','-','target_id');
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON session_stall_incident FOR EACH ROW EXECUTE FUNCTION project_event_object('session','session_id','-','session_id');

-- What the Session is doing, judged at commit under the event lock, so two transactions that end at the same time cannot both report the state
-- before the other. `working` is the work board's `current`: an open Run or an open message Turn.
CREATE FUNCTION project_session_state(p uuid, s uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN x.state IN ('closed','closing') THEN 'closed'
    WHEN x.state IN ('reserved','creating') THEN 'starting'
    WHEN x.state='unknown' THEN 'unknown'
    WHEN EXISTS(SELECT 1 FROM session_recovery_gate g WHERE g.project_id=p AND g.session_id=s AND g.phase='blocked') THEN 'blocked'
    WHEN EXISTS(SELECT 1 FROM runtime_run r WHERE r.project_id=p AND r.session_id=s AND r.state IN ('requested','dispatching','running','unknown'))
      OR EXISTS(SELECT 1 FROM session_message_processing m WHERE m.project_id=p AND m.session_id=s AND m.state IN ('dispatching','running','unknown')) THEN 'working'
    ELSE 'idle' END
  FROM runtime_session x WHERE x.project_id=p AND x.session_id=s
$$;
CREATE FUNCTION project_event_session_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r jsonb:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
BEGIN
  -- The state is judged at commit (project_event_number); 'unknown' is never seen by a reader.
  PERFORM project_event_emit((r->>'project_id')::uuid,'session.state','session',(r->>'session_id')::uuid,NULL,'unknown',(r->>'session_id')::uuid,NULL);
  RETURN NULL;
END $$;
CREATE TRIGGER project_event_state_ins AFTER INSERT ON runtime_session FOR EACH ROW EXECUTE FUNCTION project_event_session_state();
CREATE TRIGGER project_event_state_upd AFTER UPDATE OF state ON runtime_session FOR EACH ROW WHEN (OLD.state IS DISTINCT FROM NEW.state) EXECUTE FUNCTION project_event_session_state();
CREATE TRIGGER project_event_state_ins AFTER INSERT ON session_recovery_gate FOR EACH ROW EXECUTE FUNCTION project_event_session_state();
CREATE TRIGGER project_event_state_upd AFTER UPDATE OF phase ON session_recovery_gate FOR EACH ROW
  WHEN ((OLD.phase='blocked') IS DISTINCT FROM (NEW.phase='blocked')) EXECUTE FUNCTION project_event_session_state();
CREATE TRIGGER project_event_state_ins AFTER INSERT ON runtime_run FOR EACH ROW EXECUTE FUNCTION project_event_session_state();
CREATE TRIGGER project_event_state_upd AFTER UPDATE OF state ON runtime_run FOR EACH ROW
  WHEN ((OLD.state IN ('requested','dispatching','running','unknown')) IS DISTINCT FROM (NEW.state IN ('requested','dispatching','running','unknown')))
  EXECUTE FUNCTION project_event_session_state();
-- Deleted: a Turn the provider refused for its rate limit is taken back, and the message waits again.
CREATE TRIGGER project_event_state_ins AFTER INSERT OR DELETE ON session_message_processing FOR EACH ROW EXECUTE FUNCTION project_event_session_state();
CREATE TRIGGER project_event_state_upd AFTER UPDATE OF state ON session_message_processing FOR EACH ROW
  WHEN ((OLD.state IN ('dispatching','running','unknown')) IS DISTINCT FROM (NEW.state IN ('dispatching','running','unknown')))
  EXECUTE FUNCTION project_event_session_state();

-- ---- decisions ----
CREATE FUNCTION project_event_decision_request() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r decision_request;
BEGIN
  -- Also called for decision_request_delivery: whether the answer has reached the Session is shown with the request.
  SELECT * INTO r FROM decision_request d WHERE d.project_id=NEW.project_id AND d.request_id=NEW.request_id;
  PERFORM project_event_emit(r.project_id,'decision.changed','decision_request',r.request_id,r.version,r.state,r.session_id,ARRAY[r.requested_by,r.requested_from]);
  RETURN NULL;
END $$;
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON decision_request FOR EACH ROW EXECUTE FUNCTION project_event_decision_request();
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE OF state ON decision_request_delivery FOR EACH ROW EXECUTE FUNCTION project_event_decision_request();
CREATE FUNCTION project_event_session_question() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM project_event_emit(NEW.project_id,'decision.changed','session_question',NEW.input_request_id,NEW.version,NEW.state,NEW.session_id,NULL);
  RETURN NULL;
END $$;
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON session_native_input_request FOR EACH ROW EXECUTE FUNCTION project_event_session_question();

-- ---- the seq, at commit ----
-- Step 1, once per transaction: PostgreSQL runs deferred work in rounds, and what a round queues runs in the next one. This runs in the first
-- round together with the deferred foreign keys and checks, and only queues step 2, which therefore comes after all of them.
CREATE FUNCTION project_event_queue() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF COALESCE(current_setting('evoloop.project_event_queued',true),'')<>'yes' THEN
    PERFORM set_config('evoloop.project_event_queued','yes',true);
    UPDATE project_event e SET tx=e.tx
      WHERE e.project_id=NEW.project_id AND e.tx=NEW.tx AND e.at=NEW.at AND e.kind=NEW.kind AND e.object_type=NEW.object_type AND e.object_id=NEW.object_id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER project_event_queue AFTER INSERT ON project_event DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION project_event_queue();
-- Step 2: takes the locks, projects in a fixed order, and numbers everything the transaction wrote. The Session state is read here, after the lock.
CREATE FUNCTION project_event_number() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p uuid;
BEGIN
  PERFORM set_config('evoloop.project_event_queued','',true);
  FOR p IN SELECT DISTINCT e.project_id FROM project_event e WHERE e.tx=NEW.tx AND e.seq IS NULL ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('project-event:'||p::text,0));
  END LOOP;
  UPDATE project_event e SET seq=nextval('project_event_seq'),
      state=CASE WHEN e.kind='session.state' THEN project_session_state(e.project_id,e.object_id) ELSE e.state END
    WHERE e.tx=NEW.tx AND e.seq IS NULL;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER project_event_number AFTER UPDATE OF tx ON project_event DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION project_event_number();

-- ---- retention and restore ----
-- Deletes at most `batch` rows older than `days` days; the coordinator calls it until it returns less than a batch.
CREATE FUNCTION purge_project_event(days integer, batch integer) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  IF days < 1 OR batch < 1 THEN RAISE EXCEPTION 'days and batch must be positive'; END IF;
  WITH doomed AS (SELECT seq FROM project_event WHERE at < now() - make_interval(days => days) ORDER BY seq LIMIT batch),
  del AS (DELETE FROM project_event e USING doomed d WHERE e.seq = d.seq RETURNING e.project_id, e.seq),
  floors AS (INSERT INTO project_event_floor(project_id,floor_seq) SELECT project_id, max(seq) FROM del GROUP BY project_id
    ON CONFLICT(project_id) DO UPDATE SET floor_seq = greatest(project_event_floor.floor_seq, EXCLUDED.floor_seq))
  SELECT count(*) INTO n FROM del;
  RETURN n;
END $$;
-- Run once after restoring a backup, before the service starts. The restored sequence stands behind positions clients already hold and would
-- later pass them, which no comparison can tell from normal progress. This jumps ahead of any such position and makes every one of them reset.
CREATE FUNCTION project_event_invalidate_positions() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE target bigint;
BEGIN
  target:=nextval('project_event_seq')+1000000000;
  PERFORM setval('project_event_seq',target);
  INSERT INTO project_event_floor(project_id,floor_seq) SELECT project_id,target FROM project
    ON CONFLICT(project_id) DO UPDATE SET floor_seq=EXCLUDED.floor_seq;
  RETURN target;
END $$;
