-- 015_p0_workflow_jobs.sql
-- Durable asynchronous workflow jobs (extraction, production agent, asset generation)
-- with idempotency keys, per-item states, and restart recovery.

CREATE TABLE IF NOT EXISTS workflow_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  script_id TEXT,
  script_name TEXT,
  user_id TEXT NOT NULL REFERENCES users(id),
  task_type TEXT NOT NULL CHECK (task_type IN ('script-extraction', 'production-agent', 'asset-generation')),
  kind TEXT,
  stage TEXT,
  panel_id TEXT,
  asset_id TEXT,
  asset_name TEXT,
  idempotency_key TEXT,
  input_hash TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'partially_succeeded', 'failed', 'cancelled')),
  total_items INTEGER NOT NULL DEFAULT 1,
  completed_items INTEGER NOT NULL DEFAULT 0,
  failed_items INTEGER NOT NULL DEFAULT 0,
  item_states JSONB NOT NULL DEFAULT '[]'::jsonb,
  result_json JSONB,
  error_code TEXT,
  error_message TEXT,
  recoverable BOOLEAN NOT NULL DEFAULT false,
  generation_job_id TEXT,
  reserved_credits INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS workflow_jobs_project_created
  ON workflow_jobs (project_id, created_at DESC, id);

CREATE INDEX IF NOT EXISTS workflow_jobs_user_status
  ON workflow_jobs (user_id, status, updated_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS workflow_jobs_active_idempotency
  ON workflow_jobs (project_id, task_type, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND status IN ('queued', 'running');
