CREATE TABLE dmosh_deliveries (
  order_id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  lease_until INTEGER NOT NULL,
  sent_at INTEGER
);
