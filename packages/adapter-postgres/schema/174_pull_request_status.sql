-- Last read of a pull request from the repository host: a cache with its own age, never a source of truth for merging.
CREATE TABLE pull_request_status (
  project_id uuid NOT NULL, pr_number integer NOT NULL CHECK (pr_number > 0),
  snapshot jsonb, fetched_at timestamptz NOT NULL DEFAULT now(), error text,
  PRIMARY KEY (project_id, pr_number)
);
