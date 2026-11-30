-- 0020_listing_type_and_trade.sql (Postgres)
-- Listing types: auction (default, existing behavior), fixed (set price,
-- no bidding — the buyer uses Buy Now at the fixed price), trade (no price
-- — buyers propose trades instead). trade_for records what the seller
-- wants in trade. trade_proposals stores buyer trade offers for a listing;
-- the proposal is also emailed to the seller (and the owner) on receipt.
ALTER TABLE listings ADD COLUMN IF NOT EXISTS listing_type TEXT NOT NULL DEFAULT 'auction';
ALTER TABLE listings ADD COLUMN IF NOT EXISTS trade_for TEXT;
CREATE TABLE IF NOT EXISTS trade_proposals (
  id SERIAL PRIMARY KEY,
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  proposer_name TEXT NOT NULL,
  proposer_phone TEXT,
  proposer_email TEXT NOT NULL,
  offer_text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS trade_proposals_listing_idx ON trade_proposals (listing_id);
