CREATE TABLE project_member_name_revision (
  project_id uuid NOT NULL REFERENCES project(project_id),
  member_id text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  display_name text CHECK (length(trim(display_name)) BETWEEN 1 AND 120),
  changed_by text NOT NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, member_id, version)
);

-- Preserve the existing installation's published labels on upgrade. A new project, including one with
-- the same account IDs, starts with its own empty directory. Later renames append newer revisions.
INSERT INTO project_member_name_revision(project_id, member_id, version, display_name, changed_by, reason, created_at)
SELECT p.project_id, legacy.member_id, 1, legacy.display_name, 'migration:132', '沿用升级前工作台显示的名字', CURRENT_TIMESTAMP
FROM project p CROSS JOIN (VALUES
  ('dev-check', '独立验收会话'),
  ('dev-impl', '功能开发会话'),
  ('dev-impl-hard', '疑难开发会话'),
  ('evocation', '复盘会话'),
  ('leader', '项目负责人'),
  ('requirements', '需求会话'),
  ('staffing', '分工会话'),
  ('user-experience', '使用者')
) AS legacy(member_id, display_name)
WHERE p.project_id = 'f7ebb738-2025-4609-b9a7-2b4120627c9f';
