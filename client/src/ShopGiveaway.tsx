import { useEffect, useState } from "react";

// ---------------------------------------------------------------------------
// Faith Line shop + giveaway.
//
// LIVE Dec 28, 2026 per Charles: $500 cash, entries Jan 1-30, 2027,
// drawing Jan 31, 2027. Entry methods: apparel 1 entry/$1, post a car
// 50 entries, buy a car 50 entries, free mail-in 1 entry/card.
// ---------------------------------------------------------------------------

export const PRINTIFY_STORE_URL = "https://auction423-faith-line.printify.me/";

export const GIVEAWAY = {
  live: true,
  prize: "$500 cash",
  startDate: "December 28, 2026",
  endDate: "January 26, 2027",
  drawingDate: "January 27, 2027",
  windowDays: 30,
  sponsor: "Cash 4 Cars C&B",
  mailInAddress: ["Cash 4 Cars C&B", "1565 Main St", "Palmer, TN 37365"],
};

const SHIRTS = [
  { slug: "redeemed", name: "Redeemed", verse: "Psalm 107:2" },
  { slug: "bought-with-a-price", name: "Bought With a Price", verse: "1 Corinthians 6:20" },
  { slug: "beauty-for-ashes", name: "Beauty for Ashes", verse: "Isaiah 61:3" },
  { slug: "second-chances", name: "Second Chances", verse: "Lamentations 3:22-23" },
  { slug: "going-once-saved", name: "Going Once... Saved", verse: "Ephesians 2:8-9" },
  { slug: "old-has-passed-away", name: "The Old Has Passed Away", verse: "2 Corinthians 5:17" },
  { slug: "chains-are-broken", name: "Chains Are Broken", verse: "Psalm 107:14" },
  { slug: "pit-to-palace", name: "From the Pit to the Palace", verse: "Genesis 50:20" },
] as const;

const SHIRT_PRICE = "$29.99";

// ---------------------------------------------------------------------------
// Live entry counter + odds. Polls GET /api/giveaway/stats every 60s.
// Any fetch failure hides the counter (returns null) — the page and
// banner must never break because stats are unavailable.
// ---------------------------------------------------------------------------

type GiveawayStats = {
  totalEntries: number;
  breakdown: { apparel: number; postCar: number; buyCar: number; mailIn: number };
  updatedAt: string;
};

function useGiveawayStats(): GiveawayStats | null {
  const [stats, setStats] = useState<GiveawayStats | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/giveaway/stats");
        if (!res.ok) return;
        const data = await res.json();
        if (alive && typeof data?.totalEntries === "number") setStats(data);
      } catch { /* counter just stays hidden */ }
    };
    load();
    const t = window.setInterval(load, 60_000);
    return () => { alive = false; window.clearInterval(t); };
  }, []);
  return stats;
}

// "1 in N" for adding `myEntries` to the current pool.
function oneIn(total: number, myEntries: number): number {
  return Math.max(1, Math.round((total + myEntries) / myEntries));
}

function OddsPanel() {
  const stats = useGiveawayStats();
  if (!stats) return null;
  const total = stats.totalEntries;
  const b = stats.breakdown;
  return (
    <section
      className="mt-6 rounded-2xl border-2 border-[var(--accent-strong)] bg-[var(--surface)] p-5 text-center"
      aria-label="Live entries and your odds"
    >
      <p className="text-[11px] uppercase tracking-[0.25em] text-[var(--accent)] font-semibold">
        Live count
      </p>
      <p className="font-display text-5xl sm:text-6xl font-bold uppercase leading-none mt-1">
        {total.toLocaleString()} {total === 1 ? "entry" : "entries"} so far
      </p>
      <p className="text-sm text-[var(--dim)] mt-2">
        Apparel {b.apparel.toLocaleString()} · Cars posted {b.postCar.toLocaleString()} ·
        Cars bought {b.buyCar.toLocaleString()} · Mail-in {b.mailIn.toLocaleString()}
      </p>
      {total === 0 ? (
        <p className="mt-4 text-base font-semibold">
          Be the first entry — right now a shirt would hold 100% of the entries.
        </p>
      ) : (
        <div className="mt-4 space-y-1 text-base">
          <p>👕 Buy a shirt (29 entries) → about <strong>1 in {oneIn(total, 29).toLocaleString()}</strong> right now</p>
          <p>🚗 Post or buy a car (50 entries) → about <strong>1 in {oneIn(total, 50).toLocaleString()}</strong> right now</p>
        </div>
      )}
      <p className="text-xs text-[var(--dim)] mt-3">
        Odds based on entries so far and change as more people enter. No purchase necessary.
      </p>
    </section>
  );
}

// Dismissible promo banner under the header, linking to the shop.
export function PromoBanner({ onShop, onGiveaway }: { onShop: () => void; onGiveaway: () => void }) {
  const [dismissed, setDismissed] = useState(() => {
    try { return window.localStorage.getItem("faith-line-giveaway-live-banner-dismissed") === "1"; } catch { return false; }
  });
  const stats = useGiveawayStats();
  if (dismissed) return null;
  return (
    <div className="bg-[var(--accent-strong)] text-black">
      <div className="max-w-6xl mx-auto px-4 py-2 flex items-center justify-center gap-3 text-center">
        <p className="text-sm sm:text-base font-semibold">
          {stats
            ? `$500 giveaway Dec 28–Jan 26 — only ${stats.totalEntries.toLocaleString()} ${stats.totalEntries === 1 ? "entry" : "entries"} so far, odds are wide open! `
            : "$500 giveaway Dec 28–Jan 26 — earn entries buying Faith Line tees, posting a car, or buying a car. "}
          <button type="button" onClick={onShop} className="underline underline-offset-4 font-bold" aria-label="Shop the Faith Line">Shop the Faith Line</button>
          {" · "}
          <button type="button" onClick={onGiveaway} className="underline underline-offset-4 font-bold" aria-label="See the giveaway">Giveaway details</button>
        </p>
        <button
          type="button"
          aria-label="Dismiss this banner"
          className="shrink-0 text-xl leading-none px-1"
          onClick={() => {
            setDismissed(true);
            try { window.localStorage.setItem("faith-line-giveaway-live-banner-dismissed", "1"); } catch { /* private mode */ }
          }}
        >
          ×
        </button>
      </div>
    </div>
  );
}

export function ShopView({ onGiveaway }: { onGiveaway: () => void }) {
  return (
    <div>
      <h1 className="font-display text-4xl sm:text-5xl font-bold uppercase leading-none">Faith Line Shop</h1>
      <img
        src="/faith-line/charles-brandi.jpg"
        alt="Charles and Brandi Morton wearing Faith Line shirts — Redeemed and Beauty for Ashes"
        className="mt-4 w-full max-w-3xl rounded-2xl border border-[var(--border)] object-cover"
      />
      <p className="text-[var(--dim)] mt-2 max-w-2xl">
        Our family and company are Christ centered, and these shirts carry the testimony:
        redeemed, bought with a price, beauty for ashes. Every design is printed on a black
        unisex tee, sizes XS–5XL, {SHIRT_PRICE} each. Checkout happens at our print partner's
        store — tap any shirt to see it there.
      </p>
      <p className="mt-3 max-w-2xl rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm">
        <strong>$500 giveaway, December 28, 2026–January 26, 2027:</strong> every $1 spent on merchandise
        earns one entry. You can also earn 50 entries for posting a car for sale and 50
        entries for buying a car on AuctionFloor — and there's always a free mail-in way
        to enter.{" "}
        <button type="button" onClick={onGiveaway} className="font-semibold underline underline-offset-4" aria-label="See giveaway details">See the giveaway</button>
      </p>
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-6">
        {SHIRTS.map((s) => (
          <a
            key={s.slug}
            href={PRINTIFY_STORE_URL}
            target="_blank"
            rel="noreferrer"
            className="block rounded-2xl overflow-hidden border border-[var(--border)] bg-[#141414] text-[#f4f1ea]"
            aria-label={`${s.name} (${s.verse}) — ${SHIRT_PRICE} at the Faith Line store`}
          >
            <img
              src={`/faith-line/${s.slug}.png`}
              alt={`${s.name} — ${s.verse}`}
              className="w-full aspect-[5/6] object-contain p-4"
              loading="lazy"
            />
            <span className="block px-4 pb-4">
              <span className="block font-display text-2xl font-bold uppercase leading-tight">{s.name}</span>
              <span className="block text-sm text-[#c9a227]">{s.verse}</span>
              <span className="mt-2 flex items-center justify-between">
                <span className="font-display text-2xl font-bold">{SHIRT_PRICE}</span>
                <span className="px-3 py-1.5 rounded-lg bg-[var(--accent-strong)] text-black font-display text-lg font-bold uppercase">Shop</span>
              </span>
            </span>
          </a>
        ))}
      </div>
      <p className="text-sm text-[var(--dim)] mt-6 max-w-2xl">
        Shirts are printed to order and shipped by our print partner; shipping is calculated
        at checkout. During the giveaway (December 28, 2026–January 26, 2027), every dollar spent on
        merchandise earns one entry — and there's always a free way to enter, posted on the{" "}
        <button type="button" onClick={onGiveaway} className="font-semibold underline underline-offset-4" aria-label="See giveaway details">giveaway page</button>.
      </p>
    </div>
  );
}

export function GiveawayView({ onShop }: { onShop: () => void }) {
  const datesLine = `Entries open ${GIVEAWAY.startDate} and close at 11:59 p.m. Eastern on ${GIVEAWAY.endDate}. The drawing is ${GIVEAWAY.drawingDate}.`;
  return (
    <div className="max-w-3xl">
      <p className="text-[11px] uppercase tracking-[0.25em] text-[var(--accent)] font-semibold">
        Giveaway — December 28, 2026–January 26, 2027
      </p>
      <h1 className="font-display text-4xl sm:text-5xl font-bold uppercase leading-none mt-1">
        Win {GIVEAWAY.prize}
      </h1>
      <p className="text-[var(--dim)] mt-2">
        To celebrate the Faith Line launch, we're giving away {GIVEAWAY.prize}. {datesLine}{" "}
        Earn entries four ways below — every entry has the same chance, and no purchase is
        necessary to enter or win.
      </p>

      <OddsPanel />

      <div className="grid sm:grid-cols-2 gap-4 mt-6">
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5" aria-label="Enter by buying apparel">
          <h2 className="font-display text-2xl font-bold uppercase">Buy apparel — 1 entry per $1</h2>
          <p className="text-sm mt-2">
            Every <strong>$1 spent on merchandise</strong> in the{" "}
            <button type="button" onClick={onShop} className="font-semibold underline underline-offset-4" aria-label="Shop the Faith Line">Faith Line shop</button>{" "}
            during the entry period earns <strong>one entry</strong> — a {SHIRT_PRICE} shirt
            earns 29 entries. Entries are tallied from completed orders; taxes and shipping
            don't earn entries, and refunded orders lose theirs.
          </p>
        </section>
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5" aria-label="Enter by posting a car">
          <h2 className="font-display text-2xl font-bold uppercase">Post a car — 50 entries</h2>
          <p className="text-sm mt-2">
            Post a vehicle for sale on <strong>auction423.com</strong> during the entry
            period and earn <strong>50 entries</strong> when your listing goes live — one
            award per vehicle. Entries are removed if the listing is deleted or withdrawn
            before the drawing, and relisting the same vehicle doesn't earn entries again.
          </p>
        </section>
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5" aria-label="Enter by buying a car">
          <h2 className="font-display text-2xl font-bold uppercase">Buy a car — 50 entries</h2>
          <p className="text-sm mt-2">
            Complete a vehicle purchase on <strong>auction423.com</strong> during the entry
            period and earn <strong>50 entries</strong> per vehicle bought. The sale must be
            completed and paid — a winning bid alone doesn't count — and reversed or
            refunded sales lose their entries.
          </p>
        </section>
        <section className="rounded-2xl border-2 border-[var(--accent-strong)] bg-[var(--surface)] p-5" aria-label="Enter free by mail">
          <h2 className="font-display text-2xl font-bold uppercase">Enter free by mail</h2>
          <p className="text-sm mt-2">
            No purchase necessary. Hand-print your name, mailing address, phone number, and
            email (if you have one) on a plain index card and mail it to:
          </p>
          <address className="not-italic text-sm font-semibold mt-2">
            {GIVEAWAY.mailInAddress.map((line) => <span key={line} className="block">{line}</span>)}
          </address>
          <p className="text-sm mt-2">
            Each properly completed card earns <strong>one entry</strong>, with the same chance
            per entry as any other entry. One card per envelope; mail as many envelopes as you
            like. Cards must be <strong>received by January 26, 2027</strong> to be in the
            January 27 drawing — mail early.
          </p>
        </section>
      </div>

      <section className="mt-8" aria-label="Official rules">
        <h2 className="font-display text-3xl font-bold uppercase">Official rules</h2>
        <ol className="list-decimal pl-5 mt-3 space-y-2 text-sm leading-relaxed">
          <li><strong>Sponsor.</strong> This giveaway is sponsored by {GIVEAWAY.sponsor}, {GIVEAWAY.mailInAddress.slice(1).join(", ")}.</li>
          <li><strong>Eligibility.</strong> Open to legal residents of the United States who are 18 years of age or older at the time of entry. Void where prohibited by law. Employees of the sponsor and their immediate family members are not eligible.</li>
          <li><strong>Entry period.</strong> {datesLine} Entries submitted before the period opens or after it closes do not count.</li>
          <li><strong>How to enter.</strong> (a) <em>Apparel entry:</em> during the entry period, each whole dollar spent on merchandise (before tax and shipping) in the Faith Line shop earns one entry, tallied from completed orders; refunded orders lose their entries. (b) <em>Post-a-car entry:</em> each vehicle listing posted live on auction423.com during the entry period earns 50 entries, one award per vehicle; entries are removed if the listing is deleted or withdrawn before the drawing, and duplicate or relisted vehicles do not earn entries again. (c) <em>Buy-a-car entry:</em> each vehicle purchase completed and paid for on auction423.com during the entry period earns 50 entries; a winning bid without a completed, paid sale does not count, and reversed or refunded sales lose their entries. (d) <em>Free mail-in entry:</em> hand-print your name, mailing address, phone number, and email (if any) on a plain index card and mail it to the sponsor address above; each properly completed card earns one entry, one card per envelope, and cards must be received by January 26, 2027. All entries have the same chance per entry, however earned. No purchase is necessary to enter or win.</li>
          <li><strong>Prize.</strong> One winner receives {GIVEAWAY.prize}. The prize is not transferable and no substitution will be made except at the sponsor's discretion. The winner is responsible for any taxes on the prize.</li>
          <li><strong>Winner selection.</strong> One winner will be drawn at random from all eligible entries on {GIVEAWAY.drawingDate}. Odds of winning depend on the number of entries received. The winner will be notified by phone or email; if the winner cannot be reached within 7 days, an alternate winner may be drawn.</li>
          <li><strong>General.</strong> By entering, entrants agree to these rules and to the sponsor's decisions, which are final. The sponsor may cancel or modify the giveaway if fraud, technical problems, or other causes beyond its control corrupt its integrity. This giveaway is not sponsored, endorsed, or administered by, or associated with, Facebook, Printify, or Stripe.</li>
        </ol>
      </section>
    </div>
  );
}
