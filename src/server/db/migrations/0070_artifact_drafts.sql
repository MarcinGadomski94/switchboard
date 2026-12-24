-- 0070 · D211: an artifact an agent wants to save is a draft until the developer keeps it (docs/artifacts.md → Asking first).
-- A draft is in no list and not in the search; every artifact there is now is kept. Keeping one (draft → 0) indexes it.
-- Never edit this file once it is committed: add a new NNNN_name.sql instead.

ALTER TABLE artifacts_saved ADD COLUMN draft INTEGER NOT NULL DEFAULT 0 CHECK (draft IN (0, 1));

DROP TRIGGER search_artifacts_au;
DROP VIEW search_src_artifacts;
CREATE VIEW search_src_artifacts AS
  SELECT a.rowid AS src, a.id AS ref, a.session_id, NULL AS link, a.title,
         COALESCE(substr(v.content, 1, 100000), '') AS body,
         a.updated_at AS ts
  FROM artifacts_saved a
  LEFT JOIN artifact_versions v ON v.artifact_id = a.id AND v.n = (SELECT MAX(n) FROM artifact_versions WHERE artifact_id = a.id)
  WHERE a.draft = 0;
CREATE TRIGGER search_artifacts_au AFTER UPDATE OF title, session_id, updated_at, draft ON artifacts_saved BEGIN
  INSERT INTO search_items (kind, ref, session_id, link, title, body, ts)
    SELECT 'artifact', ref, session_id, link, title, body, ts FROM search_src_artifacts WHERE ref = new.id
    ON CONFLICT (kind, ref) DO UPDATE SET session_id = excluded.session_id, link = excluded.link, title = excluded.title, body = excluded.body, ts = excluded.ts;
END;
