-- How hard whoever looks at what an own Session changed was told to think (docs/architecture/own-sessions.md, 请另一个 AI 审). Null: nothing was said, and
-- the engine decided; so it was with all before this. Additive only.
ALTER TABLE own_session_review ADD COLUMN effort text;
