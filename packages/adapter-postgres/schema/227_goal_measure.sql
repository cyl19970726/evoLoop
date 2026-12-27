-- The number a goal is watched by, and what was read of it (docs/architecture/goal-map.md, 目标看哪个数). Two new tables; no row that existed is touched.
-- Both only grow: another target is one more goal_measure, a reading written wrong is one more goal_reading that says which one it corrects.
CREATE TABLE goal_measure (
  project_id uuid NOT NULL, goal_id uuid NOT NULL, measure_id uuid NOT NULL,
  sequence bigint GENERATED ALWAYS AS IDENTITY,     -- the latest of a goal is the one that counts
  what text NOT NULL CHECK(length(btrim(what)) > 0), unit text,
  target double precision NOT NULL CHECK(target BETWEEN -1e15 AND 1e15),
  better text NOT NULL CHECK(better IN ('higher','lower')), due_on date,
  actor_id text NOT NULL, at timestamptz NOT NULL,
  PRIMARY KEY(project_id,measure_id), UNIQUE(project_id,goal_id,measure_id),
  FOREIGN KEY(project_id,goal_id) REFERENCES project_goal(project_id,goal_id)
);
CREATE INDEX goal_measure_latest ON goal_measure(project_id,goal_id,sequence DESC);
CREATE TABLE goal_reading (
  project_id uuid NOT NULL, goal_id uuid NOT NULL, reading_id uuid NOT NULL, measure_id uuid NOT NULL,
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  value double precision NOT NULL CHECK(value BETWEEN -1e15 AND 1e15),
  read_on date NOT NULL, source text NOT NULL CHECK(length(btrim(source)) > 0),
  corrects uuid CHECK(corrects <> reading_id),
  actor_id text NOT NULL, at timestamptz NOT NULL,
  PRIMARY KEY(project_id,reading_id), UNIQUE(project_id,measure_id,reading_id), UNIQUE(project_id,corrects),
  FOREIGN KEY(project_id,goal_id,measure_id) REFERENCES goal_measure(project_id,goal_id,measure_id),
  FOREIGN KEY(project_id,measure_id,corrects) REFERENCES goal_reading(project_id,measure_id,reading_id)
);
CREATE TRIGGER goal_measure_immutable BEFORE UPDATE OR DELETE ON goal_measure FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();
CREATE TRIGGER goal_reading_immutable BEFORE UPDATE OR DELETE ON goal_reading FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();
CREATE TRIGGER project_event_change AFTER INSERT ON goal_measure FOR EACH ROW EXECUTE FUNCTION project_event_object('goal','goal_id','-','-');
CREATE TRIGGER project_event_change AFTER INSERT ON goal_reading FOR EACH ROW EXECUTE FUNCTION project_event_object('goal','goal_id','-','-');
