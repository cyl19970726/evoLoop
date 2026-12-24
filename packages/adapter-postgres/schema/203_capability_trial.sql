-- Trying a capability before the work is given out (DEC-075). Additive: no existing row changes; a Task or a Role that says nothing
-- about what it needs has nothing recorded here and is dispatched as before.

-- What the Task needs on top of its Role (packages/contracts/src/capabilities.ts). NULL: nothing written.
ALTER TABLE task_proposal ADD COLUMN needs jsonb CHECK(needs IS NULL OR jsonb_typeof(needs)='array');

-- One trial: what was tried, for which Role on which engine, version, model and setup, who asked and what it cost.
CREATE TABLE capability_trial (
  project_id uuid NOT NULL,
  trial_id uuid NOT NULL,
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  role_id uuid NOT NULL,
  -- The Session it was asked for; the trial itself runs in no Session.
  session_id uuid,
  provider text NOT NULL CHECK(provider IN ('codex','claude')),
  engine_version text NOT NULL CHECK(length(engine_version) BETWEEN 1 AND 200),
  instance_version text NOT NULL CHECK(length(instance_version) BETWEEN 1 AND 200),
  model text,
  setup_hash text NOT NULL,
  capabilities text[] NOT NULL CHECK(cardinality(capabilities)>0),
  source text NOT NULL CHECK(source IN ('manual','dispatch')),
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL,
  state text NOT NULL CHECK(state IN ('waiting','running','finished')),
  started_at timestamptz,
  finished_at timestamptz,
  rounds integer NOT NULL DEFAULT 0 CHECK(rounds>=0),
  usage jsonb,
  PRIMARY KEY(project_id,trial_id),
  FOREIGN KEY(project_id,role_id) REFERENCES role_definition(project_id,role_id),
  FOREIGN KEY(project_id,session_id) REFERENCES runtime_session(project_id,session_id),
  CHECK((state='finished')=(finished_at IS NOT NULL)),
  CHECK(state<>'running' OR started_at IS NOT NULL)
);
-- One open trial for one key: a second request joins it instead of spending the same quota twice.
CREATE UNIQUE INDEX capability_trial_open_idx ON capability_trial
  (project_id,role_id,provider,engine_version,instance_version,COALESCE(model,''),setup_hash) WHERE state<>'finished';
CREATE INDEX capability_trial_role_idx ON capability_trial(project_id,role_id,sequence DESC);
-- What a Role can do is read with the Role: asked for, begun and ended each tell clients to read it again. The results are written with the end.
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON capability_trial
  FOR EACH ROW EXECUTE FUNCTION project_event_object('role','role_id','-','-');

-- How each capability came out. Append-only: trying again adds a row under a new trial, so it shows when an answer changed.
CREATE TABLE capability_result (
  project_id uuid NOT NULL,
  trial_id uuid NOT NULL,
  capability text NOT NULL,
  outcome text NOT NULL CHECK(outcome IN ('has','lacks','unsure')),
  code text NOT NULL,
  reason text NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY(project_id,trial_id,capability),
  FOREIGN KEY(project_id,trial_id) REFERENCES capability_trial(project_id,trial_id)
);
CREATE TRIGGER capability_result_immutable BEFORE UPDATE OR DELETE ON capability_result
  FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();

CREATE FUNCTION protect_capability_trial() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'a capability trial cannot be deleted' USING ERRCODE='23514'; END IF;
  IF OLD.state='finished' THEN RAISE EXCEPTION 'a finished capability trial cannot change' USING ERRCODE='23514'; END IF;
  IF (NEW.project_id,NEW.trial_id,NEW.role_id,NEW.provider,NEW.engine_version,NEW.instance_version,NEW.setup_hash,NEW.capabilities,NEW.source,NEW.requested_by,NEW.requested_at)
    IS DISTINCT FROM (OLD.project_id,OLD.trial_id,OLD.role_id,OLD.provider,OLD.engine_version,OLD.instance_version,OLD.setup_hash,OLD.capabilities,OLD.source,OLD.requested_by,OLD.requested_at)
    OR NEW.model IS DISTINCT FROM OLD.model OR NEW.session_id IS DISTINCT FROM OLD.session_id
    THEN RAISE EXCEPTION 'what a capability trial is about cannot change' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER capability_trial_protected BEFORE UPDATE OR DELETE ON capability_trial
  FOR EACH ROW EXECUTE FUNCTION protect_capability_trial();
