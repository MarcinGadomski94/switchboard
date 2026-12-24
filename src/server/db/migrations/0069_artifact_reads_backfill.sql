-- 0069 · the agents' artifact reads from before 0067, from their saved history (D209, docs/artifacts.md). A read that
-- worked answers "[<artifact id>] …"; a refused one does not (one too long for the agent's
-- context was saved to a file for it: a read too). The developer's own earlier opens were never recorded.
-- Never edit this file once it is committed: add a new NNNN_name.sql instead.

UPDATE artifacts_saved
SET agent_read_at = max(coalesce(agent_read_at, ''), reads.at)
FROM (
  SELECT coalesce(json_extract(payload, '$.input.artifact_id'), json_extract(payload, '$.input.id')) AS id,
         max(coalesce(end_ts, ts)) AS at
  FROM events
  WHERE json_extract(payload, '$.type') = 'tool'
    AND json_extract(payload, '$.name') IN ('mcp__switchboard__artifact_get', 'mcp__switchboard__plan_get_artifact')
    AND (json_extract(payload, '$.result') LIKE '%exceeds maximum allowed tokens%' OR json_extract(payload, '$.result') LIKE '[' || coalesce(json_extract(payload, '$.input.artifact_id'), json_extract(payload, '$.input.id')) || ']%')
  GROUP BY 1
) AS reads
WHERE artifacts_saved.id = reads.id;
