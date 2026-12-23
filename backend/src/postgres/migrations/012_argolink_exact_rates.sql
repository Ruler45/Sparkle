-- 012_argolink_exact_rates.sql
-- Correct seeded model_pricing rates from official provider list prices to actual
-- ArgoLink gateway rates (argolink.io), bumping pricing_version to v2 so new quotes
-- apply the configured 30% markup accurately on ArgoLink rates.

UPDATE model_pricing SET
  base_price_usd = 0.05980000,
  resolution_pricing = '{"480p":"0.0598","720p":"0.129","1080p":"0.318","4k":"0.661"}'::jsonb,
  parameter_pricing = '{"audioAddonPerSecond":"0","imageToVideoMultiplier":"1","referenceVideoAddonPerSecond":"0"}'::jsonb,
  pricing_version = 'v2',
  notes = 'ArgoLink Seedance 2.0 published per-second pricing (standard, without video input).',
  effective_date = now(),
  updated_at = now()
WHERE model_id = 'seedance-2.0';

UPDATE model_pricing SET
  base_price_usd = 0.04550000,
  resolution_pricing = '{"720p":"0.0455","1080p":"0.091","4k":"0.182"}'::jsonb,
  parameter_pricing = '{"audioAddonPerSecond":"0","imageToVideoMultiplier":"1"}'::jsonb,
  pricing_version = 'v2',
  notes = 'ArgoLink Gemini Omni 1.2 Flash rate (verify 1080p/4K tiers in admin billing).',
  effective_date = now(),
  updated_at = now()
WHERE model_id = 'gemini-omni-1.2-flash';

UPDATE model_pricing SET
  base_price_usd = 0.02900000,
  resolution_pricing = '{"480p":"0.029","720p":"0.058","1080p":"0.116"}'::jsonb,
  parameter_pricing = '{"audioAddonPerSecond":"0","imageToVideoMultiplier":"1"}'::jsonb,
  pricing_version = 'v2',
  notes = 'ArgoLink Wan 3.0 published per-second pricing (42% below official list).',
  effective_date = now(),
  updated_at = now()
WHERE model_id = 'wan-3';

UPDATE model_pricing SET
  base_price_usd = 0.02900000,
  resolution_pricing = '{"480p":"0.029","720p":"0.058","1080p":"0.116"}'::jsonb,
  parameter_pricing = '{"audioAddonPerSecond":"0","imageToVideoMultiplier":"1","referenceVideoAddonPerSecond":"0"}'::jsonb,
  pricing_version = 'v2',
  notes = 'ArgoLink HappyWan published per-second pricing (42% below official list).',
  effective_date = now(),
  updated_at = now()
WHERE model_id = 'happywan';

UPDATE model_pricing SET
  base_price_usd = 0.05405400,
  resolution_pricing = '{"480p":"0.054054","720p":"0.108108","1080p":"0.216216"}'::jsonb,
  parameter_pricing = '{"audioAddonPerSecond":"0","imageToVideoMultiplier":"1","referenceVideoAddonPerSecond":"0"}'::jsonb,
  pricing_version = 'v2',
  notes = 'ArgoLink HappyWan Prime published per-second pricing (20% below official list).',
  effective_date = now(),
  updated_at = now()
WHERE model_id = 'happywan-prime';

UPDATE model_pricing SET
  base_price_usd = 0.03200000,
  resolution_pricing = '{"480p":"0.032","720p":"0.056","1080p":"0.10"}'::jsonb,
  parameter_pricing = '{"audioAddonPerSecond":"0","imageToVideoMultiplier":"1"}'::jsonb,
  pricing_version = 'v2',
  notes = 'ArgoLink Grok Imagine Video 1.5 published per-second pricing.',
  effective_date = now(),
  updated_at = now()
WHERE model_id = 'grok-imagine-video-1.5';

UPDATE model_pricing SET
  base_price_usd = 0.03900000,
  resolution_pricing = '{"768p":"0.039","2k":"0.064"}'::jsonb,
  parameter_pricing = '{"audioAddonPerSecond":"0","imageToVideoMultiplier":"1"}'::jsonb,
  pricing_version = 'v2',
  notes = 'ArgoLink MiniMax H3 published per-second pricing (audio included).',
  effective_date = now(),
  updated_at = now()
WHERE model_id = 'minimax-h3';

-- Image models (verified flat rates where documented on argolink.io)
UPDATE model_pricing SET
  base_price_usd = 0.01500000,
  resolution_pricing = '{"1024x576":"0.015","1280x720":"0.015","1024x1024":"0.015","576x1024":"0.015"}'::jsonb,
  parameter_pricing = '{"qualityMultiplier":{"auto":"1","low":"1","medium":"1","high":"1"},"editAddonPerImage":"0"}'::jsonb,
  pricing_version = 'v2',
  notes = 'ArgoLink GPT Image 2.6 Flare flat rate ($0.015 for 1K/2K at any quality).',
  effective_date = now(),
  updated_at = now()
WHERE model_id = 'gpt-image-2.6-flare';

UPDATE model_pricing SET
  base_price_usd = 0.01500000,
  resolution_pricing = '{"1024x576":"0.015","1280x720":"0.015","1024x1024":"0.015","576x1024":"0.015"}'::jsonb,
  parameter_pricing = '{"qualityMultiplier":{"auto":"1","low":"1","medium":"1","high":"1"},"editAddonPerImage":"0"}'::jsonb,
  pricing_version = 'v2',
  notes = 'ArgoLink GPT Image 2.6 Sunburst flat rate ($0.015 for 1K/2K at any quality).',
  effective_date = now(),
  updated_at = now()
WHERE model_id = 'gpt-image-2.6-sunburst';

UPDATE model_pricing SET
  base_price_usd = 0.01500000,
  resolution_pricing = '{"1024x576":"0.015","1280x720":"0.015","1024x1024":"0.015","576x1024":"0.015"}'::jsonb,
  parameter_pricing = '{"qualityMultiplier":{"auto":"1","low":"1","medium":"1","high":"1"},"editAddonPerImage":"0"}'::jsonb,
  pricing_version = 'v2',
  notes = 'ArgoLink GPT Image 2.5 Sunburst flat rate ($0.015 for 1K/2K at any quality).',
  effective_date = now(),
  updated_at = now()
WHERE model_id = 'gpt-image-2.5-sunburst';

UPDATE model_pricing SET
  base_price_usd = 0.01500000,
  resolution_pricing = '{"1024x576":"0.015","1280x720":"0.015","1024x1024":"0.015","576x1024":"0.015"}'::jsonb,
  parameter_pricing = '{"qualityMultiplier":{"auto":"1","low":"1","medium":"1","high":"1"},"editAddonPerImage":"0"}'::jsonb,
  pricing_version = 'v2',
  notes = 'ArgoLink GPT Image 2 flat rate ($0.015 for 1K/2K at any quality).',
  effective_date = now(),
  updated_at = now()
WHERE model_id = 'gpt-image-2';

UPDATE model_pricing SET
  base_price_usd = 0.02000000,
  resolution_pricing = '{"1024x576":"0.02","1280x720":"0.02","1024x1024":"0.02","576x1024":"0.02"}'::jsonb,
  parameter_pricing = '{"qualityMultiplier":{"auto":"1","low":"1","medium":"1","high":"1"}}'::jsonb,
  pricing_version = 'v2',
  notes = 'ArgoLink Nano Banana 3 starting rate ($0.02/image).',
  effective_date = now(),
  updated_at = now()
WHERE model_id = 'nano-banana-3';

UPDATE model_pricing SET
  base_price_usd = 0.00400000,
  resolution_pricing = '{"1024x576":"0.004","1280x720":"0.004","1024x1024":"0.004","576x1024":"0.004"}'::jsonb,
  parameter_pricing = '{"qualityMultiplier":{"auto":"1","low":"1","medium":"1","high":"1"}}'::jsonb,
  pricing_version = 'v2',
  notes = 'ArgoLink Meta Muse Image 2 published flat rate ($0.004/image for 1K/2K).',
  effective_date = now(),
  updated_at = now()
WHERE model_id = 'muse-image-2';

UPDATE model_pricing SET
  base_price_usd = 0.01500000,
  resolution_pricing = '{"1024x576":"0.015","1280x720":"0.015","1024x1024":"0.015","576x1024":"0.015"}'::jsonb,
  parameter_pricing = '{"qualityMultiplier":{"auto":"1","low":"1","medium":"1","high":"1"}}'::jsonb,
  pricing_version = 'v2',
  notes = 'ArgoLink Grok Imagine Image 2.0 published flat rate ($0.015/image for 1K/2K).',
  effective_date = now(),
  updated_at = now()
WHERE model_id = 'grok-imagine-image-2.0';

UPDATE model_pricing SET
  base_price_usd = 0.01000000,
  resolution_pricing = '{"1024x576":"0.01","1280x720":"0.0175","1024x1024":"0.01","576x1024":"0.01"}'::jsonb,
  parameter_pricing = '{"qualityMultiplier":{"auto":"1","low":"1","medium":"1","high":"1"},"referenceImageAddonEach":"0.004"}'::jsonb,
  pricing_version = 'v2',
  notes = 'ArgoLink Seedream 5.5 published pricing ($0.01 1K, $0.0175 2K, +$0.004/ref).',
  effective_date = now(),
  updated_at = now()
WHERE model_id = 'seedream-5.5';

UPDATE model_pricing SET
  base_price_usd = 0.03000000,
  resolution_pricing = '{"1024x576":"0.03","1280x720":"0.03","1024x1024":"0.03","576x1024":"0.03"}'::jsonb,
  parameter_pricing = '{"qualityMultiplier":{"auto":"1","low":"1","medium":"1","high":"1"}}'::jsonb,
  pricing_version = 'v2',
  notes = 'ArgoLink Seedream 5.0 Pro published flat rate ($0.03/image for 1K/2K).',
  effective_date = now(),
  updated_at = now()
WHERE model_id = 'seedream-5.0-pro';
