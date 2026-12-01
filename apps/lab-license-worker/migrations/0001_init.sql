CREATE TABLE skus (
  sku TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  duration_days INTEGER CHECK (duration_days IS NULL OR (duration_days >= 1 AND duration_days <= 3650)),
  duration_months INTEGER CHECK (duration_months IS NULL OR duration_months IN (1, 3, 12)),
  price_cny INTEGER NOT NULL DEFAULT 0 CHECK (price_cny >= 0),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  CHECK (
    (duration_days IS NOT NULL AND duration_months IS NULL) OR
    (duration_days IS NULL AND duration_months IS NOT NULL)
  )
);

CREATE TABLE cards (
  card_hash TEXT PRIMARY KEY,
  sku TEXT NOT NULL,
  duration_days INTEGER CHECK (duration_days IS NULL OR (duration_days >= 1 AND duration_days <= 3650)),
  duration_months INTEGER CHECK (duration_months IS NULL OR duration_months IN (1, 3, 12)),
  note TEXT,
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'redeemed', 'revoked')),
  created_at INTEGER NOT NULL,
  redeemed_at INTEGER,
  pass_id TEXT UNIQUE,
  CHECK (
    (duration_days IS NOT NULL AND duration_months IS NULL) OR
    (duration_days IS NULL AND duration_months IS NOT NULL)
  )
);

CREATE TABLE passes (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL DEFAULT 'raccoon.laboratory' CHECK (scope = 'raccoon.laboratory'),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  expires_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE devices (
  pass_id TEXT NOT NULL REFERENCES passes(id),
  public_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  activated_at INTEGER NOT NULL,
  PRIMARY KEY (pass_id, public_key)
);

CREATE TABLE nonces (
  public_key TEXT NOT NULL,
  nonce TEXT NOT NULL,
  used_at INTEGER NOT NULL,
  PRIMARY KEY (public_key, nonce)
);

INSERT INTO skus (sku, label, duration_days, duration_months, price_cny) VALUES
  ('lab-trial-7d', '实验室 7 天体验码', 7, NULL, 500),
  ('lab-month', '实验室月卡', NULL, 1, 2900),
  ('lab-quarter', '实验室季卡', NULL, 3, 6900),
  ('lab-year', '实验室年卡', NULL, 12, 19900);
