// Marketplace-side test for the AuctionFloor Render port.
// Requires a Postgres database (DATABASE_URL) and starts the server
// itself (TEST_PORT). Exercises the non-car Marketplace side added
// Dec 7, 2026:
//   - marketplace listings take title/category/condition (no car fields)
//   - car validation still enforced on the car side
//   - listAuctions side filter keeps the sides separate (cars never
//     leak into Marketplace, items never leak into cars / Steals)
//   - marketplace buyer fee is a flat 2.5% with NO $1 minimum
//     ($800 win -> $20; $5 win -> $0 after whole-dollar rounding)
//   - fixed Buy Now and trade proposals work on marketplace items
//   - invoice text names the 2.5% rate for marketplace sales
//   - relist keeps the marketplace side
//   - listAuctions category filter browses the marketplace floor by
//     category (All = no filter; unknown category = nothing)
import { spawn } from "node:child_process";
import assert from "node:assert/strict";

const PORT = Number(process.env.TEST_PORT || 3103);
const BASE = `http://localhost:${PORT}`;
process.env.PORT = String(PORT);
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://auctionfloor:auctionfloor@localhost:5432/auctionfloor_test";
process.env.SESSION_SECRET = "test-session-secret-long-enough";
process.env.APP_URL = "http://localhost:3103";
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
async function getListing(id, side = "marketplace") {
  const res = await post("/api/listAuctions", { filter: "all", listingType: "all", side });
  eq(res.status, 200, "listAuctions status");
  const row = res.data.listings.find((l) => l.id === id);
  assert.ok(row, `listing ${id} found in listAuctions (side=${side})`);
  return row;
}
async function forceEnd(listingId) {
  const { Client } = await import("pg");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query("UPDATE listings SET ends_at = NOW() - INTERVAL '1 minute' WHERE id = $1", [listingId]);
  await client.end();
}
async function saleFor(listingId) {
  const { Client } = await import("pg");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const sale = (await client.query('SELECT id, listing_id AS "listingId", status, amount, buyer_fee AS "buyerFee", processing_fee AS "processingFee" FROM sales WHERE listing_id = $1', [listingId])).rows[0];
  const buyerMsg = (await client.query(
    "SELECT body FROM messages WHERE listing_id = $1 AND recipient_role = 'buyer' AND delivery_channel = 'in_app' ORDER BY created_at DESC LIMIT 1",
    [listingId])).rows[0];
  await client.end();
  return { sale, buyerMsg: buyerMsg?.body ?? "" };
}

const baseItem = {
  side: "marketplace", itemTitle: "Dewalt 20V drill kit", category: "Tools & Equipment",
  condition: "Good", location: "Chattanooga, TN", zipCode: "37406",
  description: "Marketplace test item.", photo: null,
  sellerName: "Test Seller", sellerPhone: "4235550100", sellerEmail: "seller@example.com",
  durationHours: 72,
};
const baseCar = {
  side: "car", year: 2015, make: "Ford", model: "F-150", trim: "XLT", mileage: 150000,
  condition: "Runs & drives", titleStatus: "Clean title", location: "Chattanooga, TN", zipCode: "37406",
  description: "Marketplace test car.", photo: null,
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

    // 1. Marketplace auction listing: no car fields needed, category and
    //    title stored, car columns null.
    const item = await post("/api/createListing", { ...baseItem, startingPrice: 800, reservePrice: 0, buyNowPrice: 0 });
    eq(item.status, 200, "create marketplace auction status");
    const itemRow = await getListing(item.data.id);
    eq(itemRow.side, "marketplace", "marketplace side");
    eq(itemRow.itemTitle, "Dewalt 20V drill kit", "itemTitle stored");
    eq(itemRow.category, "Tools & Equipment", "category stored");
    eq(itemRow.year, null, "marketplace year null");
    eq(itemRow.make, null, "marketplace make null");
    eq(itemRow.mileage, null, "marketplace mileage null");
    eq(itemRow.titleStatus, null, "marketplace titleStatus null");
    eq(itemRow.listingType, "auction", "marketplace auction type");
    const itemId = item.data.id;
    console.log("marketplace auction created:", itemId);

    // 2. Marketplace validation: missing title / bad category / car
    //    condition are all refused.
    const noTitle = await post("/api/createListing", { ...baseItem, itemTitle: "", startingPrice: 100 });
    eq(noTitle.status, 500, "marketplace listing without title refused");
    const badCat = await post("/api/createListing", { ...baseItem, category: "Cars", startingPrice: 100 });
    eq(badCat.status, 500, "marketplace listing with bad category refused");
    const carCond = await post("/api/createListing", { ...baseItem, condition: "Runs & drives", startingPrice: 100 });
    eq(carCond.status, 500, "marketplace listing with car condition refused");

    // 3. Car validation still enforced: a car listing without year/make/
    //    model/mileage is refused.
    const carNoYear = await post("/api/createListing", { ...baseCar, year: undefined, startingPrice: 400 });
    eq(carNoYear.status, 500, "car listing without year refused");

    // 4. Side separation: the marketplace item never appears on the car
    //    floor (the default, and side=car), and a car never appears on
    //    the marketplace floor.
    const car = await post("/api/createListing", { ...baseCar, model: "F-150 Market", startingPrice: 900, reservePrice: 0, buyNowPrice: 0 });
    eq(car.status, 200, "create control car status");
    const carId = car.data.id;
    const carFloor = await post("/api/listAuctions", { filter: "all", listingType: "all", side: "car" });
    assert.ok(carFloor.data.listings.some((l) => l.id === carId), "car on car floor");
    assert.ok(!carFloor.data.listings.some((l) => l.id === itemId), "marketplace item NOT on car floor");
    const mpFloor = await post("/api/listAuctions", { filter: "all", listingType: "all", side: "marketplace" });
    assert.ok(mpFloor.data.listings.some((l) => l.id === itemId), "marketplace item on marketplace floor");
    assert.ok(!mpFloor.data.listings.some((l) => l.id === carId), "car NOT on marketplace floor");
    const defaultFloor = await post("/api/listAuctions", { filter: "all", listingType: "all" });
    assert.ok(!defaultFloor.data.listings.some((l) => l.id === itemId), "marketplace item NOT on default (car) floor");
    console.log("side separation OK");

    // 5. Marketplace auction finalizes with a flat 2.5% buyer fee.
    //    buyer@example.com is pre-seeded verified, so no deposit hop.
    const bid = await post("/api/placeBid", { listingId: itemId, bidderName: "Test Buyer", bidderPhone: "4235550101", bidderEmail: "buyer@example.com", amount: 800 });
    eq(bid.status, 200, "marketplace placeBid status");
    eq(bid.data.ok, true, "marketplace placeBid ok");
    await forceEnd(itemId);
    const listed = await post("/api/listAuctions", { filter: "ended", side: "marketplace" });
    const ended = listed.data.listings.find((l) => l.id === itemId);
    assert.ok(ended, "ended marketplace listing present");
    eq(ended.sale.status, "sold", "marketplace sale status");
    eq(ended.sale.amount, 800, "marketplace winning bid");
    eq(ended.sale.buyerFee, 20, "marketplace buyer fee 2.5% flat (no $1 minimum, no 5% tier)");
    eq(ended.sale.processingFee, Math.round(820 * 100 * 0.029) + 30, "marketplace admin fee 2.9% + $0.30");
    const { buyerMsg } = await saleFor(itemId);
    assert.ok(buyerMsg.includes("Buyer fee: $20 (2.5% of the winning bid)"), "invoice text names 2.5% buyer fee");
    console.log("marketplace auction fees OK: $20 buyer fee, invoice says 2.5%");

    // 6. Tiny marketplace sale: $5 win -> buyer fee $0 (no $1 minimum).
    const tiny = await post("/api/createListing", { ...baseItem, itemTitle: "Used wrench set", startingPrice: 5, reservePrice: 0, buyNowPrice: 0 });
    eq(tiny.status, 200, "create tiny marketplace item status");
    const tinyBid = await post("/api/placeBid", { listingId: tiny.data.id, bidderName: "Test Buyer", bidderPhone: "4235550101", bidderEmail: "buyer@example.com", amount: 5 });
    eq(tinyBid.status, 200, "tiny placeBid status");
    await forceEnd(tiny.data.id);
    const tinyListed = await post("/api/listAuctions", { filter: "ended", side: "marketplace" });
    const tinyEnded = tinyListed.data.listings.find((l) => l.id === tiny.data.id);
    eq(tinyEnded.sale.buyerFee, 0, "tiny marketplace buyer fee $0 (no $1 minimum)");
    eq(tinyEnded.sale.processingFee, Math.round(5 * 100 * 0.029) + 30, "tiny marketplace admin fee still covers Stripe");
    console.log("tiny sale OK: $0 buyer fee, admin fee", tinyEnded.sale.processingFee, "cents");

    // 7. Marketplace fixed-price Buy Now: fee is 2.5% of the price.
    const fixed = await post("/api/createListing", { ...baseItem, itemTitle: "Toolbox, rolling", listingType: "fixed", startingPrice: 100, reservePrice: 0, buyNowPrice: 0 });
    eq(fixed.status, 200, "create marketplace fixed status");
    const fixedRow = await getListing(fixed.data.id);
    eq(fixedRow.buyNowPrice, 100, "marketplace fixed buyNowPrice = price");
    const bought = await post("/api/buyNow", { listingId: fixed.data.id, buyerName: "Test Buyer", buyerPhone: "4235550101", buyerEmail: "buyer@example.com" });
    eq(bought.status, 200, "marketplace buyNow status");
    eq(bought.data.ok, true, "marketplace buyNow ok");
    const { sale: fixedSale } = await saleFor(fixed.data.id);
    eq(fixedSale.status, "sold", "marketplace fixed sale status");
    eq(fixedSale.amount, 100, "marketplace fixed amount");
    eq(fixedSale.buyerFee, 3, "marketplace fixed buyer fee 2.5% of $100");
    console.log("marketplace fixed Buy Now OK: $3 buyer fee");

    // 8. Marketplace trade: proposal works, bidding refused.
    const trade = await post("/api/createListing", { ...baseItem, itemTitle: "Old anvil", listingType: "trade", startingPrice: 0, reservePrice: 0, buyNowPrice: 0, tradeFor: "A welder" });
    eq(trade.status, 200, "create marketplace trade status");
    const tradeRow = await getListing(trade.data.id);
    eq(tradeRow.tradeFor, "A welder", "marketplace tradeFor stored");
    const tradeBid = await post("/api/placeBid", { listingId: trade.data.id, bidderName: "Buyer", bidderPhone: "4235550101", bidderEmail: "buyer@example.com", amount: 50 });
    eq(tradeBid.status, 500, "bid on marketplace trade listing refused");
    const proposal = await post("/api/proposeTrade", { listingId: trade.data.id, proposerName: "Trader", proposerPhone: "4235550102", proposerEmail: "trader@example.com", offerText: "A running welder" });
    eq(proposal.status, 200, "marketplace trade proposal ok");
    console.log("marketplace trade OK");

    // 9. Relist keeps the marketplace side. Use a fresh unsold item:
    //    a sold listing can't be relisted.
    const unsold = await post("/api/createListing", { ...baseItem, itemTitle: "Socket set", startingPrice: 50, reservePrice: 0, buyNowPrice: 0 });
    eq(unsold.status, 200, "create unsold marketplace item status");
    await forceEnd(unsold.data.id);
    let ownerCookie = null;
    const setup = await post("/api/owner/setup", { email: "owner@example.com", password: "test-password-123" });
    if (setup.status === 200) {
      ownerCookie = setup.cookie;
    } else {
      const login = await post("/api/owner/login", { email: "owner@example.com", password: "test-password-123" });
      eq(login.status, 200, "owner login");
      ownerCookie = login.cookie;
    }
    const relist = await post("/api/relistListing", { listingId: unsold.data.id, durationHours: 72, startingPrice: 50, reservePrice: 0, buyNowPrice: 0 }, ownerCookie);
    eq(relist.status, 200, "marketplace relist status");
    const relisted = await getListing(relist.data.id);
    eq(relisted.side, "marketplace", "relist keeps marketplace side");
    eq(relisted.itemTitle, "Socket set", "relist keeps item title");
    eq(relisted.category, "Tools & Equipment", "relist keeps category");
    console.log("marketplace relist OK:", relist.data.id);

    // 10. Category browse filter: listAuctions with category= narrows
    //    the marketplace floor to that category; no category = all.
    const toolItem = await post("/api/createListing", { ...baseItem, itemTitle: "Filter test drill", category: "Tools & Equipment", startingPrice: 30, reservePrice: 0, buyNowPrice: 0 });
    eq(toolItem.status, 200, "create category filter tools item status");
    const elecItem = await post("/api/createListing", { ...baseItem, itemTitle: "Filter test radio", category: "Electronics", startingPrice: 40, reservePrice: 0, buyNowPrice: 0 });
    eq(elecItem.status, 200, "create category filter electronics item status");
    const toolsOnly = await post("/api/listAuctions", { filter: "all", listingType: "all", side: "marketplace", category: "Tools & Equipment" });
    assert.ok(toolsOnly.data.listings.some((l) => l.id === toolItem.data.id), "category Tools shows tools item");
    assert.ok(!toolsOnly.data.listings.some((l) => l.id === elecItem.data.id), "category Tools hides electronics item");
    const elecOnly = await post("/api/listAuctions", { filter: "all", listingType: "all", side: "marketplace", category: "Electronics" });
    assert.ok(elecOnly.data.listings.some((l) => l.id === elecItem.data.id), "category Electronics shows electronics item");
    assert.ok(!elecOnly.data.listings.some((l) => l.id === toolItem.data.id), "category Electronics hides tools item");
    const noCat = await post("/api/listAuctions", { filter: "all", listingType: "all", side: "marketplace" });
    assert.ok(noCat.data.listings.some((l) => l.id === toolItem.data.id), "no category shows tools item");
    assert.ok(noCat.data.listings.some((l) => l.id === elecItem.data.id), "no category shows electronics item");
    const bogus = await post("/api/listAuctions", { filter: "all", listingType: "all", side: "marketplace", category: "No Such Category" });
    assert.ok(!bogus.data.listings.some((l) => l.id === toolItem.data.id), "unknown category hides tools item");
    assert.ok(!bogus.data.listings.some((l) => l.id === elecItem.data.id), "unknown category hides electronics item");
    console.log("marketplace category filter OK");

    console.log("\nMARKETPLACE TEST PASSED");
  } finally {
    server?.kill();
  }
}

main().catch((err) => {
  console.error("MARKETPLACE TEST FAILED:", err);
  server?.kill();
  process.exit(1);
});
