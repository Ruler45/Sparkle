-- 011_billing_system.sql
-- Complete credit-based billing, Razorpay payment tracking, immutable credit ledger,
-- versioned model pricing, generation job metering, and reconciliation schema.

-- 1. Purchasable credit plans (one-time purchases, whole-rupee prices)
CREATE TABLE billing_plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  price_paise BIGINT NOT NULL CHECK (price_paise > 0 AND price_paise % 100 = 0),
  credit_allocation BIGINT NOT NULL CHECK (credit_allocation > 0),
  features JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(features) = 'array'),
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. One credit wallet per user (unified across all user projects)
CREATE TABLE credit_wallets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  available_credits BIGINT NOT NULL DEFAULT 0 CHECK (available_credits >= 0),
  reserved_credits BIGINT NOT NULL DEFAULT 0 CHECK (reserved_credits >= 0),
  lifetime_purchased_credits BIGINT NOT NULL DEFAULT 0 CHECK (lifetime_purchased_credits >= 0),
  lifetime_consumed_credits BIGINT NOT NULL DEFAULT 0 CHECK (lifetime_consumed_credits >= 0),
  is_restricted BOOLEAN NOT NULL DEFAULT false,
  restriction_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. Immutable credit transaction ledger
CREATE TABLE credit_transactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  wallet_id TEXT NOT NULL REFERENCES credit_wallets(id),
  transaction_type TEXT NOT NULL CHECK (
    transaction_type IN (
      'PURCHASE',
      'RESERVATION',
      'CONSUMPTION',
      'RELEASE',
      'REFUND',
      'ADMIN_ADJUSTMENT'
    )
  ),
  credit_amount BIGINT NOT NULL CHECK (credit_amount >= 0),
  reference_id TEXT NOT NULL,
  reference_type TEXT NOT NULL,
  available_before BIGINT NOT NULL CHECK (available_before >= 0),
  available_after BIGINT NOT NULL CHECK (available_after >= 0),
  reserved_before BIGINT NOT NULL CHECK (reserved_before >= 0),
  reserved_after BIGINT NOT NULL CHECK (reserved_after >= 0),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX credit_transactions_user_created ON credit_transactions(user_id, created_at DESC, id);
CREATE INDEX credit_transactions_wallet_created ON credit_transactions(wallet_id, created_at DESC, id);
CREATE INDEX credit_transactions_reference ON credit_transactions(reference_type, reference_id);
CREATE INDEX credit_transactions_type ON credit_transactions(transaction_type, created_at DESC);

-- Prevent modification or deletion of ledger entries (append-only immutable ledger)
CREATE FUNCTION prevent_credit_ledger_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'credit_transactions ledger entries are immutable. Use a compensating transaction instead.';
END;
$$;

CREATE TRIGGER credit_transactions_immutable
  BEFORE UPDATE OR DELETE ON credit_transactions
  FOR EACH ROW EXECUTE FUNCTION prevent_credit_ledger_mutation();

-- 4. Razorpay payment records with immutable purchase snapshots
CREATE TABLE billing_payments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  plan_id TEXT NOT NULL REFERENCES billing_plans(id),
  plan_name_snapshot TEXT NOT NULL,
  plan_price_paise_snapshot BIGINT NOT NULL CHECK (plan_price_paise_snapshot > 0),
  purchased_credits BIGINT NOT NULL CHECK (purchased_credits > 0),
  credits_per_inr_snapshot INTEGER NOT NULL CHECK (credits_per_inr_snapshot > 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  razorpay_order_id TEXT NOT NULL UNIQUE,
  razorpay_payment_id TEXT UNIQUE,
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  payment_status TEXT NOT NULL DEFAULT 'created' CHECK (
    payment_status IN (
      'created',
      'authorized',
      'captured',
      'failed',
      'refunded',
      'partially_refunded',
      'disputed'
    )
  ),
  refund_status TEXT NOT NULL DEFAULT 'none' CHECK (
    refund_status IN ('none', 'pending', 'processed', 'review_required', 'failed')
  ),
  refunded_amount_paise BIGINT NOT NULL DEFAULT 0 CHECK (refunded_amount_paise >= 0),
  refund_id TEXT UNIQUE,
  credits_allocated BOOLEAN NOT NULL DEFAULT false,
  credits_allocated_at TIMESTAMPTZ,
  failure_code TEXT,
  failure_reason TEXT,
  config_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  captured_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX billing_payments_user_created ON billing_payments(user_id, created_at DESC);
CREATE INDEX billing_payments_status ON billing_payments(payment_status, created_at DESC);
CREATE INDEX billing_payments_unallocated ON billing_payments(payment_status, credits_allocated)
  WHERE payment_status = 'captured' AND credits_allocated = false;

-- 5. Deduplicated webhook events audit table
CREATE TABLE billing_webhook_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'razorpay',
  event_id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  signature_valid BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'processed', 'ignored', 'failed')),
  error TEXT,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX billing_webhook_events_type ON billing_webhook_events(event_type, created_at DESC);

-- 6. Versioned model pricing catalogue (ArgoLink USD rates, admin-configurable)
CREATE TABLE model_pricing (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL,
  model_type TEXT NOT NULL CHECK (model_type IN ('image', 'video', 'text')),
  pricing_unit TEXT NOT NULL CHECK (pricing_unit IN ('per_image', 'per_second', 'per_request')),
  base_price_usd NUMERIC(18, 8) NOT NULL CHECK (base_price_usd >= 0),
  resolution_pricing JSONB NOT NULL DEFAULT '{}'::jsonb,
  parameter_pricing JSONB NOT NULL DEFAULT '{}'::jsonb,
  pricing_version TEXT NOT NULL DEFAULT 'v1',
  is_active BOOLEAN NOT NULL DEFAULT true,
  effective_date TIMESTAMPTZ NOT NULL DEFAULT now(),
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX model_pricing_type_active ON model_pricing(model_type, is_active);

-- 7. Short-lived authoritative generation quotes
CREATE TABLE billing_quotes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  model_id TEXT NOT NULL,
  model_type TEXT NOT NULL CHECK (model_type IN ('image', 'video', 'text')),
  parameters JSONB NOT NULL DEFAULT '{}'::jsonb,
  estimated_cost_usd NUMERIC(18, 8) NOT NULL CHECK (estimated_cost_usd >= 0),
  required_credits BIGINT NOT NULL CHECK (required_credits >= 0),
  pricing_version TEXT NOT NULL,
  config_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  expires_at TIMESTAMPTZ NOT NULL,
  used_by_job_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX billing_quotes_user_expires ON billing_quotes(user_id, expires_at DESC);

-- 8. Durable generation jobs for credit reservation, settlement, retries, and recovery
CREATE TABLE generation_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  job_kind TEXT NOT NULL CHECK (
    job_kind IN ('image', 'video', 'asset_image', 'independent_image', 'independent_video', 'video_take', 'phase3_image')
  ),
  external_job_id TEXT,
  ai_model TEXT NOT NULL,
  parameters JSONB NOT NULL DEFAULT '{}'::jsonb,
  estimated_provider_cost_usd NUMERIC(18, 8) NOT NULL CHECK (estimated_provider_cost_usd >= 0),
  actual_provider_cost_usd NUMERIC(18, 8) CHECK (actual_provider_cost_usd >= 0),
  provider_expense_usd NUMERIC(18, 8) NOT NULL DEFAULT 0 CHECK (provider_expense_usd >= 0),
  quoted_credits BIGINT NOT NULL CHECK (quoted_credits >= 0),
  reserved_credits BIGINT NOT NULL DEFAULT 0 CHECK (reserved_credits >= 0),
  consumed_credits BIGINT NOT NULL DEFAULT 0 CHECK (consumed_credits >= 0),
  pricing_version TEXT NOT NULL,
  config_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  provider_request_id TEXT,
  generation_status TEXT NOT NULL DEFAULT 'queued' CHECK (
    generation_status IN (
      'quoted',
      'queued',
      'waiting_for_provider_funds',
      'submitting',
      'running',
      'completed',
      'failed',
      'cancelled',
      'unknown'
    )
  ),
  credit_settlement_status TEXT NOT NULL DEFAULT 'none' CHECK (
    credit_settlement_status IN (
      'none',
      'reserved',
      'consumed',
      'released',
      'failed_expense_recorded',
      'review_required'
    )
  ),
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  next_retry_at TIMESTAMPTZ,
  last_error TEXT,
  public_status_message TEXT NOT NULL DEFAULT 'Generation queued',
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX generation_jobs_user_created ON generation_jobs(user_id, created_at DESC);
CREATE INDEX generation_jobs_status ON generation_jobs(generation_status, updated_at);
CREATE INDEX generation_jobs_settlement ON generation_jobs(credit_settlement_status, generation_status);
CREATE INDEX generation_jobs_retry ON generation_jobs(generation_status, next_retry_at)
  WHERE generation_status = 'waiting_for_provider_funds';
CREATE INDEX generation_jobs_model ON generation_jobs(ai_model, generation_status);
CREATE INDEX generation_jobs_external ON generation_jobs(external_job_id);

-- 9. Extend existing production_video_takes with billing metadata
ALTER TABLE production_video_takes ADD COLUMN IF NOT EXISTS generation_job_id TEXT REFERENCES generation_jobs(id) ON DELETE SET NULL;
ALTER TABLE production_video_takes ADD COLUMN IF NOT EXISTS quoted_credits BIGINT;
ALTER TABLE production_video_takes ADD COLUMN IF NOT EXISTS reserved_credits BIGINT;
ALTER TABLE production_video_takes ADD COLUMN IF NOT EXISTS consumed_credits BIGINT;
ALTER TABLE production_video_takes ADD COLUMN IF NOT EXISTS pricing_version TEXT;
ALTER TABLE production_video_takes ADD COLUMN IF NOT EXISTS credit_settlement_status TEXT;
ALTER TABLE production_video_takes ADD COLUMN IF NOT EXISTS retry_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE production_video_takes ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ;
ALTER TABLE production_video_takes ADD COLUMN IF NOT EXISTS estimated_provider_cost_usd NUMERIC(18, 8);
ALTER TABLE production_video_takes ADD COLUMN IF NOT EXISTS actual_provider_cost_usd NUMERIC(18, 8);

-- 10. Administrative audit log
CREATE TABLE billing_admin_audit (
  id TEXT PRIMARY KEY,
  admin_user_id TEXT NOT NULL REFERENCES users(id),
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
  before_state JSONB,
  after_state JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX billing_admin_audit_created ON billing_admin_audit(created_at DESC);
CREATE INDEX billing_admin_audit_target ON billing_admin_audit(target_type, target_id);

-- 11. Internal provider balance monitoring snapshots (never exposed to end users)
CREATE TABLE provider_balance_snapshots (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'argolink',
  balance_usd NUMERIC(18, 8),
  in_flight_estimated_usd NUMERIC(18, 8) NOT NULL DEFAULT 0,
  source TEXT NOT NULL CHECK (source IN ('api', 'manual', 'unconfigured', 'error')),
  status TEXT NOT NULL CHECK (status IN ('ok', 'low', 'exhausted', 'unavailable')),
  alert_triggered BOOLEAN NOT NULL DEFAULT false,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX provider_balance_snapshots_checked ON provider_balance_snapshots(provider, checked_at DESC);

-- 12. Periodic reconciliation run audit log
CREATE TABLE billing_reconciliation_runs (
  id TEXT PRIMARY KEY,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('scheduled', 'manual')),
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  discrepancies_found INTEGER NOT NULL DEFAULT 0,
  actions_taken INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('completed', 'failed')),
  error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);

-- Seed initial illustrative Sparkle plans (whole rupees; configurable via Admin Billing)
INSERT INTO billing_plans (id, name, description, price_paise, credit_allocation, features, is_active, sort_order) VALUES
  ('plan-starter-99', 'Starter', 'Try Sparkle image and video generation with prepaid credits.', 9900, 1980, '["1,980 Sparkle credits", "All image & video models", "No expiry", "One-time purchase"]'::jsonb, true, 1),
  ('plan-basic-499', 'Basic', 'Ideal for creators exploring storyboards and concepts.', 49900, 9980, '["9,980 Sparkle credits", "All image & video models", "Priority queue", "No expiry"]'::jsonb, true, 2),
  ('plan-standard-999', 'Standard', 'Great for short films and regular production runs.', 99900, 19980, '["19,980 Sparkle credits", "All image & video models", "Bulk asset generation", "No expiry"]'::jsonb, true, 3),
  ('plan-creator-1499', 'Creator', 'Built for active filmmakers and creative teams.', 149900, 29980, '["29,980 Sparkle credits", "All image & video models", "4K video ready", "No expiry"]'::jsonb, true, 4),
  ('plan-pro-4999', 'Pro Studio', 'High-capacity credit pack for full studio productions.', 499900, 99980, '["99,980 Sparkle credits", "All image & video models", "Multi-project unified wallet", "No expiry"]'::jsonb, true, 5),
  ('plan-enterprise-9999', 'Enterprise Pack', 'Large-volume prepaid credits for agencies and production houses.', 999900, 199980, '["199,980 Sparkle credits", "All image & video models", "Dedicated support", "No expiry"]'::jsonb, true, 6)
ON CONFLICT (id) DO NOTHING;

-- Seed initial versioned ArgoLink model pricing catalogue.
-- Verify and adjust exact ArgoLink USD rates via Admin -> Billing -> Model Pricing.
INSERT INTO model_pricing (
  id, model_id, provider, model_type, pricing_unit, base_price_usd, resolution_pricing, parameter_pricing, pricing_version, is_active, notes
) VALUES
  -- Video models (per second of generated video)
  ('mp-seedance-2.0', 'seedance-2.0', 'argolink', 'video', 'per_second', 0.08740000,
    '{"480p":"0.0874","720p":"0.196","1080p":"0.483","4k":"0.777"}'::jsonb,
    '{"audioAddonPerSecond":"0","imageToVideoMultiplier":"1","referenceVideoAddonPerSecond":"0"}'::jsonb,
    'v1', true, 'Seeded initial rate; verify exact ArgoLink tier in admin billing.'),
  ('mp-seedance-2.5', 'seedance-2.5', 'argolink', 'video', 'per_second', 0.08740000,
    '{"480p":"0.0874","720p":"0.196","1080p":"0.483","4k":"0.777"}'::jsonb,
    '{"audioAddonPerSecond":"0","imageToVideoMultiplier":"1","referenceVideoAddonPerSecond":"0"}'::jsonb,
    'v1', true, 'ArgoLink Seedance 2.5 published per-second pricing.'),
  ('mp-gemini-omni-1.2-flash', 'gemini-omni-1.2-flash', 'argolink', 'video', 'per_second', 0.10000000,
    '{"720p":"0.10","1080p":"0.20","4k":"0.40"}'::jsonb,
    '{"audioAddonPerSecond":"0","imageToVideoMultiplier":"1"}'::jsonb,
    'v1', true, 'Seeded initial rate; verify exact ArgoLink tier in admin billing.'),
  ('mp-wan-3', 'wan-3', 'argolink', 'video', 'per_second', 0.05000000,
    '{"480p":"0.05","720p":"0.10","1080p":"0.15"}'::jsonb,
    '{"audioAddonPerSecond":"0","imageToVideoMultiplier":"1"}'::jsonb,
    'v1', true, 'Seeded initial rate; verify exact ArgoLink tier in admin billing.'),
  ('mp-happywan', 'happywan', 'argolink', 'video', 'per_second', 0.05000000,
    '{"480p":"0.05","720p":"0.08","1080p":"0.14"}'::jsonb,
    '{"audioAddonPerSecond":"0","imageToVideoMultiplier":"1","referenceVideoAddonPerSecond":"0.01"}'::jsonb,
    'v1', true, 'Seeded initial rate; verify exact ArgoLink tier in admin billing.'),
  ('mp-happywan-prime', 'happywan-prime', 'argolink', 'video', 'per_second', 0.07000000,
    '{"480p":"0.07","720p":"0.12","1080p":"0.20"}'::jsonb,
    '{"audioAddonPerSecond":"0","imageToVideoMultiplier":"1","referenceVideoAddonPerSecond":"0.01"}'::jsonb,
    'v1', true, 'Seeded initial rate; verify exact ArgoLink tier in admin billing.'),
  ('mp-grok-imagine-video-1.5', 'grok-imagine-video-1.5', 'argolink', 'video', 'per_second', 0.07000000,
    '{"480p":"0.05","720p":"0.07","1080p":"0.14"}'::jsonb,
    '{"audioAddonPerSecond":"0","imageToVideoMultiplier":"1"}'::jsonb,
    'v1', true, 'Seeded initial rate; verify exact ArgoLink tier in admin billing.'),
  ('mp-minimax-h3', 'minimax-h3', 'argolink', 'video', 'per_second', 0.08000000,
    '{"768p":"0.08","2k":"0.16"}'::jsonb,
    '{"audioAddonPerSecond":"0","imageToVideoMultiplier":"1"}'::jsonb,
    'v1', true, 'Seeded initial rate (audio required); verify exact ArgoLink tier in admin billing.'),

  -- Image models (per generated image)
  ('mp-gpt-image-2.6-flare', 'gpt-image-2.6-flare', 'argolink', 'image', 'per_image', 0.05000000,
    '{"1024x576":"0.05","1280x720":"0.06","1024x1024":"0.05","576x1024":"0.05"}'::jsonb,
    '{"qualityMultiplier":{"auto":"1","low":"0.5","medium":"1","high":"2"},"editAddonPerImage":"0"}'::jsonb,
    'v1', true, 'Seeded initial rate; verify exact ArgoLink tier in admin billing.'),
  ('mp-gpt-image-2.6-sunburst', 'gpt-image-2.6-sunburst', 'argolink', 'image', 'per_image', 0.05000000,
    '{"1024x576":"0.05","1280x720":"0.06","1024x1024":"0.05","576x1024":"0.05"}'::jsonb,
    '{"qualityMultiplier":{"auto":"1","low":"0.5","medium":"1","high":"2"},"editAddonPerImage":"0"}'::jsonb,
    'v1', true, 'Seeded initial rate; verify exact ArgoLink tier in admin billing.'),
  ('mp-gpt-image-2.5-sunburst', 'gpt-image-2.5-sunburst', 'argolink', 'image', 'per_image', 0.04000000,
    '{"1024x576":"0.04","1280x720":"0.05","1024x1024":"0.04","576x1024":"0.04"}'::jsonb,
    '{"qualityMultiplier":{"auto":"1","low":"0.5","medium":"1","high":"2"},"editAddonPerImage":"0"}'::jsonb,
    'v1', true, 'Seeded initial rate; verify exact ArgoLink tier in admin billing.'),
  ('mp-gpt-image-2', 'gpt-image-2', 'argolink', 'image', 'per_image', 0.04000000,
    '{"1024x576":"0.04","1280x720":"0.05","1024x1024":"0.04","576x1024":"0.04"}'::jsonb,
    '{"qualityMultiplier":{"auto":"1","low":"0.5","medium":"1","high":"2"},"editAddonPerImage":"0"}'::jsonb,
    'v1', true, 'Seeded initial rate; verify exact ArgoLink tier in admin billing.'),
  ('mp-nano-banana-3', 'nano-banana-3', 'argolink', 'image', 'per_image', 0.04000000,
    '{"1024x576":"0.04","1280x720":"0.05","1024x1024":"0.04","576x1024":"0.04"}'::jsonb,
    '{"qualityMultiplier":{"auto":"1","low":"0.75","medium":"1","high":"1.5"}}'::jsonb,
    'v1', true, 'Seeded initial rate; verify exact ArgoLink tier in admin billing.'),
  ('mp-nano-banana-pro', 'nano-banana-pro', 'argolink', 'image', 'per_image', 0.03000000,
    '{"1024x576":"0.03","1280x720":"0.03","1024x1024":"0.03","576x1024":"0.03"}'::jsonb,
    '{"qualityMultiplier":{"auto":"1","low":"1","medium":"1","high":"1.5"}}'::jsonb,
    'v1', true, 'ArgoLink Nano Banana Pro starting at $0.03/image.'),
  ('mp-nano-banana-2.1', 'nano-banana-2.1', 'argolink', 'image', 'per_image', 0.02000000,
    '{"1024x576":"0.02","1280x720":"0.02","1024x1024":"0.02","576x1024":"0.02"}'::jsonb,
    '{"qualityMultiplier":{"auto":"1","low":"1","medium":"1","high":"1.5"}}'::jsonb,
    'v1', true, 'ArgoLink Nano Banana 2.1 starting at $0.02/image.'),
  ('mp-nano-banana-2-lite', 'nano-banana-2-lite', 'argolink', 'image', 'per_image', 0.01000000,
    '{"1024x576":"0.01","1280x720":"0.01","1024x1024":"0.01","576x1024":"0.01"}'::jsonb,
    '{"qualityMultiplier":{"auto":"1","low":"1","medium":"1","high":"1"}}'::jsonb,
    'v1', true, 'ArgoLink Nano Banana 2 Lite starting at $0.01/image.'),
  ('mp-muse-image-2', 'muse-image-2', 'argolink', 'image', 'per_image', 0.03000000,
    '{"1024x576":"0.03","1280x720":"0.04","1024x1024":"0.03","576x1024":"0.03"}'::jsonb,
    '{"qualityMultiplier":{"auto":"1","low":"0.75","medium":"1","high":"1.5"}}'::jsonb,
    'v1', true, 'Seeded initial rate; verify exact ArgoLink tier in admin billing.'),
  ('mp-grok-imagine-image-2.0', 'grok-imagine-image-2.0', 'argolink', 'image', 'per_image', 0.03000000,
    '{"1024x576":"0.03","1280x720":"0.04","1024x1024":"0.03","576x1024":"0.03"}'::jsonb,
    '{"qualityMultiplier":{"auto":"1","low":"0.75","medium":"1","high":"1.5"}}'::jsonb,
    'v1', true, 'Seeded initial rate; verify exact ArgoLink tier in admin billing.'),
  ('mp-seedream-5.5', 'seedream-5.5', 'argolink', 'image', 'per_image', 0.03000000,
    '{"1024x576":"0.03","1280x720":"0.04","1024x1024":"0.03","576x1024":"0.03"}'::jsonb,
    '{"qualityMultiplier":{"auto":"1","low":"0.75","medium":"1","high":"1.5"}}'::jsonb,
    'v1', true, 'Seeded initial rate; verify exact ArgoLink tier in admin billing.'),
  ('mp-seedream-5.0-pro', 'seedream-5.0-pro', 'argolink', 'image', 'per_image', 0.04000000,
    '{"1024x576":"0.04","1280x720":"0.05","1024x1024":"0.04","576x1024":"0.04"}'::jsonb,
    '{"qualityMultiplier":{"auto":"1","low":"0.75","medium":"1","high":"1.5"}}'::jsonb,
    'v1', true, 'Seeded initial rate; verify exact ArgoLink tier in admin billing.')
ON CONFLICT (model_id) DO NOTHING;
