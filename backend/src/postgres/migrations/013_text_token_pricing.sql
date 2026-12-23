-- 013_text_token_pricing.sql
-- Enables exact token-based billing for ArgoLink text, prompt generation, and AI agent calls.
-- Extends model_pricing.pricing_unit to allow 'per_token' and generation_jobs.job_kind to allow 'text_agent'.

DO $$
DECLARE
  constraint_name TEXT;
BEGIN
  SELECT c.conname INTO constraint_name
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  WHERE t.relname = 'model_pricing' AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%pricing_unit%';
  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE model_pricing DROP CONSTRAINT %I', constraint_name);
  END IF;
  ALTER TABLE model_pricing ADD CONSTRAINT model_pricing_pricing_unit_check
    CHECK (pricing_unit IN ('per_image', 'per_second', 'per_request', 'per_token'));
END $$;

DO $$
DECLARE
  constraint_name TEXT;
BEGIN
  SELECT c.conname INTO constraint_name
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  WHERE t.relname = 'generation_jobs' AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%job_kind%';
  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE generation_jobs DROP CONSTRAINT %I', constraint_name);
  END IF;
  ALTER TABLE generation_jobs ADD CONSTRAINT generation_jobs_job_kind_check
    CHECK (job_kind IN ('image', 'video', 'asset_image', 'independent_image', 'independent_video', 'video_take', 'phase3_image', 'text_agent'));
END $$;

-- Seed verified ArgoLink per-1M-token USD rates for Sparkle's text & agent models.
-- base_price_usd stores the input price per 1M tokens for quick display in Admin Billing.
INSERT INTO model_pricing (
  id, model_id, provider, model_type, pricing_unit, base_price_usd, resolution_pricing, parameter_pricing, pricing_version, is_active, notes
) VALUES
  ('mp-gpt-6.2-sol', 'gpt-6.2-sol', 'argolink', 'text', 'per_token', 0.50000000,
    '{}'::jsonb,
    '{"inputUsdPer1M":"0.50","outputUsdPer1M":"2.50","cachedInputUsdPer1M":"0.025"}'::jsonb,
    'v1', true, 'ArgoLink GPT-6.2 Sol published per-1M-token pricing (75% below official).'),
  ('mp-gpt-6.1-terra', 'gpt-6.1-terra', 'argolink', 'text', 'per_token', 0.23000000,
    '{}'::jsonb,
    '{"inputUsdPer1M":"0.23","outputUsdPer1M":"1.15","cachedInputUsdPer1M":"0.0115"}'::jsonb,
    'v1', true, 'ArgoLink GPT-6.1 Terra published per-1M-token pricing (77% below official).'),
  ('mp-claude-sonnet-5-6', 'claude-sonnet-5-6', 'argolink', 'text', 'per_token', 0.70000000,
    '{}'::jsonb,
    '{"inputUsdPer1M":"0.70","outputUsdPer1M":"3.50","cachedInputUsdPer1M":"0.035","cacheWriteUsdPer1M":"0.875"}'::jsonb,
    'v1', true, 'ArgoLink Claude Sonnet 5.6 published per-1M-token pricing (65% below official).')
ON CONFLICT (model_id) DO UPDATE SET
  pricing_unit = EXCLUDED.pricing_unit,
  base_price_usd = EXCLUDED.base_price_usd,
  parameter_pricing = EXCLUDED.parameter_pricing,
  notes = EXCLUDED.notes,
  updated_at = now();
