/**
 * The copy kept on this computer: one SQLite file per service address, project and identity (<userData>/spaces/<spaceId>.sqlite).
 * It is a copy: the service is always right, and everything except `draft` and `outgoing` can be deleted and read again.
 * Never stored: tokens (system keychain), terminal output, files of a work tree, the full input and output of a tool step.
 *
 * Each entry is one step from the version before it. A released step is never edited; add the next one.
 */
export const steps: readonly string[] = [`
-- Where this copy stands in the project's event stream. Always one row; written in the same transaction as what an event changed.
CREATE TABLE sync (
  one           INTEGER PRIMARY KEY CHECK (one = 1),
  position      INTEGER,              -- the last seq or head handled; NULL: never connected
  permissions   TEXT NOT NULL,        -- JSON: what this identity could see when the copy was made; when it shrinks the copy is deleted
  last_seen_at  TEXT                  -- service clock, the last stored frame, ready or beat
) STRICT;

-- What was read by name (shared/resources.ts): the answer of the read, as it came.
CREATE TABLE resource (
  name     TEXT NOT NULL,
  id       TEXT NOT NULL,             -- '' for a list
  body     TEXT NOT NULL,             -- JSON
  version  INTEGER,                   -- the object's version in body; an event with a higher one makes the row stale
  read_at  TEXT NOT NULL,
  stale    INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0, 1)),
  used_at  TEXT NOT NULL,             -- last opened: the oldest go first when the file grows too large
  PRIMARY KEY (name, id)
) STRICT, WITHOUT ROWID;

-- One Session's conversation. A seat's chat is several of these, joined by the seat's tenures.
CREATE TABLE chat (
  session_key      TEXT PRIMARY KEY,
  title            TEXT NOT NULL,
  older_cursor     TEXT,              -- timeline nextCursor; NULL: everything older is here; '?': there is more, the place has to be found again
  messages_cursor  TEXT,              -- timeline messagesCursor, advances on its own; same '?'
  read_at          TEXT NOT NULL,
  stale            INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0, 1)),
  used_at          TEXT NOT NULL
) STRICT, WITHOUT ROWID;
CREATE TABLE chat_entry (
  session_key  TEXT NOT NULL REFERENCES chat(session_key) ON DELETE CASCADE,
  entry_key    TEXT NOT NULL,         -- the native item, or the saved message
  place        REAL,                  -- order of the native record; NULL: a saved message that belongs to no native item yet, ordered by its time
  at           TEXT,                  -- when it happened, when known
  body         TEXT NOT NULL,         -- JSON WorkspaceEntry without tool detail, output tail and diffs
  PRIMARY KEY (session_key, entry_key)
) STRICT, WITHOUT ROWID;
CREATE INDEX chat_entry_place ON chat_entry(session_key, place);
CREATE TABLE chat_turn (
  session_key  TEXT NOT NULL REFERENCES chat(session_key) ON DELETE CASCADE,
  turn_id      TEXT NOT NULL,
  body         TEXT NOT NULL,         -- JSON WorkspaceTurn
  PRIMARY KEY (session_key, turn_id)
) STRICT, WITHOUT ROWID;

-- The person's own words, not sent. Survives everything except the person signing out, also the end of the token.
CREATE TABLE draft (
  key         TEXT PRIMARY KEY,       -- for a chat: 'chat:' and the seat or Session
  text        TEXT NOT NULL,
  updated_at  TEXT NOT NULL
) STRICT, WITHOUT ROWID;

-- Written before a request goes out, so an operation whose answer was lost can be looked up by the same ID, also after a restart.
CREATE TABLE outgoing (
  operation_id  TEXT PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('chat', 'command')),
  target        TEXT,                 -- for a chat: JSON ChatTarget
  message_id    TEXT,                 -- for a chat: the id its timeline entry will carry
  request       TEXT NOT NULL,        -- JSON: what is sent, so sending it again is the same operation
  state         TEXT NOT NULL CHECK (state IN ('sending', 'unconfirmed', 'refused', 'waiting')),
  error         TEXT,                 -- JSON Failure
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
) STRICT, WITHOUT ROWID;
`, `
-- Copies that were set aside and whose words are in this one (main/store.ts). Written in the same transaction as the words.
CREATE TABLE taken (file TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;
`, `
-- Pictures of Tasks (main/pictures.ts), from the service, by their own hash: the same picture is kept once.
CREATE TABLE picture (
  hash     TEXT PRIMARY KEY,
  bytes    BLOB NOT NULL,
  used_at  TEXT NOT NULL
) STRICT;
`];
