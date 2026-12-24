-- The owner's terminals on a Session they opened (docs/architecture/terminal-and-preview.md): who opened and closed each, when and why, and the
-- facts needed to find its processes again after the service was killed. Never what was typed or printed, nor the command of a re-run (only
-- that there was one). One row per terminal; written once per operation, so a repeated request never opens a second terminal.
CREATE TABLE terminal_session (
  project_id uuid NOT NULL, terminal_id uuid NOT NULL,
  session_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  actor_id text NOT NULL CHECK(length(btrim(actor_id)) BETWEEN 1 AND 240),
  with_command boolean NOT NULL DEFAULT false,
  -- The machine the terminal ran on: a service started elsewhere never touches its processes.
  host text NOT NULL CHECK(length(host) BETWEEN 1 AND 255),
  -- The shell: its pid, when it started (a pid reused by another process is never mistaken for it), and its terminal device.
  pid integer CHECK(pid IS NULL OR pid > 0), process_started_at timestamptz, tty text CHECK(tty IS NULL OR length(tty) BETWEEN 1 AND 64),
  -- The processes it had at the last look (every 30 seconds): pid and start time only. After the service was killed, a background job may
  -- outlive the shell with its device gone; this is how it is still found, and only when its start time matches.
  processes jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(processes)='array'),
  opened_at timestamptz NOT NULL,
  closed_at timestamptz,
  close_reason text CHECK(close_reason IS NULL OR close_reason IN
    ('closed','session_ended','kept','unattended','access_lost','service_stopped','service_restarted','spawn_failed')),
  exit_code integer,
  PRIMARY KEY(project_id, terminal_id),
  UNIQUE(project_id, operation_id),
  CHECK((closed_at IS NULL) = (close_reason IS NULL))
);
CREATE INDEX terminal_session_open ON terminal_session(host) WHERE closed_at IS NULL;
