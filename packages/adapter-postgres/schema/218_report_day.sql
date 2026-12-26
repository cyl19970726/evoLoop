-- Which day a report is the daily report of (docs/architecture/project-data.md, 日报). Additive only: every Document that existed before keeps NULL,
-- which means "not said", and is listed where it always was. Titles are not read: many name a day and are something else.
ALTER TABLE process_document ADD COLUMN report_day date;
-- IS NOT DISTINCT FROM: a Document without a kind is not a report either, and a CHECK lets NULL pass.
ALTER TABLE process_document ADD CONSTRAINT document_report_day_on_reports
  CHECK (report_day IS NULL OR kind IS NOT DISTINCT FROM 'report');
CREATE INDEX process_document_report_day ON process_document(project_id,report_day DESC) WHERE report_day IS NOT NULL;
