-- 0023_sold_offline.sql (Postgres)
-- Cash / offline sales: the owner can mark a listing sold outside
-- AuctionFloor (POST /api/markListingSold). A sales row with
-- sold_offline = true carries no invoice, no buyer fee, and no Stripe
-- checkout — the money moved off-platform. The row also makes
-- finalizeEndedAuctions skip the listing and relistListing refuse it,
-- exactly like a sale that closed through the site.
ALTER TABLE sales ADD COLUMN IF NOT EXISTS sold_offline BOOLEAN NOT NULL DEFAULT FALSE;
