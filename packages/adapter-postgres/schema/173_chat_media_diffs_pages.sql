-- Chat media (images the agent saw, uploads), per-turn diffs and published pages. Design: docs/architecture/chat-media-diff-preview.md.
-- Only new tables. Bytes live in files under the media root; a stored row always names its file, a skipped row says why not.
CREATE TABLE session_media (
  project_id uuid NOT NULL, media_id uuid NOT NULL, session_id uuid NOT NULL,
  origin text NOT NULL CHECK (origin IN ('viewed','reply','upload','file_read')),
  kind text NOT NULL CHECK (kind IN ('image','file')),
  state text NOT NULL CHECK (state IN ('stored','skipped')),
  name text NOT NULL, media_type text, byte_size bigint CHECK (byte_size IS NULL OR byte_size >= 0),
  width integer, height integer, content_hash text,
  storage_key text, thumb_key text, thumb_byte_size bigint, reason text,
  turn_id text, item_id text, source_key text NOT NULL DEFAULT '',
  actor_id text, consumed_input_id uuid, consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, media_id),
  FOREIGN KEY (project_id, session_id) REFERENCES runtime_session(project_id, session_id),
  CHECK ((state = 'stored') = (storage_key IS NOT NULL)),
  CHECK (state = 'stored' OR reason IS NOT NULL)
);
-- One native Item (or reply) never yields the same source twice; uploads are always new rows.
CREATE UNIQUE INDEX session_media_source ON session_media (project_id, session_id, coalesce(turn_id, ''), coalesce(item_id, ''), source_key) WHERE origin <> 'upload';
CREATE INDEX session_media_session ON session_media (project_id, session_id, created_at);
CREATE INDEX session_media_item ON session_media (project_id, session_id, turn_id, item_id) WHERE turn_id IS NOT NULL;

CREATE TABLE turn_diffs (
  project_id uuid NOT NULL, session_id uuid NOT NULL, turn_id text NOT NULL,
  files_changed integer NOT NULL CHECK (files_changed >= 0), added integer NOT NULL CHECK (added >= 0), removed integer NOT NULL CHECK (removed >= 0),
  truncated boolean NOT NULL DEFAULT false, complete boolean NOT NULL DEFAULT false,
  source text NOT NULL CHECK (source IN ('codex-turn-diff')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, session_id, turn_id),
  FOREIGN KEY (project_id, session_id) REFERENCES runtime_session(project_id, session_id)
);
CREATE TABLE turn_diff_files (
  project_id uuid NOT NULL, session_id uuid NOT NULL, turn_id text NOT NULL, position integer NOT NULL,
  path text NOT NULL, change text NOT NULL CHECK (change IN ('add','delete','update','rename')),
  added integer NOT NULL CHECK (added >= 0), removed integer NOT NULL CHECK (removed >= 0),
  patch text, patch_truncated boolean NOT NULL DEFAULT false,
  PRIMARY KEY (project_id, session_id, turn_id, position),
  FOREIGN KEY (project_id, session_id, turn_id) REFERENCES turn_diffs(project_id, session_id, turn_id) ON DELETE CASCADE
);

CREATE TABLE published_pages (
  project_id uuid NOT NULL, page_id uuid NOT NULL, session_id uuid NOT NULL,
  title text NOT NULL, height integer NOT NULL CHECK (height > 0), html text NOT NULL, byte_size integer NOT NULL,
  token_hash text NOT NULL UNIQUE, actor_id text NOT NULL, turn_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, page_id),
  FOREIGN KEY (project_id, session_id) REFERENCES runtime_session(project_id, session_id)
);
CREATE INDEX published_pages_session ON published_pages (project_id, session_id, created_at);
