import { useState } from "react";

// ---------------------------------------------------------------------------
// Faith Line shop + giveaway.
//
// Charles edits GIVEAWAY below to launch: set `live: true` and fill in the
// start/end dates (display strings). Until then both pages honestly say
// "coming soon" and no entries are promised — store checkout is still
// being verified and the giveaway window hasn't been announced.
// ---------------------------------------------------------------------------

export const PRINTIFY_STORE_URL = "https://auction423-faith-line.printify.me/";

export const GIVEAWAY = {
  live: false,
  prize: "$500 cash",
  // e.g. "January 15, 2027" — shown on the giveaway page when live.
  startDate: "",
  endDate: "",
  windowDays: 30,
  sponsor: "Cash 4 Cars C&B",
  mailInAddress: ["Cash 4 Cars C&B", "100 Clendenon Rd", "Spencer, TN 38585"],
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

// Dismissible promo banner under the header, linking to the shop.
export function PromoBanner({ onShop, onGiveaway }: { onShop: () => void; onGiveaway: () => void }) {
  const [dismissed, setDismissed] = useState(() => {
    try { return window.localStorage.getItem("faith-line-banner-dismissed") === "1"; } catch { return false; }
  });
  if (dismissed) return null;
  return (
    <div className="bg-[var(--accent-strong)] text-black">
      <div className="max-w-6xl mx-auto px-4 py-2 flex items-center justify-center gap-3 text-center">
        <p className="text-sm sm:text-base font-semibold">
          The Faith Line is here — eight testimony tees, {SHIRT_PRICE} each.{" "}
          <button type="button" onClick={onShop} className="underline underline-offset-4 font-bold" aria-label="Shop the Faith Line">Shop the Faith Line</button>
          {" · "}
          <button type="button" onClick={onGiveaway} className="underline underline-offset-4 font-bold" aria-label="See the giveaway">$500 giveaway coming soon</button>
        </p>
        <button
          type="button"
          aria-label="Dismiss this banner"
          className="shrink-0 text-xl leading-none px-1"
          onClick={() => {
            setDismissed(true);
            try { window.localStorage.setItem("faith-line-banner-dismissed", "1"); } catch { /* private mode */ }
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
      <p className="text-[var(--dim)] mt-2 max-w-2xl">
        Our family and company are Christ centered, and these shirts carry the testimony:
        redeemed, bought with a price, beauty for ashes. Every design is printed on a black
        unisex tee, sizes XS–5XL, {SHIRT_PRICE} each. Checkout happens at our print partner's
        store — tap any shirt to see it there.
      </p>
      {!GIVEAWAY.live && (
        <p className="mt-3 max-w-2xl rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm">
          <strong>Opening soon:</strong> the store is built and the shirts are listed, and we're
          finishing checkout setup now. The {GIVEAWAY.prize} giveaway — one entry for every
          dollar spent — starts when the giveaway window is announced, so entries aren't live
          just yet.{" "}
          <button type="button" onClick={onGiveaway} className="font-semibold underline underline-offset-4" aria-label="See giveaway details">See the giveaway</button>
        </p>
      )}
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
        at checkout. When the giveaway is live, every dollar spent on merchandise earns one
        entry — and there's always a free way to enter, posted on the{" "}
        <button type="button" onClick={onGiveaway} className="font-semibold underline underline-offset-4" aria-label="See giveaway details">giveaway page</button>.
      </p>
    </div>
  );
}

export function GiveawayView({ onShop }: { onShop: () => void }) {
  const datesLine = GIVEAWAY.live && GIVEAWAY.startDate && GIVEAWAY.endDate
    ? `Entries open ${GIVEAWAY.startDate} and close ${GIVEAWAY.endDate}.`
    : `The ${GIVEAWAY.windowDays}-day entry window will be announced here soon — entries are not open yet.`;
  return (
    <div className="max-w-3xl">
      <p className="text-[11px] uppercase tracking-[0.25em] text-[var(--accent)] font-semibold">
        {GIVEAWAY.live ? "Giveaway" : "Giveaway — coming soon"}
      </p>
      <h1 className="font-display text-4xl sm:text-5xl font-bold uppercase leading-none mt-1">
        Win {GIVEAWAY.prize}
      </h1>
      <p className="text-[var(--dim)] mt-2">
        To celebrate the Faith Line launch, we're giving away {GIVEAWAY.prize}. {datesLine}{" "}
        No purchase is necessary to enter or win.
      </p>

      <div className="grid sm:grid-cols-2 gap-4 mt-6">
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5" aria-label="Enter with a purchase">
          <h2 className="font-display text-2xl font-bold uppercase">Enter with a purchase</h2>
          <p className="text-sm mt-2">
            When the giveaway is live, every <strong>$1 spent on merchandise</strong> in the{" "}
            <button type="button" onClick={onShop} className="font-semibold underline underline-offset-4" aria-label="Shop the Faith Line">Faith Line shop</button>{" "}
            earns <strong>one entry</strong> — a {SHIRT_PRICE} shirt earns 29 entries. Entries
            are tallied from completed orders during the entry window; taxes and shipping
            don't earn entries, and refunded orders lose theirs.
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
            per entry as a paid entry. One card per envelope; mail as many envelopes as you
            like. Cards must be postmarked during the entry window and received within 7 days
            after it closes.
          </p>
        </section>
      </div>

      <section className="mt-8" aria-label="Official rules">
        <h2 className="font-display text-3xl font-bold uppercase">Official rules</h2>
        <ol className="list-decimal pl-5 mt-3 space-y-2 text-sm leading-relaxed">
          <li><strong>Sponsor.</strong> This giveaway is sponsored by {GIVEAWAY.sponsor}, {GIVEAWAY.mailInAddress.slice(1).join(", ")}.</li>
          <li><strong>Eligibility.</strong> Open to legal residents of the United States who are 18 years of age or older at the time of entry. Void where prohibited by law. Employees of the sponsor and their immediate family members are not eligible.</li>
          <li><strong>Entry period.</strong> {datesLine} Entries submitted before the window opens or after it closes do not count.</li>
          <li><strong>How to enter.</strong> (a) <em>Purchase entry:</em> during the entry period, each whole dollar spent on merchandise (before tax and shipping) in the Faith Line shop earns one entry, tallied automatically from completed orders. (b) <em>Free mail-in entry:</em> hand-print your name, mailing address, phone number, and email (if any) on a plain index card and mail it to the sponsor address above; each properly completed card earns one entry, one card per envelope, postmarked during the entry period and received within 7 days after it closes. Free entries have the same chance per entry as purchase entries. No purchase is necessary to enter or win.</li>
          <li><strong>Prize.</strong> One winner receives {GIVEAWAY.prize}. The prize is not transferable and no substitution will be made except at the sponsor's discretion. The winner is responsible for any taxes on the prize.</li>
          <li><strong>Winner selection.</strong> One winner will be drawn at random from all eligible entries within 7 days after the entry period closes. Odds of winning depend on the number of entries received. The winner will be notified by phone or email; if the winner cannot be reached within 7 days, an alternate winner may be drawn.</li>
          <li><strong>General.</strong> By entering, entrants agree to these rules and to the sponsor's decisions, which are final. The sponsor may cancel or modify the giveaway if fraud, technical problems, or other causes beyond its control corrupt its integrity. This giveaway is not sponsored, endorsed, or administered by, or associated with, Facebook, Printify, or Stripe.</li>
        </ol>
      </section>
    </div>
  );
}
