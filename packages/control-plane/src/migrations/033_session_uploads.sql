-- A file the person sent with a session message (plan 66); a pending upload has neither a job nor a session.
ALTER TABLE uploads ADD COLUMN session_id TEXT;
CREATE INDEX uploads_session ON uploads (session_id) WHERE session_id IS NOT NULL;
