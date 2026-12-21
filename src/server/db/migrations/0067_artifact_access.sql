-- 0067 · when a saved artifact was last looked at (D200, docs/artifacts.md): `opened_at` = the developer opened
-- or downloaded it, `agent_read_at` = an agent read it (artifact_get, plan_get_artifact). NULL = not since this migration.
-- The search triggers (0048) watch title, session_id and updated_at only, so a stamp never re-indexes an artifact.
-- Never edit this file once it is committed: add a new NNNN_name.sql instead.

ALTER TABLE artifacts_saved ADD COLUMN opened_at TEXT;
ALTER TABLE artifacts_saved ADD COLUMN agent_read_at TEXT;
