-- Mesina Farms CRM v2.11.6 additive migration. Safe to run more than once.
ALTER TABLE agents ADD COLUMN IF NOT EXISTS discount_pin_hash TEXT;
CREATE TABLE IF NOT EXISTS discount_codes (
 id BIGSERIAL PRIMARY KEY, code VARCHAR(32) NOT NULL UNIQUE,
 generated_by BIGINT NOT NULL REFERENCES agents(agent_id),
 discount_type VARCHAR(12) NOT NULL CHECK(discount_type IN ('percent','fixed')),
 discount_value NUMERIC(14,2) NOT NULL CHECK(discount_value>0),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL,
 redeemed_at TIMESTAMPTZ, redeemed_by BIGINT REFERENCES agents(agent_id),
 order_id BIGINT, status VARCHAR(16) NOT NULL DEFAULT 'Generated'
 CHECK(status IN ('Generated','Applied','Expired','Revoked'))
);
CREATE INDEX IF NOT EXISTS idx_discount_codes_audit ON discount_codes(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_discount_codes_expiry ON discount_codes(expires_at,status);
