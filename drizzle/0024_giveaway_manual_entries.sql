-- 0024_giveaway_manual_entries.sql (Postgres)
-- Manual giveaway entry tallies for sources with no automated feed:
-- apparel (Printify orders, 1 entry per $1 merchandise) and free
-- mail-in cards (1 entry per card). Each row is one tally batch added
-- by the owner (POST /api/giveaway/manualEntries); stats sum by kind.
-- Negative entries are allowed so a refund / miscount can be corrected
-- with an offsetting row instead of editing history.
CREATE TABLE IF NOT EXISTS giveaway_manual_entries (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('apparel', 'mailIn')),
  entries INTEGER NOT NULL,
  note TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
