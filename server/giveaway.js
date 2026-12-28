// Live giveaway entry counter + odds (Dec 28, 2026 – Jan 26, 2027,
// drawing Jan 27, $500 cash).
//
// Entry sources:
//   apparel — manual tally rows (Printify has no feed here): 1/$1
//   mailIn  — manual tally rows (index cards): 1/card
//   postCar — 50 per car listing created in the entry period
//   buyCar  — 50 per completed, paid car purchase in the period
//
// Counting notes / assumptions:
// - Listings are hard-deleted (deleteListing removes the row), so a
//   deleted/withdrawn listing simply stops counting — that matches
//   the rules ("entries are removed if deleted before the drawing").
// - No VIN column exists, so relists of the same vehicle are deduped
//   by seller email (fallback phone) + year/make/model/mileage. A
//   relist copies all of those verbatim, so it collapses to one award;
//   two genuinely different cars with identical year/make/model/miles
//   from the same seller would also collapse (rare, owner can offset
//   with a manual apparel-kind correction if it ever matters — better:
//   add a note and adjust via a manual row).
// - Marketplace-side listings never count; only side='car'.
// - buyCar counts sales with status='sold' that are PAID in period:
//   invoice_paid_at in period (Stripe checkout completed), or
//   sold_offline rows created in period (owner-marked cash sale —
//   money moved off-platform, treated as completed+paid). A winning
//   bid / unpaid invoice does not count. Marketplace sales excluded
//   via the listings join (side='car').
// - Timestamps are naive `timestamp` columns written by a UTC server
//   (Render), so period bounds below are the ET window expressed in
//   UTC: Dec 28, 2026 00:00 ET = 05:00Z; Jan 26, 2027 23:59 ET ends
//   at Jan 27, 2027 05:00Z (exclusive).
import { Router } from "express";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db.js";
import { ownerFromRequest } from "./auth.js";

export const giveaway = Router();

const PERIOD_START_UTC = "2026-12-28 05:00:00"; // Dec 28, 2026 00:00 ET
const PERIOD_END_UTC = "2027-01-27 05:00:00"; // Jan 27, 2027 00:00 ET (exclusive)
const POST_CAR_ENTRIES = 50;
const BUY_CAR_ENTRIES = 50;
const CACHE_MS = 60 * 1000;

let cache = null; // { at: epochMs, body }

async function computeStats() {
  const breakdown = { apparel: 0, postCar: 0, buyCar: 0, mailIn: 0 };
  let partial = false;

  // Manual tallies (apparel + mail-in). Table comes from migration
  // 0024, which runs on startup; CREATE IF NOT EXISTS is belt-and-
  // braces so stats never 500 on a fresh/odd deploy.
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS giveaway_manual_entries (
        id SERIAL PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('apparel', 'mailIn')),
        entries INTEGER NOT NULL,
        note TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )`);
    const rows = await db.execute(sql`
      SELECT kind, COALESCE(SUM(entries), 0)::int AS total
      FROM giveaway_manual_entries GROUP BY kind`);
    for (const r of rows.rows) {
      if (r.kind === "apparel") breakdown.apparel = r.total;
      if (r.kind === "mailIn") breakdown.mailIn = r.total;
    }
  } catch (e) {
    console.error("giveaway manual entries error:", e.message);
    partial = true;
  }

  try {
    const rows = await db.execute(sql`
      SELECT COUNT(DISTINCT (
        COALESCE(NULLIF(LOWER(TRIM(seller_email)), ''), NULLIF(TRIM(seller_phone), ''), LOWER(TRIM(seller_name)))
        || '|' || COALESCE(year::text, '') || '|' || LOWER(COALESCE(make, ''))
        || '|' || LOWER(COALESCE(model, '')) || '|' || COALESCE(mileage::text, '')
      ))::int AS vehicles
      FROM listings
      WHERE side = 'car'
        AND created_at >= ${PERIOD_START_UTC}::timestamp
        AND created_at < ${PERIOD_END_UTC}::timestamp`);
    breakdown.postCar = (rows.rows[0]?.vehicles ?? 0) * POST_CAR_ENTRIES;
  } catch (e) {
    console.error("giveaway postCar error:", e.message);
    partial = true;
  }

  try {
    const rows = await db.execute(sql`
      SELECT COUNT(*)::int AS sales_count
      FROM sales s JOIN listings l ON l.id = s.listing_id
      WHERE l.side = 'car' AND s.status = 'sold'
        AND (
          (s.invoice_paid_at >= ${PERIOD_START_UTC}::timestamp
           AND s.invoice_paid_at < ${PERIOD_END_UTC}::timestamp)
          OR (s.sold_offline = TRUE
              AND s.created_at >= ${PERIOD_START_UTC}::timestamp
              AND s.created_at < ${PERIOD_END_UTC}::timestamp)
        )`);
    breakdown.buyCar = (rows.rows[0]?.sales_count ?? 0) * BUY_CAR_ENTRIES;
  } catch (e) {
    console.error("giveaway buyCar error:", e.message);
    partial = true;
  }

  const totalEntries = breakdown.apparel + breakdown.postCar + breakdown.buyCar + breakdown.mailIn;
  return { totalEntries, breakdown, updatedAt: new Date().toISOString(), ...(partial ? { partial: true } : {}) };
}

// GET /api/giveaway/stats — public, cached 60s. Always 200: on DB
// trouble it returns whatever it could count (zeros worst case) with
// partial:true, so the banner/panel degrade instead of breaking.
giveaway.get("/giveaway/stats", async (req, res) => {
  if (cache && Date.now() - cache.at < CACHE_MS) return res.json(cache.body);
  let body;
  try {
    body = await computeStats();
  } catch (e) {
    console.error("giveaway stats error:", e.message);
    body = {
      totalEntries: 0,
      breakdown: { apparel: 0, postCar: 0, buyCar: 0, mailIn: 0 },
      updatedAt: new Date().toISOString(),
      partial: true,
    };
  }
  cache = { at: Date.now(), body };
  res.json(body);
});

// POST /api/giveaway/manualEntries — owner-only tally add.
// Auth: logged-in owner session (same as requireOwner elsewhere), OR
// header `x-giveaway-admin-key: $GIVEAWAY_ADMIN_KEY` when that env var
// is set (for curl from the command line without a browser session).
// Body: { kind: "apparel" | "mailIn", entries: int (may be negative
// to correct), note?: string }
giveaway.post("/giveaway/manualEntries", async (req, res, next) => {
  try {
    const envKey = process.env.GIVEAWAY_ADMIN_KEY;
    const headerKey = req.headers["x-giveaway-admin-key"];
    const keyOk = Boolean(envKey) && typeof headerKey === "string" && headerKey === envKey;
    if (!keyOk) {
      const owner = await ownerFromRequest(req);
      if (!owner) {
        const err = new Error("Only the site owner can do that — log in first.");
        err.status = 403;
        throw err;
      }
    }
    const parsed = z.object({
      kind: z.enum(["apparel", "mailIn"]),
      entries: z.number().int().min(-100000).max(100000).refine((n) => n !== 0, "entries can't be 0"),
      note: z.string().trim().max(300).optional(),
    }).safeParse(req.body ?? {});
    if (!parsed.success) {
      const err = new Error(parsed.error.issues.map((i) => i.message).join("; "));
      err.status = 400;
      throw err;
    }
    const { kind, entries, note } = parsed.data;
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS giveaway_manual_entries (
        id SERIAL PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('apparel', 'mailIn')),
        entries INTEGER NOT NULL,
        note TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )`);
    const inserted = await db.execute(sql`
      INSERT INTO giveaway_manual_entries (kind, entries, note)
      VALUES (${kind}, ${entries}, ${note ?? null}) RETURNING id`);
    cache = null; // next stats read reflects the new tally immediately
    res.json({ ok: true, id: inserted.rows[0]?.id ?? null, kind, entries });
  } catch (e) {
    next(e);
  }
});
