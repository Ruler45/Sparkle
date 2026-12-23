ALTER TABLE credit_wallets ADD COLUMN IF NOT EXISTS lifetime_gift_credits BIGINT NOT NULL DEFAULT 0 CHECK (lifetime_gift_credits >= 0);
