// Contact-messages test for the AuctionFloor Render port.
// Requires a Postgres database (DATABASE_URL) and starts the server
// itself on TEST_PORT. Exercises the public "Contact us" form end to
// end: validation (bad email / short message / bad topic / too-long
// message all rejected), storage, owner-only list + mark-as-read
// gating, and the public owner-contact fields on getOwnerContact.
// No SendGrid key is set in test, so the owner email is the
// "not configured" no-op branch — the submit must still return ok.
import { spawn } from "node:child_process";
import assert from "node:assert/strict";

const PORT = Number(process.env.TEST_PORT || 3102);
const BASE = `http://localhost:${PORT}`;
process.env.PORT = String(PORT);
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://auctionfloor:auctionfloor@localhost:5432/auctionfloor_test";
process.env.SESSION_SECRET = "test-session-secret-long-enough";
process.env.APP_URL = "http://localhost:3102";
delete process.env.STRIPE_SECRET_KEY;
delete process.env.SENDGRID_API_KEY;
delete process.env.EMAIL_FROM;

const SENDER = "contact-test@example.com";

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

async function main() {
  server = spawn("node", ["server.js"], { cwd: new URL("..", import.meta.url).pathname, env: process.env, stdio: "pipe" });
  server.stdout.on("data", (d) => process.stdout.write(`[server] ${d}`));
  server.stderr.on("data", (d) => process.stderr.write(`[server] ${d}`));
  try {
    await waitForHealth();
    console.log("health OK");

    const { Client } = await import("pg");
    const dbq = async (sql, params) => {
      const client = new Client({ connectionString: process.env.DATABASE_URL });
      await client.connect();
      try { return await client.query(sql, params); } finally { await client.end(); }
    };
    // Idempotent: clear this test's rows from earlier runs.
    await dbq("DELETE FROM contact_messages WHERE sender_email = $1", [SENDER]);

    const valid = {
      senderName: "Contact Tester", senderEmail: SENDER, topic: "Issue with a listing",
      listingRef: "https://auction423.com/listing/123", message: "The photos on this listing will not load for me.",
    };

    // 1. Validation: each bad field is rejected with 400.
    const badEmail = await post("/api/submitContactMessage", { ...valid, senderEmail: "not-an-email" });
    eq(badEmail.status, 400, "invalid email rejected");
    const shortMsg = await post("/api/submitContactMessage", { ...valid, message: "too short" });
    eq(shortMsg.status, 400, "short message rejected");
    const badTopic = await post("/api/submitContactMessage", { ...valid, topic: "Not a topic" });
    eq(badTopic.status, 400, "invalid topic rejected");
    const longMsg = await post("/api/submitContactMessage", { ...valid, message: "x".repeat(2001) });
    eq(longMsg.status, 400, "over-long message rejected");
    const noName = await post("/api/submitContactMessage", { ...valid, senderName: "   " });
    eq(noName.status, 400, "blank name rejected");
    console.log("validation OK");

    // 2. A valid submit stores the row and returns ok (no SendGrid key
    //    in test, so the owner email is a silent no-op, not a failure).
    const sent = await post("/api/submitContactMessage", valid);
    eq(sent.status, 200, "submitContactMessage status");
    eq(sent.data.ok, true, "submitContactMessage ok");
    const rows = (await dbq("SELECT * FROM contact_messages WHERE sender_email = $1", [SENDER])).rows;
    eq(rows.length, 1, "one row stored");
    eq(rows[0].sender_name, "Contact Tester", "sender name stored");
    eq(rows[0].topic, "Issue with a listing", "topic stored");
    eq(rows[0].listing_ref, "https://auction423.com/listing/123", "listing ref stored");
    eq(rows[0].read_at, null, "read_at starts null");
    assert.ok(rows[0].created_at, "created_at set");
    const messageId = rows[0].id;
    console.log("submit + store OK, id:", messageId);

    // 3. Owner-only endpoints reject anonymous callers.
    const anonList = await post("/api/listContactMessages", {});
    eq(anonList.status, 403, "listContactMessages requires login");
    const anonMark = await post("/api/markContactMessageRead", { id: messageId });
    eq(anonMark.status, 403, "markContactMessageRead requires login");
    console.log("owner gating OK");

    // 4. Owner setup/login (falls back to login when another test run
    //    already created the owner), then save owner contact info.
    let ownerCookie = null;
    const setup = await post("/api/owner/setup", { email: "owner@example.com", password: "test-password-123" });
    if (setup.status === 200) {
      ownerCookie = setup.cookie;
    } else {
      const login = await post("/api/owner/login", { email: "owner@example.com", password: "test-password-123" });
      eq(login.status, 200, "owner login");
      ownerCookie = login.cookie;
    }
    const saved = await post("/api/saveOwnerContact", { ownerName: "Test Owner", ownerPhone: "4235550100", ownerEmail: "owner-contact-test@example.com" }, ownerCookie);
    eq(saved.status, 200, "saveOwnerContact status");

    // 5. The public contact fields are visible without logging in
    //    (the Contact page's "Prefer to reach us directly?" section),
    //    while isOwner stays false for anonymous callers.
    const pub = await post("/api/getOwnerContact", {});
    eq(pub.status, 200, "getOwnerContact status");
    eq(pub.data.ownerName, "Test Owner", "public owner name");
    eq(pub.data.ownerPhone, "4235550100", "public owner phone");
    eq(pub.data.ownerEmail, "owner-contact-test@example.com", "public owner email");
    eq(pub.data.isSet, true, "public isSet");
    eq(pub.data.isOwner, false, "anonymous isOwner false");
    console.log("public owner contact OK");

    // 6. A second submit (now with an owner email set) still returns
    //    ok, and the owner list shows newest first.
    const sent2 = await post("/api/submitContactMessage", { ...valid, topic: "Payment or invoice", message: "Second message — my invoice link expired." });
    eq(sent2.status, 200, "second submit ok");
    const listed = await post("/api/listContactMessages", {}, ownerCookie);
    eq(listed.status, 200, "listContactMessages status");
    const mine = listed.data.messages.filter((m) => m.senderEmail === SENDER);
    eq(mine.length, 2, "two test messages listed");
    eq(mine[0].topic, "Payment or invoice", "newest first");
    eq(mine[1].topic, "Issue with a listing", "older second");
    eq(mine[0].readAt, null, "unread at first");
    console.log("owner list OK");

    // 7. Mark-as-read stamps read_at; the list reflects it.
    const marked = await post("/api/markContactMessageRead", { id: mine[0].id }, ownerCookie);
    eq(marked.status, 200, "markContactMessageRead status");
    eq(marked.data.ok, true, "markContactMessageRead ok");
    const after = (await dbq("SELECT read_at FROM contact_messages WHERE id = $1", [mine[0].id])).rows[0];
    assert.ok(after.read_at, "read_at stamped in DB");
    const relisted = await post("/api/listContactMessages", {}, ownerCookie);
    const again = relisted.data.messages.find((m) => m.id === mine[0].id);
    assert.ok(again.readAt, "readAt visible in list");
    console.log("mark-as-read OK");

    // Clean up this test's rows.
    await dbq("DELETE FROM contact_messages WHERE sender_email = $1", [SENDER]);

    console.log("\nCONTACT TEST PASSED");
  } finally {
    server?.kill();
  }
}

main().catch((err) => {
  console.error("CONTACT TEST FAILED:", err);
  server?.kill();
  process.exit(1);
});
