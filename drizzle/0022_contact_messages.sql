-- 0022_contact_messages.sql (Postgres)
-- Public "Contact us" form: visitors write in about a listing, a
-- payment/invoice, pickup/delivery, their account/bidding, or anything
-- else. Rows are stored first, then emailed to the owner (fire-and-
-- forget, like the other notification paths). The owner reads them in
-- the Messages view and stamps read_at when handled.
CREATE TABLE IF NOT EXISTS contact_messages (
  id SERIAL PRIMARY KEY,
  sender_name TEXT NOT NULL,
  sender_email TEXT NOT NULL,
  topic TEXT NOT NULL,
  message TEXT NOT NULL,
  listing_ref TEXT,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS contact_messages_created_idx ON contact_messages (created_at DESC);
