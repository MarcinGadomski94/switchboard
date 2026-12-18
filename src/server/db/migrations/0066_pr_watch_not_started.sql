-- 0066 · pr_watch.checks may be 'not-started' (docs/ci.md): the head's Actions jobs were never started
-- (billing / spending limit), so there is nothing to fix. pr_watch (0046) is rebuilt (SQLite cannot change
-- a CHECK in place); every row keeps its values. Nothing references pr_watch.
-- Never edit this file once it is committed: add a new NNNN_name.sql instead.

CREATE TABLE pr_watch_new (
  worktree_id TEXT PRIMARY KEY REFERENCES worktrees (id) ON DELETE CASCADE,
  session_id TEXT,
  pr_number INTEGER NOT NULL,
  pr_url TEXT,
  pr_state TEXT NOT NULL,
  checks TEXT NOT NULL DEFAULT 'none' CHECK (checks IN ('pending', 'green', 'red', 'none', 'not-started')),
  summary TEXT,
  head_sha TEXT,
  review TEXT,
  ready INTEGER NOT NULL DEFAULT 0 CHECK (ready IN (0, 1)),
  attempts INTEGER NOT NULL DEFAULT 0,
  failure_sha TEXT,
  signature TEXT,
  stopped TEXT CHECK (stopped IS NULL OR stopped IN ('cap', 'same-failure')),
  checked_at TEXT,
  next_at TEXT,
  updated_at TEXT NOT NULL
) STRICT;

INSERT INTO pr_watch_new (rowid, worktree_id, session_id, pr_number, pr_url, pr_state, checks, summary, head_sha, review, ready, attempts, failure_sha, signature, stopped, checked_at, next_at, updated_at)
  SELECT rowid, worktree_id, session_id, pr_number, pr_url, pr_state, checks, summary, head_sha, review, ready, attempts, failure_sha, signature, stopped, checked_at, next_at, updated_at FROM pr_watch;

DROP TABLE pr_watch;
ALTER TABLE pr_watch_new RENAME TO pr_watch;
CREATE INDEX pr_watch_session ON pr_watch (session_id);
