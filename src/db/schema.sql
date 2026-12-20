CREATE TABLE IF NOT EXISTS urls (
  id BIGSERIAL PRIMARY KEY,
  short_code VARCHAR(32) UNIQUE NOT NULL,
  original_url TEXT NOT NULL,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS click_events (
  id BIGSERIAL PRIMARY KEY,
  url_id BIGINT NOT NULL REFERENCES urls(id) ON DELETE CASCADE,
  ip_hash VARCHAR(64) NOT NULL,
  browser VARCHAR(64),
  os VARCHAR(64),
  device VARCHAR(32),
  referrer TEXT,
  clicked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Composite index for fast time-range & per-link analytics queries
CREATE INDEX IF NOT EXISTS idx_click_events_url_time
  ON click_events (url_id, clicked_at DESC);
