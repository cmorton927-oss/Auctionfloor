// Listing-types test for the AuctionFloor Render port.
// Requires a Postgres database (DATABASE_URL) and starts the server
// itself (TEST_PORT). Exercises the three listing types added for the
// For Sale / Steals & Deals / Trades Only pages:
//   - fixed: create normalizes buyNowPrice = startingPrice, reserve null
//   - trade: create forces startingPrice 0 and requires tradeFor
//   - placeBid refuses fixed and trade listings
//   - proposeTrade works on trade listings and refuses the others
//   - listAuctions listingType filter returns only that type
import { spawn } from "node:child_process";
import assert from "node:assert/strict";

const PORT = Number(process.env.TEST_PORT || 3102);
const BASE = `http://localhost:${PORT}`;
process.env.PORT = String(PORT);
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://auctionfloor:auctionfloor@localhost:5432/auctionfloor_test";
process.env.SESSION_SECRET = "test-session-secret-long-enough";
process.env.APP_URL = "http://localhost:3102";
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
async function post(path, body, cookie) {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, cookie: res.headers.get("set-cookie") };
}
const eq = (a, b, label) => assert.equal(a, b, `${label}: got ${a}, want ${b}`);
// createListing returns only { id }; read the row back through
// listAuctions (the same shape the client renders).
async function getListing(id) {
  const res = await post("/api/listAuctions", { filter: "all", listingType: "all" });
  eq(res.status, 200, "listAuctions status");
  const row = res.data.listings.find((l) => l.id === id);
  assert.ok(row, `listing ${id} found in listAuctions`);
  return row;
}

const baseListing = {
  year: 2015, make: "Ford", model: "F-150", trim: "XLT", mileage: 150000,
  condition: "Runs & drives", titleStatus: "Clean title", location: "Chattanooga, TN", zipCode: "37406",
  description: "Listing-types test car.", photo: null,
  sellerName: "Test Seller", sellerPhone: "4235550100", sellerEmail: "seller@example.com",
  noMechanicalIssuesConfirmed: true,
  durationHours: 72,
};

async function main() {
  server = spawn("node", ["server.js"], { cwd: new URL("..", import.meta.url).pathname, env: process.env, stdio: "pipe" });
  server.stdout.on("data", (d) => process.stdout.write(`[server] ${d}`));
  server.stderr.on("data", (d) => process.stderr.write(`[server] ${d}`));
  try {
    await waitForHealth();
    console.log("health OK");

    // 1. Fixed-price listing: Buy Now becomes the set price, no reserve.
    const fixed = await post("/api/createListing", {
      ...baseListing, model: "F-150 Fixed", listingType: "fixed",
      startingPrice: 2500, reservePrice: 0, buyNowPrice: 0,
    });
    eq(fixed.status, 200, "create fixed listing status");
    const fixedRow = await getListing(fixed.data.id);
    eq(fixedRow.listingType, "fixed", "fixed listingType");
    eq(fixedRow.buyNowPrice, 2500, "fixed buyNowPrice = startingPrice");
    eq(fixedRow.reservePrice, null, "fixed reservePrice null");
    const fixedId = fixed.data.id;
    console.log("fixed listing created:", fixedId);

    // 2. Trade-only listing: price forced to 0, tradeFor stored.
    const trade = await post("/api/createListing", {
      ...baseListing, model: "F-150 Trade", listingType: "trade",
      startingPrice: 9999, reservePrice: 0, buyNowPrice: 0, tradeFor: "A running truck",
    });
    eq(trade.status, 200, "create trade listing status");
    const tradeRow = await getListing(trade.data.id);
    eq(tradeRow.listingType, "trade", "trade listingType");
    eq(tradeRow.startingPrice, 0, "trade startingPrice forced to 0");
    eq(tradeRow.tradeFor, "A running truck", "trade tradeFor stored");
    const tradeId = trade.data.id;
    console.log("trade listing created:", tradeId);

    // 3. Trade listing without tradeFor must be refused.
    const tradeBad = await post("/api/createListing", {
      ...baseListing, model: "F-150 Trade Bad", listingType: "trade",
      startingPrice: 0, reservePrice: 0, buyNowPrice: 0, tradeFor: "",
    });
    eq(tradeBad.status, 500, "trade listing without tradeFor refused");

    // 4. Control: plain auction listing still works as before.
    const auction = await post("/api/createListing", {
      ...baseListing, model: "F-150 Auction",
      startingPrice: 400, reservePrice: 0, buyNowPrice: 0,
    });
    eq(auction.status, 200, "create auction listing status");
    const auctionRow = await getListing(auction.data.id);
    eq(auctionRow.listingType, "auction", "auction listingType default");
    const auctionId = auction.data.id;
    console.log("auction listing created:", auctionId);

    // 5. Bidding is closed on fixed and trade listings.
    const bidFixed = await post("/api/placeBid", { listingId: fixedId, bidderName: "Buyer", bidderPhone: "4235550101", bidderEmail: "buyer@example.com", amount: 2600 });
    eq(bidFixed.status, 500, "bid on fixed listing refused");
    const bidTrade = await post("/api/placeBid", { listingId: tradeId, bidderName: "Buyer", bidderPhone: "4235550101", bidderEmail: "buyer@example.com", amount: 100 });
    eq(bidTrade.status, 500, "bid on trade listing refused");

    // 6. Trade proposals: accepted on the trade listing, refused elsewhere.
    const proposal = await post("/api/proposeTrade", {
      listingId: tradeId, proposerName: "Trader", proposerPhone: "4235550102", proposerEmail: "trader@example.com",
      offerText: "My 2018 Silverado, runs great, straight trade.",
    });
    eq(proposal.status, 200, "proposeTrade on trade listing status");
    eq(proposal.data.ok, true, "proposeTrade ok");
    console.log("trade proposal accepted");
    const proposalAuction = await post("/api/proposeTrade", {
      listingId: auctionId, proposerName: "Trader", proposerPhone: "4235550102", proposerEmail: "trader@example.com",
      offerText: "My Silverado for your auction car.",
    });
    eq(proposalAuction.status, 500, "proposeTrade on auction listing refused");
    const proposalFixed = await post("/api/proposeTrade", {
      listingId: fixedId, proposerName: "Trader", proposerPhone: "4235550102", proposerEmail: "trader@example.com",
      offerText: "My Silverado for your fixed-price car.",
    });
    eq(proposalFixed.status, 500, "proposeTrade on fixed listing refused");

    // 7. listAuctions filters by listing type.
    const onlyFixed = await post("/api/listAuctions", { filter: "all", listingType: "fixed" });
    eq(onlyFixed.status, 200, "listAuctions fixed status");
    assert.ok(onlyFixed.data.listings.some((l) => l.id === fixedId), "fixed filter includes the fixed listing");
    assert.ok(onlyFixed.data.listings.every((l) => l.listingType === "fixed"), "fixed filter returns only fixed listings");
    const onlyTrade = await post("/api/listAuctions", { filter: "all", listingType: "trade" });
    assert.ok(onlyTrade.data.listings.some((l) => l.id === tradeId), "trade filter includes the trade listing");
    assert.ok(onlyTrade.data.listings.every((l) => l.listingType === "trade"), "trade filter returns only trade listings");
    const onlyAuction = await post("/api/listAuctions", { filter: "all", listingType: "auction" });
    assert.ok(onlyAuction.data.listings.some((l) => l.id === auctionId), "auction filter includes the auction listing");
    assert.ok(onlyAuction.data.listings.every((l) => l.listingType === "auction"), "auction filter returns only auctions");
    const all = await post("/api/listAuctions", { filter: "all", listingType: "all" });
    assert.ok([fixedId, tradeId, auctionId].every((id) => all.data.listings.some((l) => l.id === id)), "all filter includes every type");
    console.log("listAuctions type filters OK");

    console.log("\nLISTING-TYPES TEST PASSED");
  } finally {
    if (server) server.kill();
  }
}

main().catch((e) => {
  console.error("LISTING-TYPES TEST FAILED:", e);
  if (server) server.kill();
  process.exit(1);
});
