-- A nomination is one line of a message, not the whole message. 181 accepted only a message that was nothing but
-- `要求架构审核 <repo>#<n>`; one more word and the nomination was silently an ordinary message, so the review step never
-- existed. The message keeps its full text; review_ref is the PR its nomination line names, read from the text, so a row
-- cannot say one thing and its message another. The same line is read in packages/contracts/src/session-messages.ts.
-- Rows written before this are whole-message nominations and get their review_ref from the same expression.
ALTER TABLE session_message_review_nomination
  DROP CONSTRAINT session_message_review_nomination_content_check,
  ADD COLUMN review_ref text NOT NULL GENERATED ALWAYS AS
    (substring(content from '(?n)^[ \t]*要求架构审核[ \t]+([a-z0-9_.-]+/[a-z0-9_.-]+#[1-9][0-9]*)[ \t\r]*$')) STORED;
CREATE INDEX session_message_review_nomination_ref ON session_message_review_nomination(project_id, review_ref);
