-- 020_production_runs.sql
-- Durable autonomous production runs, typed task graph, scoped approvals, and monotonic receipts.

CREATE TABLE IF NOT EXISTS production_runs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  script_id TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  goal TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'prepare' CHECK (mode IN ('guide', 'codirect', 'prepare', 'render')),
  stop_boundary TEXT NOT NULL DEFAULT 'RENDER_READY' CHECK (stop_boundary IN ('RENDER_READY', 'RENDERED')),
  state TEXT NOT NULL DEFAULT 'PLANNED' CHECK (state IN (
    'PLANNED', 'RUNNING', 'WAITING_PROVIDER', 'WAITING_APPROVAL',
    'PAUSED', 'BLOCKED', 'RENDER_READY', 'FAILED', 'CANCELED'
  )),
  state_version INTEGER NOT NULL DEFAULT 1,
  plan_version INTEGER NOT NULL DEFAULT 1,
  input_script_updated_at TEXT,
  input_script_hash TEXT,
  input_output_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  policy_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  max_prep_credits BIGINT NOT NULL DEFAULT 500 CHECK (max_prep_credits >= 0),
  prep_reserved BIGINT NOT NULL DEFAULT 0 CHECK (prep_reserved >= 0),
  prep_captured BIGINT NOT NULL DEFAULT 0 CHECK (prep_captured >= 0),
  max_render_credits BIGINT NOT NULL DEFAULT 0 CHECK (max_render_credits >= 0),
  render_authorized BOOLEAN NOT NULL DEFAULT false,
  cancellation_requested BOOLEAN NOT NULL DEFAULT false,
  failure_code TEXT,
  failure_message TEXT,
  idempotency_key TEXT,
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_heartbeat TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS production_runs_project_created ON production_runs(project_id, created_at DESC, id);
CREATE UNIQUE INDEX IF NOT EXISTS production_runs_idempotency
  ON production_runs(project_id, actor_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS run_tasks (
  id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL REFERENCES production_runs(id) ON DELETE CASCADE,
  task_type TEXT NOT NULL,
  label TEXT NOT NULL,
  deps_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'ready', 'running', 'succeeded', 'failed',
    'skipped', 'blocked', 'waiting_approval', 'canceled'
  )),
  idempotency_key TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 2,
  estimated_credits BIGINT NOT NULL DEFAULT 0,
  reserved_credits BIGINT NOT NULL DEFAULT 0,
  captured_credits BIGINT NOT NULL DEFAULT 0,
  artifact_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  job_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  receipt_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  issues_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  output_json JSONB,
  error_code TEXT,
  error_message TEXT,
  retryable BOOLEAN NOT NULL DEFAULT false,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(run_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS run_tasks_run ON run_tasks(run_id, status);

CREATE TABLE IF NOT EXISTS run_decisions (
  id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL REFERENCES production_runs(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES run_tasks(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  risk TEXT NOT NULL DEFAULT 'medium' CHECK (risk IN ('low', 'medium', 'high')),
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  diff_json JSONB,
  options_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  cost_delta BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
  choice TEXT,
  scope_hash TEXT NOT NULL,
  approved_by TEXT REFERENCES users(id),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS run_decisions_run ON run_decisions(run_id, status, requested_at DESC);

CREATE TABLE IF NOT EXISTS run_events (
  id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL REFERENCES production_runs(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  task_id TEXT,
  event_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  artifact_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  charge_delta BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  payload_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(run_id, sequence)
);

CREATE INDEX IF NOT EXISTS run_events_run_seq ON run_events(run_id, sequence ASC);
