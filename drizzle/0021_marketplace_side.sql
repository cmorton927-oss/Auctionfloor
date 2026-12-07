-- 0021_marketplace_side.sql (Postgres)
-- Marketplace (non-car) side: every listing gains a side ('car' or
-- 'marketplace'), plus a category and an item title for marketplace
-- items. Car fields (year/make/model/mileage/title_status) become
-- nullable because marketplace items have none of those — car rows
-- keep their values, and car-side validation still requires them.
ALTER TABLE listings ADD COLUMN IF NOT EXISTS side TEXT NOT NULL DEFAULT 'car';
ALTER TABLE listings ADD COLUMN IF NOT EXISTS category TEXT;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS item_title TEXT;
ALTER TABLE listings ALTER COLUMN year DROP NOT NULL;
ALTER TABLE listings ALTER COLUMN make DROP NOT NULL;
ALTER TABLE listings ALTER COLUMN model DROP NOT NULL;
ALTER TABLE listings ALTER COLUMN mileage DROP NOT NULL;
ALTER TABLE listings ALTER COLUMN title_status DROP NOT NULL;
