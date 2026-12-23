-- 0068 · looking up a session's user messages and its tool calls by name (D208, docs/performance.md): both read
-- every payload of the session before (tens of MB for a long one), several times a second with busy agents.
-- Never edit this file once it is committed: add a new NNNN_name.sql instead.

CREATE INDEX events_user ON events (session_id, id) WHERE json_extract(payload, '$.type') = 'user';
CREATE INDEX events_tool_name ON events (session_id, json_extract(payload, '$.name'), id) WHERE json_extract(payload, '$.type') = 'tool';
