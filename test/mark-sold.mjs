// Mark-as-sold test for AuctionFloor.
// Requires a Postgres database (DATABASE_URL) and nothing else — same
// setup as test/smoke.mjs (it spawns the server itself). Exercises
// POST /api/markListingSold (owner-only): refused without an owner
// login; a live listing marked sold with a cash price shows Sold with
// soldOffline true and no invoice/fee fields; bidding and Buy Now are
// refused afterwards; marking again and relisting are refused; a
// listing marked sold with no price records a null amount; an
// ended-unsold listing (no_sale row) can still be marked sold.
// Cleans up its listings afterwards.
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.TEST_PORT || 3103);
const BASE = `http://localhost:${PORT}`;
process.env.PORT = String(PORT);
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://postgres:postgres@localhost:5432/auctionfloor_test";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-session-secret";
process.env.APP_URL = `http://localhost:${PORT}`;
process.env.UPLOADS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "af-marksold-uploads-"));
delete process.env.STRIPE_SECRET_KEY;

let server;
async function waitForHealth() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("server did not become healthy");
}
async function post(pathname, body, cookie) {
  const res = await fetch(`${BASE}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, cookie: res.headers.get("set-cookie") };
}
async function sql(query, params = []) {
  const { Client } = await import("pg");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return await client.query(query, params);
  } finally {
    await client.end();
  }
}
const eq = (a, b, label) => assert.equal(a, b, `${label}: got ${a}, want ${b}`);

async function createListing(make, model, extra = {}) {
  const created = await post("/api/createListing", {
    year: 2012, make, model, trim: "LT", mileage: 260000,
    condition: "Runs & drives", titleStatus: "Clean title", location: "Palmer, TN", zipCode: "37365",
    description: "Mark-sold-test truck.", photo: null,
    sellerName: "Mark Sold Seller", sellerPhone: "4235550199", sellerEmail: "marksold-seller@example.com",
    privateSeller: false, noMechanicalIssuesConfirmed: true,
    startingPrice: 6800, reservePrice: 7000, buyNowPrice: 7200, durationHours: 72,
    ...extra,
  });
  eq(created.status, 200, `createListing ${make} ${model} status`);
  return created.data.id;
}

async function main() {
  server = spawn("node", ["server.js"], { cwd: new URL("..", import.meta.url).pathname, env: process.env, stdio: "pipe" });
  server.stdout.on("data", (d) => process.stdout.write(`[server] ${d}`));
  server.stderr.on("data", (d) => process.stderr.write(`[server] ${d}`));
  const createdIds = [];
  try {
    await waitForHealth();
    console.log("health OK");

    // Owner login: first run sets the owner up, later runs log in.
    let ownerCookie = null;
    const setup = await post("/api/owner/setup", { email: "owner@example.com", password: "test-password-123" });
    if (setup.status === 200) {
      ownerCookie = setup.cookie;
    } else {
      const login = await post("/api/owner/login", { email: "owner@example.com", password: "test-password-123" });
      eq(login.status, 200, "owner login");
      ownerCookie = login.cookie;
    }
    assert.ok(ownerCookie, "owner cookie present");
    console.log("owner login OK");

    // 1. Live listing A: anonymous mark-as-sold refused, owner succeeds.
    const listingA = await createListing("Chevrolet", "Silverado");
    createdIds.push(listingA);
    const anon = await post("/api/markListingSold", { listingId: listingA, soldPrice: 7000 });
    eq(anon.status, 403, "mark sold without owner login refused");
    const marked = await post("/api/markListingSold", { listingId: listingA, soldPrice: 7000 }, ownerCookie);
    eq(marked.status, 200, "mark sold status");
    eq(marked.data.ok, true, "mark sold ok");
    const detailA = (await post("/api/getAuction", { id: listingA })).data.listing;
    eq(detailA.isEnded, true, "A ended once marked sold");
    eq(detailA.sale.status, "sold", "A sale status sold");
    eq(detailA.sale.soldOffline, true, "A sale flagged sold offline");
    eq(detailA.sale.amount, 7000, "A cash price recorded");
    eq(detailA.sale.buyerFee, 0, "A no buyer fee on a cash sale");
    eq(detailA.sale.winnerName, "Cash sale", "A winner reads Cash sale");
    console.log("live mark-as-sold OK");

    // 2. No more bids, no Buy Now, no second marking, no relist.
    await sql("INSERT INTO verified_bidders (email) VALUES ('marksold-buyer@example.com') ON CONFLICT (email) DO NOTHING");
    const bidA = await post("/api/placeBid", { listingId: listingA, bidderName: "Mark Sold Buyer", bidderPhone: "4235550101", bidderEmail: "marksold-buyer@example.com", amount: 7100 });
    eq(bidA.status, 500, "bid after mark sold refused");
    assert.match(bidA.data.error || "", /already closed|has ended/, "bid refusal message");
    const buyA = await post("/api/buyNow", { listingId: listingA, buyerName: "Mark Sold Buyer", buyerPhone: "4235550101", buyerEmail: "marksold-buyer@example.com" });
    eq(buyA.status, 500, "buy now after mark sold refused");
    const again = await post("/api/markListingSold", { listingId: listingA, soldPrice: 7000 }, ownerCookie);
    eq(again.status, 500, "second mark sold refused");
    assert.match(again.data.error || "", /already closed/, "second marking refusal message");
    const relistA = await post("/api/relistListing", { listingId: listingA, durationHours: 168, startingPrice: 6800, reservePrice: 0, buyNowPrice: 0 }, ownerCookie);
    eq(relistA.status, 500, "relist of cash-sold car refused");
    assert.match(relistA.data.error || "", /already sold/, "sold relist refusal message");
    console.log("post-sale refusals OK");

    // 3. Listing B: marked sold with no price — amount stays null.
    const listingB = await createListing("Ford", "F-150");
    createdIds.push(listingB);
    const markedB = await post("/api/markListingSold", { listingId: listingB }, ownerCookie);
    eq(markedB.status, 200, "mark sold without price status");
    const detailB = (await post("/api/getAuction", { id: listingB })).data.listing;
    eq(detailB.sale.status, "sold", "B sale status sold");
    eq(detailB.sale.soldOffline, true, "B sale flagged sold offline");
    eq(detailB.sale.amount, null, "B amount null without a price");
    console.log("no-price mark-as-sold OK");

    // 4. Listing C: ends unsold (no_sale row), then marked sold — the
    // finalize row is upgraded in place, not duplicated.
    const listingC = await createListing("GMC", "Sierra");
    createdIds.push(listingC);
    await sql("UPDATE listings SET ends_at = NOW() - INTERVAL '1 minute' WHERE id = $1", [listingC]);
    const listed = await post("/api/listAuctions", { filter: "ended" });
    eq(listed.status, 200, "listAuctions status");
    const endedC = listed.data.listings.find((l) => l.id === listingC);
    eq(endedC.sale.status, "no_sale", "C finalized as no_sale");
    const markedC = await post("/api/markListingSold", { listingId: listingC, soldPrice: 6500 }, ownerCookie);
    eq(markedC.status, 200, "mark sold after no_sale status");
    const detailC = (await post("/api/getAuction", { id: listingC })).data.listing;
    eq(detailC.sale.status, "sold", "C upgraded to sold");
    eq(detailC.sale.soldOffline, true, "C sale flagged sold offline");
    eq(detailC.sale.amount, 6500, "C cash price recorded");
    const saleRows = (await sql("SELECT COUNT(*) AS n FROM sales WHERE listing_id = $1", [listingC])).rows[0];
    eq(Number(saleRows.n), 1, "C has exactly one sale row");
    console.log("ended-unsold mark-as-sold OK");

    console.log("\nMARK-SOLD TEST PASSED");
  } finally {
    for (const id of createdIds) {
      await post("/api/deleteListing", { id }).catch(() => {});
    }
    fs.rmSync(process.env.UPLOADS_DIR, { recursive: true, force: true });
    server?.kill();
  }
}

main().catch((err) => {
  console.error("MARK-SOLD TEST FAILED:", err);
  server?.kill();
  process.exit(1);
});
