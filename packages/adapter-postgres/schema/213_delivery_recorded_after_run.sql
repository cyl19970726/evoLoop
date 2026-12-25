-- A Delivery its Run's fixed recipient recorded after the Run had completed, with no signed submission (delivery.record in
-- docs/architecture/contracts.md). Its artifact and result were declared after the Run, so a reader can tell it from a sealed one.
-- Additive only: every existing row is false.
ALTER TABLE delivery ADD COLUMN recorded_after_run boolean NOT NULL DEFAULT false;
-- Added without scanning, then checked: existing rows are all false, so the check passes.
ALTER TABLE delivery ADD CONSTRAINT delivery_recorded_after_run_names_run
  CHECK (NOT recorded_after_run OR run_id IS NOT NULL) NOT VALID;
ALTER TABLE delivery VALIDATE CONSTRAINT delivery_recorded_after_run_names_run;
-- Backstop for "once per Run": the service refuses any second Delivery from such a Run; the database refuses a second later record.
CREATE UNIQUE INDEX delivery_recorded_after_run_once ON delivery(project_id, run_id) WHERE recorded_after_run;
