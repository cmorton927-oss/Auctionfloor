import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fileToBase64 } from "./fileToBase64";
import { api, type ApiResponse } from "./api";
import { PromoBanner, ShopView, GiveawayView } from "./ShopGiveaway";

type Listing = ApiResponse<typeof api, "listAuctions">["listings"][number];
type Detail = ApiResponse<typeof api, "getAuction">;
type Message = ApiResponse<typeof api, "listMyMessages">["messages"][number];

const CONDITIONS = ["Runs & drives", "Runs, needs work", "Not running", "Parts / salvage"] as const;
const TITLES = ["Clean title", "Rebuilt / salvage title", "No title — bill of sale", "Lien / other"] as const;
// Marketplace (non-car) side: categories are the browse filter and a
// required field on the listing form; these conditions replace the car ones.
const MARKETPLACE_CATEGORIES = ["Auto Parts", "Tools & Equipment", "Electronics", "Home & Garden", "Sporting Goods", "Collectibles", "Other"] as const;
const ITEM_CONDITIONS = ["New", "Like New", "Good", "Fair", "For Parts"] as const;

// Listing types: auction (bidding + clock), fixed (one set price, buyer
// clicks Buy It Now), trade (no cash price — buyers propose trades).
// Steals & Deals shows any live auction or fixed-price car priced at or
// under this amount. (Charles to confirm the "steal" line.)
const STEALS_MAX_PRICE = 1000;

// "Contact us" form topics — mirrored in server/api.js (CONTACT_TOPICS).
const CONTACT_TOPICS = ["Issue with a listing", "Payment or invoice", "Pickup or delivery", "My account or bidding", "Something else"] as const;

function money(n: number) { return "$" + n.toLocaleString(); }

// Per-listing pages: every listing has a real URL (/listing/:id) that
// can be shared and indexed. The app has no router — this is a small
// history-API approach: opening a listing pushes its URL, the browser
// back button pops back, and a direct load of /listing/:id opens that
// listing's detail view.
function listingIdFromPath(pathname: string): number | null {
  const m = pathname.match(/^\/listing\/(\d+)\/?$/);
  if (!m) return null;
  const id = Number(m[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
type SectionView = { kind: "floor" } | { kind: "forsale" } | { kind: "steals" } | { kind: "trades" };
type AppView = SectionView | { kind: "detail"; id: number } | { kind: "sell" } | { kind: "messages" } | { kind: "mybids" } | { kind: "contact" } | { kind: "shop" } | { kind: "giveaway" };
type Side = "car" | "marketplace";
// Section pages have real URLs, like /listing/:id — shareable and
// loadable directly. Everything else lives at "/". Marketplace sections
// live under /marketplace (Steals & Deals is cars-only, so
// /marketplace/steals-and-deals falls through to the marketplace floor).
function sideFromPath(pathname: string): Side {
  return pathname.startsWith("/marketplace") ? "marketplace" : "car";
}
function viewFromPath(pathname: string): AppView {
  const id = listingIdFromPath(pathname);
  if (id) return { kind: "detail", id };
  const mp = pathname.startsWith("/marketplace");
  const rest = mp ? pathname.slice("/marketplace".length) : pathname;
  if (rest === "/for-sale") return { kind: "forsale" };
  if (rest === "/steals-and-deals" && !mp) return { kind: "steals" };
  if (rest === "/trades-only") return { kind: "trades" };
  if (rest === "/contact") return { kind: "contact" };
  if (!mp && rest === "/shop") return { kind: "shop" };
  if (!mp && rest === "/giveaway") return { kind: "giveaway" };
  return { kind: "floor" };
}
function pathForView(view: AppView, side: Side): string {
  const prefix = side === "marketplace" ? "/marketplace" : "";
  if (view.kind === "detail") return `/listing/${view.id}`;
  if (view.kind === "forsale") return `${prefix}/for-sale`;
  if (view.kind === "steals") return "/steals-and-deals";
  if (view.kind === "trades") return `${prefix}/trades-only`;
  if (view.kind === "contact") return `${prefix}/contact`;
  if (view.kind === "shop") return "/shop";
  if (view.kind === "giveaway") return "/giveaway";
  if (view.kind === "floor") return prefix || "/";
  return "/";
}
function listingUrl(id: number) {
  return `${window.location.origin}/listing/${id}`;
}

// The display name for a listing on either side: cars are "year make
// model [trim]", marketplace items are their title.
function listingName(l: { side?: string | null; itemTitle?: string | null; year?: number | null; make?: string | null; model?: string | null; trim?: string | null }) {
  if (l.side === "marketplace") return l.itemTitle || "Marketplace item";
  return `${l.year} ${l.make} ${l.model}${l.trim ? ` ${l.trim}` : ""}`;
}

// Marketplace fees: selling is FREE for the seller; the buyer pays a
// flat 2.5% of the winning bid (no $1 minimum), plus an administrative
// fee of 2.9% of the subtotal (bid + buyer fee) plus $0.30.
// Car fees (unchanged): buyer pays 5% under $5,000 and 2.5% at $5,000
// or more, with a $1 minimum, plus the same administrative fee.
function buyerFeeFor(amount: number, side: Side = "car") {
  if (side === "marketplace") return Math.round(amount * 0.025);
  return Math.max(1, Math.round(amount < 5000 ? amount * 0.05 : amount * 0.025));
}
function buyerFeeRate(amount: number, side: Side = "car") {
  if (side === "marketplace") return "2.5%";
  return amount < 5000 ? "5%" : "2.5%";
}
function adminFeeCentsFor(subtotalDollars: number) { return Math.round(subtotalDollars * 100 * 0.029) + 30; }
function moneyCents(cents: number) { return "$" + (cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  return now;
}

function countdown(endsAt: string, now: number) {
  const ms = new Date(endsAt).getTime() - now;
  if (ms <= 0) return { label: "Ended", urgent: false, ended: true };
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const label = d > 0 ? `${d}d ${h}h ${m}m` : h > 0 ? `${h}h ${m}m ${String(sec).padStart(2, "0")}s` : `${m}m ${String(sec).padStart(2, "0")}s`;
  return { label, urgent: ms < 3600 * 1000, ended: false };
}

function CarVisual({ listing, large }: { listing: Listing; large?: boolean }) {
  const isMarketplace = listing.side === "marketplace";
  if (listing.imageUrl) {
    return <img src={listing.imageUrl} alt={listingName(listing)} className={`w-full object-contain bg-[#1c1d20] ${large ? "h-64 sm:h-80" : "h-44"}`} loading="lazy" />;
  }
  return (
    <div className={`w-full ${large ? "h-64 sm:h-80" : "h-44"} flex flex-col items-center justify-center bg-[#1c1d20] text-[#f4f1ea] relative overflow-hidden`} aria-hidden="true">
      <div className="absolute inset-x-0 bottom-0 h-1.5 bg-[var(--accent-strong)]" />
      {isMarketplace ? (
        <>
          <span className="font-display text-2xl uppercase tracking-[0.2em] mt-1 px-4 text-center">{listing.itemTitle}</span>
          <span className="text-xs uppercase tracking-widest text-[#a39d90] mt-2">{listing.category} · {listing.location}</span>
        </>
      ) : (
        <>
          <span className="font-display font-700 text-6xl font-bold tracking-wide opacity-90">{listing.year}</span>
          <span className="font-display text-2xl uppercase tracking-[0.2em] mt-1">{listing.make} {listing.model}</span>
          <span className="text-xs uppercase tracking-widest text-[#a39d90] mt-2">{listing.location}</span>
        </>
      )}
    </div>
  );
}

function CarGallery({ listing }: { listing: Listing }) {
  const photos: string[] = listing.photos?.length ? listing.photos : (listing.imageUrl ? [listing.imageUrl] : []);
  const [selected, setSelected] = useState(0);
  const current = photos[Math.min(selected, photos.length - 1)];
  if (!current) {
    return (
      <div className="w-full h-64 sm:h-80 flex flex-col items-center justify-center bg-[#1c1d20] text-[#f4f1ea] relative overflow-hidden" aria-hidden="true">
        <div className="absolute inset-x-0 bottom-0 h-1.5 bg-[var(--accent-strong)]" />
        {listing.side === "marketplace" ? (
          <>
            <span className="font-display text-2xl uppercase tracking-[0.2em] mt-1 px-4 text-center">{listing.itemTitle}</span>
            <span className="text-xs uppercase tracking-widest text-[#a39d90] mt-2">{listing.category} · {listing.location}</span>
          </>
        ) : (
          <>
            <span className="font-display font-700 text-6xl font-bold tracking-wide opacity-90">{listing.year}</span>
            <span className="font-display text-2xl uppercase tracking-[0.2em] mt-1">{listing.make} {listing.model}</span>
            <span className="text-xs uppercase tracking-widest text-[#a39d90] mt-2">{listing.location}</span>
          </>
        )}
      </div>
    );
  }
  return (
    <div>
      <img src={current} alt={`${listingName(listing)} — photo ${Math.min(selected, photos.length - 1) + 1} of ${photos.length}`} className="w-full object-contain bg-[#1c1d20] h-64 sm:h-80" />
      {photos.length > 1 && (
        <div className="flex gap-2 p-3 overflow-x-auto" role="group" aria-label="More photos of this vehicle">
          {photos.map((src, i) => (
            <button key={src} type="button" onClick={() => setSelected(i)} aria-label={`View photo ${i + 1} of ${photos.length}`} className={`shrink-0 rounded-lg overflow-hidden border-2 ${i === Math.min(selected, photos.length - 1) ? "border-[var(--accent-strong)]" : "border-transparent"}`}>
              <img src={src} alt="" className="h-16 w-24 object-cover" loading="lazy" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ListingCard({ listing, now, onOpen, onWatch }: { listing: Listing; now: number; onOpen: () => void; onWatch: () => void }) {
  const cd = countdown(listing.endsAt, now);
  // Server's isEnded wins: a visitor with a wrong device clock must never see
  // "Time left" next to a "View result" button.
  const ended = listing.isEnded || cd.ended;
  const sold = listing.sale?.status === "sold";
  const listingType = listing.listingType ?? "auction";
  const isMarketplace = listing.side === "marketplace";
  const price = listingType === "trade" ? null : (listing.currentBid ?? listing.startingPrice);
  return (
    <article className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden flex flex-col">
      <button type="button" onClick={onOpen} aria-label={`View ${listingName(listing)}`} className="text-left block w-full">
        <CarVisual listing={listing} />
      </button>
      <div className="p-4 flex flex-col gap-2 flex-1">
        <div className="flex items-start justify-between gap-2">
          <h3 className="font-display text-2xl font-semibold uppercase leading-none">{listingName(listing)}</h3>
          <button type="button" onClick={onWatch} aria-label={listing.isWatched ? `Remove ${listingName(listing)} from watchlist` : `Watch ${listingName(listing)}`} className={`shrink-0 px-2.5 py-1 rounded-full text-xs font-semibold border ${listing.isWatched ? "bg-[var(--accent-strong)] text-black border-transparent" : "border-[var(--border)] text-[var(--dim)]"}`}>
            {listing.isWatched ? "★ Watching" : "☆ Watch"}
          </button>
        </div>
        <p className="text-sm text-[var(--dim)]">{isMarketplace ? `${listing.category} · ${listing.condition} · ${listing.location}` : `${listing.mileage.toLocaleString()} mi · ${listing.condition} · ${listing.location}`}</p>
        <div className="mt-auto pt-2 flex items-end justify-between border-t border-[var(--border)]">
          <div>
            {listingType === "trade" ? (
              <>
                <p className="text-[11px] uppercase tracking-widest text-[var(--dim)]">Trade only</p>
                <p className="font-display text-2xl font-bold leading-tight">Wants: {listing.tradeFor || "a trade"}</p>
              </>
            ) : (
              <>
                <p className="text-[11px] uppercase tracking-widest text-[var(--dim)]">{listingType === "fixed" ? "Price" : listing.currentBid != null ? "Current bid" : "Starting bid"}</p>
                <p className="font-display text-3xl font-bold tabular leading-none">{money(price ?? 0)}</p>
                <p className="text-xs text-[var(--dim)] mt-1">{listingType === "fixed" ? "Fixed price · Buy it now" : `${listing.bidCount} bid${listing.bidCount === 1 ? "" : "s"}${listing.reservePrice != null ? (listing.reserveMet ? " · Reserve met" : " · Reserve not met") : " · No reserve"}`}</p>
                {listingType === "auction" && !listing.isEnded && listing.buyNowPrice != null && (listing.currentBid == null || listing.buyNowPrice > listing.currentBid) && <p className="text-xs font-semibold mt-1">Buy Now {money(listing.buyNowPrice)}</p>}
              </>
            )}
          </div>
          <div className={`text-right ${ended ? "text-[var(--dim)]" : cd.urgent ? "text-[var(--danger)]" : ""}`}>
            <p className="text-[11px] uppercase tracking-widest">{sold ? "Sold" : ended ? "Ended" : "Time left"}</p>
            <p className="font-display text-xl font-semibold tabular leading-none">{sold ? "Sold" : ended ? "Ended" : cd.label}</p>
          </div>
        </div>
        <button type="button" onClick={onOpen} className="mt-2 w-full py-2.5 rounded-xl bg-[var(--text)] text-[var(--bg)] font-semibold text-sm" aria-label={`${listingType === "trade" ? "Propose a trade for" : listingType === "fixed" ? "Buy" : "Bid on"} ${listingName(listing)}`}>
          {listing.isEnded ? "View result" : listingType === "trade" ? "View & propose a trade" : listingType === "fixed" ? "View & buy it now" : "View & bid"}
        </button>
      </div>
    </article>
  );
}

function AlertSignup({ side }: { side: Side }) {
  const [email, setEmail] = useState("");
  const [done, setDone] = useState(false);
  const [err, setErr] = useState("");
  const mut = useMutation({
    mutationFn: (e: string) => api.subscribeAlerts({ email: e }),
    onSuccess: () => { setDone(true); setErr(""); },
    onError: (e: Error) => setErr(e.message || "Couldn't sign you up — try again."),
  });
  if (done) return (
    <div className="mt-5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-5 py-4">
      <p className="font-display text-xl font-bold uppercase">You're on the list ✓</p>
      <p className="text-sm text-[var(--dim)] mt-1">We'll email you the moment a new {side === "marketplace" ? "item" : "car"} is added to AuctionFloor. Unsubscribe anytime from the link in any alert.</p>
    </div>
  );
  return (
    <form
      className="mt-5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-5 py-4"
      onSubmit={(e) => { e.preventDefault(); setErr(""); mut.mutate(email.trim()); }}
    >
      <p className="font-display text-xl font-bold uppercase">Never miss a new listing</p>
      <p className="text-sm text-[var(--dim)] mt-1">Get an email the moment {side === "marketplace" ? "an item" : "a car"} is added to AuctionFloor. No account, no spam — one email per new listing.</p>
      <div className="flex flex-col sm:flex-row gap-2 mt-3">
        <label htmlFor="alert-email" className="sr-only">Email address for new-listing alerts</label>
        <input id="alert-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@email.com" className="flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base" />
        <button type="submit" disabled={mut.isPending} className="px-6 py-2.5 rounded-xl bg-[var(--accent-strong)] text-black font-display text-lg font-bold uppercase disabled:opacity-60">
          {mut.isPending ? "Signing up…" : "Email me new listings"}
        </button>
      </div>
      {err && <p role="alert" className="text-sm text-[var(--danger)] mt-2">{err}</p>}
    </form>
  );
}

function DetailView({ id, now, onClose, onNotFound, onOpenListing, depositReturn, onListingSide }: { id: number; now: number; onClose: () => void; onNotFound?: () => void; onOpenListing?: (id: number) => void; depositReturn?: { sessionId: string } | { cancelled: true } | null; onListingSide?: (side: Side) => void }) {
  const queryClient = useQueryClient();
  const detail = useQuery({
    queryKey: ["auction", id],
    queryFn: () => api.getAuction({ id }),
    refetchInterval: 5000,
    // A missing listing (bad link, or removed since it was shared) fails
    // fast instead of retrying — the not-found effect below sends the
    // visitor to the floor with a notice. Other errors still retry.
    retry: (count, err) => (err instanceof Error && /not found/i.test(err.message) ? false : count < 2),
  });
  const [bidderName, setBidderName] = useState(() => localStorage.getItem("bidderName") ?? "");
  const [bidderPhone, setBidderPhone] = useState(() => localStorage.getItem("bidderPhone") ?? "");
  const [bidderEmail, setBidderEmail] = useState(() => localStorage.getItem("bidderEmail") ?? "");
  const [bidPrivate, setBidPrivate] = useState(false);
  const [amount, setAmount] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [verified, setVerified] = useState<boolean | null>(null);
  const [depositHandled, setDepositHandled] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);

  // A listing that doesn't exist sends the visitor back to the floor
  // with a notice, instead of a dead end. Other load failures keep the
  // error panel below.
  const notFoundReported = useRef(false);
  useEffect(() => {
    if (!detail.error || notFoundReported.current) return;
    if (/not found/i.test(detail.error instanceof Error ? detail.error.message : "")) {
      notFoundReported.current = true;
      onNotFound?.();
    }
  }, [detail.error, onNotFound]);

  async function copyLink() {
    const url = listingUrl(id);
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // Fallback for browsers without async clipboard access.
      const ta = document.createElement("textarea");
      ta.value = url;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setLinkCopied(true);
    window.setTimeout(() => setLinkCopied(false), 2000);
  }

  // Returning from the $10 deposit checkout: confirm it with the server
  // (which places the pending bid / Buy Now) and show the outcome.
  useEffect(() => {
    if (!depositReturn || depositHandled) return;
    setDepositHandled(true);
    if ("cancelled" in depositReturn) {
      setMsg({ kind: "err", text: "Deposit cancelled — your bid wasn't placed. You can try again anytime." });
      return;
    }
    setMsg({ kind: "ok", text: "Confirming your deposit…" });
    api.confirmDeposit({ sessionId: depositReturn.sessionId })
      .then((r) => {
        if (r.alreadyConfirmed) {
          setMsg({ kind: "ok", text: "Your card is already verified." });
        } else if (r.placed && r.kind === "buynow") {
          setMsg({ kind: "ok", text: `You bought it for ${money(r.amount ?? 0)}! Your invoice is on its way by email — pay it by card on Stripe. Your Messages access code is ${r.accessToken ?? "in your win message"}.` });
        } else if (r.placed) {
          setMsg({ kind: "ok", text: r.extended ? "You're the high bidder! Your card is verified for future bids too. Bid in the final minutes — clock extended to 2:00." : "You're the high bidder! Your card is verified for future bids too." });
          setAmount("");
        } else {
          setMsg({ kind: "err", text: r.reason ?? "Your card is verified, but the bid couldn't be placed — try again." });
        }
        setVerified(true);
        queryClient.invalidateQueries({ queryKey: ["auction", id] });
        queryClient.invalidateQueries({ queryKey: ["auctions"] });
      })
      .catch((e) => setMsg({ kind: "err", text: e instanceof Error ? e.message : "Couldn't confirm the deposit — try bidding again." }));
  }, [depositReturn, depositHandled, id, queryClient]);

  async function checkVerified(email: string) {
    const e = email.trim().toLowerCase();
    if (!e.includes("@")) { setVerified(null); return; }
    try { const r = await api.bidderStatus({ email: e }); setVerified(r.verified); } catch { setVerified(null); }
  }
  // If the email is already filled in (saved from last time), check it once.
  useEffect(() => { if (bidderEmail) void checkVerified(bidderEmail); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Tell the app which side this listing is on, so the header toggle
  // and the sell button match the listing being viewed (matters for
  // deep links straight to /listing/:id).
  const loadedSide = detail.data ? (detail.data as Detail).listing.side ?? "car" : null;
  useEffect(() => {
    if (loadedSide) onListingSide?.(loadedSide as Side);
  }, [loadedSide, onListingSide]);

  const bidMut = useMutation({
    mutationFn: () => api.placeBid({ listingId: id, bidderName: bidderName.trim(), bidderPhone: bidderPhone.trim(), bidderEmail: bidderEmail.trim(), bidderPrivate: bidPrivate, amount: Number(amount) }),
    onSuccess: (r) => {
      localStorage.setItem("bidderName", bidderName.trim());
      localStorage.setItem("bidderPhone", bidderPhone.trim());
      localStorage.setItem("bidderEmail", bidderEmail.trim());
      if (r.needsDeposit && r.checkoutUrl) {
        // First bid from this email: Stripe verifies the card with the
        // one-time $10 refundable deposit, then sends them back here.
        setMsg({ kind: "ok", text: "First bid — sending you to Stripe for the one-time $10 refundable deposit…" });
        window.location.href = r.checkoutUrl;
        return;
      }
      setMsg({ kind: "ok", text: r.extended ? "You're the high bidder! Bid in the final minutes — clock extended to 2:00." : "You're the high bidder!" });
      setAmount("");
      queryClient.invalidateQueries({ queryKey: ["auction", id] });
      queryClient.invalidateQueries({ queryKey: ["auctions"] });
    },
    onError: (e) => setMsg({ kind: "err", text: e instanceof Error ? e.message : "Bid failed — try a higher amount." }),
  });
  const watchMut = useMutation({
    mutationFn: () => api.toggleWatch({ listingId: id }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["auction", id] }); queryClient.invalidateQueries({ queryKey: ["auctions"] }); },
  });
  const [confirmBuyNow, setConfirmBuyNow] = useState(false);
  const buyNowMut = useMutation({
    mutationFn: () => api.buyNow({ listingId: id, buyerName: bidderName.trim(), buyerPhone: bidderPhone.trim(), buyerEmail: bidderEmail.trim(), bidderPrivate: bidPrivate }),
    onSuccess: (r) => {
      localStorage.setItem("bidderName", bidderName.trim());
      localStorage.setItem("bidderPhone", bidderPhone.trim());
      localStorage.setItem("bidderEmail", bidderEmail.trim());
      setConfirmBuyNow(false);
      if (r.needsDeposit && r.checkoutUrl) {
        setMsg({ kind: "ok", text: "First purchase — sending you to Stripe for the one-time $10 refundable deposit…" });
        window.location.href = r.checkoutUrl;
        return;
      }
      setMsg({ kind: "ok", text: `You bought it for ${money(r.amount ?? 0)}! Your invoice is on its way by email — pay it by card on Stripe. Your Messages access code is ${r.accessToken ?? "in your win message"}.` });
      queryClient.invalidateQueries({ queryKey: ["auction", id] });
      queryClient.invalidateQueries({ queryKey: ["auctions"] });
    },
    onError: (e) => { setConfirmBuyNow(false); setMsg({ kind: "err", text: e instanceof Error ? e.message : "Buy Now failed — try again or place a bid." }); },
  });
  // Trade proposal (trade-only listings): the buyer offers something in
  // trade. No deposit, no money — the seller gets the offer by email/text.
  const [tradeOffer, setTradeOffer] = useState("");
  const tradeMut = useMutation({
    mutationFn: () => api.proposeTrade({ listingId: id, proposerName: bidderName.trim(), proposerPhone: bidderPhone.trim(), proposerEmail: bidderEmail.trim(), offerText: tradeOffer.trim() }),
    onSuccess: () => {
      localStorage.setItem("bidderName", bidderName.trim());
      localStorage.setItem("bidderPhone", bidderPhone.trim());
      localStorage.setItem("bidderEmail", bidderEmail.trim());
      setTradeOffer("");
      setMsg({ kind: "ok", text: "Trade proposal sent — the seller has your name and contact info and will reach out if they're interested." });
    },
    onError: (e) => setMsg({ kind: "err", text: e instanceof Error ? e.message : "Couldn't send the trade proposal — try again." }),
  });
  const deleteMut = useMutation({
    mutationFn: () => api.deleteListing({ id }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["auctions"] }); onClose(); },
  });
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The owner can remove a single bid (test bid, or one placed before
  // verification existed). Only the owner sees the button.
  const ownerStatus = useQuery({ queryKey: ["ownerStatus"], queryFn: () => api.ownerStatus() });
  const [confirmRemoveBid, setConfirmRemoveBid] = useState<number | null>(null);
  const removeBidMut = useMutation({
    mutationFn: (bidId: number) => api.removeBid({ listingId: id, bidId }),
    onSuccess: () => { setConfirmRemoveBid(null); setMsg({ kind: "ok", text: "Bid removed." }); queryClient.invalidateQueries({ queryKey: ["auction", id] }); queryClient.invalidateQueries({ queryKey: ["auctions"] }); },
    onError: (e) => { setConfirmRemoveBid(null); setMsg({ kind: "err", text: e instanceof Error ? e.message : "Couldn't remove that bid." }); },
  });
  // Owner-only relist: an ended auction that didn't sell is copied into
  // a fresh listing with a new clock. Duration and prices are prefilled
  // from the original (when the form opens) and editable before
  // confirming. On success the new listing opens.
  const [showRelist, setShowRelist] = useState(false);
  const [relistDuration, setRelistDuration] = useState("168");
  const [relistStart, setRelistStart] = useState("");
  const [relistReserve, setRelistReserve] = useState("");
  const [relistBuyNow, setRelistBuyNow] = useState("");
  const relistMut = useMutation({
    mutationFn: () => api.relistListing({
      listingId: id,
      durationHours: Number(relistDuration),
      startingPrice: Number(relistStart),
      reservePrice: relistReserve ? Number(relistReserve) : 0,
      buyNowPrice: relistBuyNow ? Number(relistBuyNow) : 0,
    }),
    onSuccess: (r) => {
      setShowRelist(false);
      queryClient.invalidateQueries({ queryKey: ["auctions"] });
      if (onOpenListing) onOpenListing(r.id);
      else window.location.href = `/listing/${r.id}`;
    },
    onError: (e) => setMsg({ kind: "err", text: e instanceof Error ? e.message : "Couldn't relist — try again." }),
  });
  // Owner-only mark as sold: the car sold outside AuctionFloor (cash
  // sale). The price is optional — leave it blank and the listing just
  // shows Sold with no amount. Two taps to confirm, like Buy Now.
  const [showMarkSold, setShowMarkSold] = useState(false);
  const [soldPrice, setSoldPrice] = useState("");
  const [confirmMarkSold, setConfirmMarkSold] = useState(false);
  const markSoldMut = useMutation({
    mutationFn: () => api.markListingSold({ listingId: id, soldPrice: soldPrice ? Number(soldPrice) : undefined }),
    onSuccess: () => {
      setShowMarkSold(false);
      setConfirmMarkSold(false);
      setMsg({ kind: "ok", text: "Marked as sold — the listing now shows Sold and bidding is closed." });
      queryClient.invalidateQueries({ queryKey: ["auction", id] });
      queryClient.invalidateQueries({ queryKey: ["auctions"] });
    },
    onError: (e) => setMsg({ kind: "err", text: e instanceof Error ? e.message : "Couldn't mark it sold — try again." }),
  });

  if (detail.isPending) return <div className="p-6 text-center text-[var(--dim)]">Loading auction…</div>;
  if (detail.error || !detail.data) return <div className="p-6 text-center"><p className="text-[var(--danger)]">Couldn't load this auction.</p><button type="button" onClick={onClose} className="mt-3 underline">Back to auctions</button></div>;

  const { listing, bids } = detail.data as Detail;
  const listingType = listing.listingType ?? "auction";
  const side = (listing.side ?? "car") as Side;
  const itemWord = side === "marketplace" ? "item" : "car";
  const cd = countdown(listing.endsAt, now);
  // Server's isEnded wins (see ListingCard): a wrong device clock must never
  // show "Time left" on a listing the server already ended.
  const ended = listing.isEnded || cd.ended;
  const price = listing.currentBid ?? listing.startingPrice;
  const minBid = listing.currentBid != null ? listing.currentBid + 1 : listing.startingPrice;
  const suggested = listing.currentBid != null ? listing.currentBid + 100 : listing.startingPrice;
  // Owner-only "Mark as sold" box: shown on a live listing and on an
  // ended listing that didn't sell, never once the sale is recorded.
  // Rendered in both places but only one branch is on screen at a time.
  const alreadySold = listing.sale?.status === "sold";
  const markSoldBox = ownerStatus.data?.isOwner && !alreadySold ? (
    <div className="mt-4">
      {!showMarkSold ? (
        <button
          type="button"
          onClick={() => { setSoldPrice(""); setConfirmMarkSold(false); setMsg(null); setShowMarkSold(true); }}
          className="px-6 py-2.5 rounded-xl border-2 border-[var(--text)] font-display text-lg font-bold uppercase"
          aria-label={`Mark this ${itemWord} as sold`}
        >
          Mark as sold
        </button>
      ) : (
        <form className="bg-[var(--surface)] rounded-xl p-4" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!confirmMarkSold) { setConfirmMarkSold(true); return; } setMsg(null); markSoldMut.mutate(); }}>
          <p className="font-semibold">Sold outside AuctionFloor?</p>
          <p className="text-xs text-[var(--dim)] mt-1">For a cash sale or any sale that didn't go through the site. The listing closes right away, shows Sold, and bidding stops — no invoice, no buyer fee, and no payment goes through AuctionFloor.</p>
          <div className="mt-3">
            <label htmlFor="sold-price" className="text-xs font-semibold uppercase tracking-widest text-[var(--dim)]">Cash sale price ($) — optional</label>
            <input id="sold-price" type="number" inputMode="numeric" min={1} step={1} value={soldPrice} onChange={(e) => setSoldPrice(e.target.value)} placeholder="Leave blank if you'd rather not show it" className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-3 text-base tabular" />
          </div>
          <div className="flex flex-wrap gap-2 mt-4">
            <button type="submit" disabled={markSoldMut.isPending} className="px-6 py-2.5 rounded-xl bg-[var(--accent-strong)] text-black font-display text-xl font-bold uppercase disabled:opacity-50" aria-label="Confirm mark as sold">
              {markSoldMut.isPending ? "Marking…" : confirmMarkSold ? "Tap again to confirm — mark as sold" : "Mark as sold"}
            </button>
            <button type="button" onClick={() => { setShowMarkSold(false); setConfirmMarkSold(false); }} className="px-6 py-2.5 rounded-xl border-2 border-[var(--text)] font-display text-lg font-bold uppercase" aria-label="Cancel marking as sold">Cancel</button>
          </div>
          {msg && <p role="status" className={`mt-3 text-sm font-semibold ${msg.kind === "ok" ? "text-green-600" : "text-[var(--danger)]"}`}>{msg.text}</p>}
        </form>
      )}
    </div>
  ) : null;

  return (
    <div className="pb-10">
      <button type="button" onClick={onClose} className="text-sm font-semibold underline underline-offset-4 mb-3" aria-label={side === "marketplace" ? "Back to Marketplace" : "Back to all auctions"}>← {side === "marketplace" ? "Back to Marketplace" : "All auctions"}</button>
      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden">
        <CarGallery listing={listing} />
        <div className="p-4 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-4xl font-bold uppercase leading-none">{listingName(listing)}</h2>
              <p className="text-sm text-[var(--dim)] mt-2">{side === "marketplace" ? `${listing.category} · ` : ""}{listing.location}{listing.zipCode ? ` ${listing.zipCode}` : ""} · Seller: {listing.sellerName}</p>
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={copyLink} aria-label="Copy a link to this listing" className="px-3 py-1.5 rounded-full text-sm font-semibold border border-[var(--border)]">
                {linkCopied ? "✓ Link copied" : "⧉ Copy link"}
              </button>
              <button type="button" onClick={() => watchMut.mutate()} aria-label={listing.isWatched ? "Remove from watchlist" : "Add to watchlist"} className={`px-3 py-1.5 rounded-full text-sm font-semibold border ${listing.isWatched ? "bg-[var(--accent-strong)] text-black border-transparent" : "border-[var(--border)]"}`}>
                {listing.isWatched ? "★ Watching" : "☆ Watch"}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-5 text-sm">
            {(side === "marketplace"
              ? [[ "Category", listing.category ?? "—"], ["Condition", listing.condition], ["Location", listing.location], [listingType === "auction" ? "Ends" : "Listed until", new Date(listing.endsAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })]]
              : [[ "Mileage", `${listing.mileage.toLocaleString()} mi`], ["Condition", listing.condition], ["Title", listing.titleStatus], [listingType === "auction" ? "Ends" : "Listed until", new Date(listing.endsAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })]]).map(([k, v]) => (
              <div key={k} className="bg-[var(--surface2)] rounded-xl p-3"><p className="text-[11px] uppercase tracking-widest text-[var(--dim)]">{k}</p><p className="font-semibold mt-0.5">{v}</p></div>
            ))}
          </div>

          <p className="mt-5 text-[15px] leading-relaxed whitespace-pre-wrap">{listing.description}</p>
          {listing.noMechanicalIssuesConfirmed && <p className="mt-3 text-sm font-semibold">✓ Seller confirmed: no mechanical issues.</p>}

          <div className="mt-6 border-t border-[var(--border)] pt-5 flex flex-wrap gap-6 items-end justify-between">
            <div>
              {listingType === "trade" ? (
                <>
                  <p className="text-[11px] uppercase tracking-widest text-[var(--dim)]">Trade only — no cash price</p>
                  <p className="font-display text-4xl font-bold leading-none">Seller is looking for:</p>
                  <p className="text-lg font-semibold mt-1">{listing.tradeFor || "a trade — make an offer"}</p>
                </>
              ) : (
                <>
                  <p className="text-[11px] uppercase tracking-widest text-[var(--dim)]">{listingType === "fixed" ? "Price" : listing.currentBid != null ? "Current bid" : "Starting bid"}</p>
                  <p className="font-display text-5xl font-bold tabular leading-none">{money(price)}</p>
                  <p className="text-sm text-[var(--dim)] mt-1">{listingType === "fixed" ? "Fixed price — no bidding. Buy it now and it's yours." : `${listing.bidCount} bid${listing.bidCount === 1 ? "" : "s"}${listing.highBidder ? ` · High bidder: ${listing.highBidder}` : ""}${listing.reservePrice != null ? (listing.reserveMet ? " · Reserve met" : " · Reserve not yet met") : " · No reserve"}`}</p>
                </>
              )}
            </div>
            <div className={ended ? "text-[var(--dim)]" : cd.urgent ? "text-[var(--danger)]" : ""}>
              <p className="text-[11px] uppercase tracking-widest">{ended ? "Listing ended" : "Time left"}</p>
              <p className="font-display text-4xl font-bold tabular leading-none">{ended ? "Ended" : cd.label}</p>
            </div>
          </div>

          {listing.isEnded ? (
            <div className="mt-5 bg-[var(--surface2)] rounded-xl p-4">
              <p className="font-display text-2xl font-semibold uppercase">Sale closed</p>
              {listing.sale?.status === "sold" && listing.sale.soldOffline ? (
                <p className="text-sm mt-1">Sold{listing.sale.amount != null ? ` for ${money(listing.sale.amount)}` : ""} in a cash sale outside AuctionFloor — no invoice, no buyer fee, and no payment went through the site. The seller and buyer handled payment and pickup directly.</p>
              ) : listing.sale?.status === "sold" && listing.sale.amount != null ? (
                <>
                  <p className="text-sm mt-1">Winner: <strong>{listing.sale.winnerName}</strong> at {money(listing.sale.amount)}. The buyer has been invoiced the total below, payable by card through Stripe, and both sides got each other's contact info by text and email. The seller gets paid once Stripe verifies the invoice payment and both buyer and seller confirm the pickup — all tracked in the checkout under Messages.</p>
                  <p role="status" className="text-sm mt-2 font-semibold">Stripe payment status: {listing.sale.invoicePaidAt ? `Paid — verified by Stripe ${new Date(listing.sale.invoicePaidAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : listing.sale.stripePaymentStatus === "open" ? "Awaiting card payment on Stripe" : listing.sale.stripePaymentStatus === "creating" ? "Creating the Stripe checkout link…" : listing.sale.stripePaymentStatus === "expired" ? "Stripe checkout link expired" : "Not paid yet"} <span className="font-normal text-[var(--dim)]">(Stripe account: Cash 4 Cars C&B — live mode; real card payments.)</span></p>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mt-3 text-sm">
                    <div className="bg-[var(--surface)] rounded-lg p-3"><p className="text-[11px] uppercase tracking-widest text-[var(--dim)]">Winning bid</p><p className="font-display text-2xl font-bold tabular">{money(listing.sale.amount)}</p></div>
                    <div className="bg-[var(--surface)] rounded-lg p-3"><p className="text-[11px] uppercase tracking-widest text-[var(--dim)]">Buyer fee ({buyerFeeRate(listing.sale.amount, side)})</p><p className="font-display text-2xl font-bold tabular">{money(listing.sale.buyerFee ?? buyerFeeFor(listing.sale.amount, side))}</p></div>
                    <div className="bg-[var(--surface)] rounded-lg p-3"><p className="text-[11px] uppercase tracking-widest text-[var(--dim)]">Administrative fee (2.9% + $0.30)</p><p className="font-display text-2xl font-bold tabular">{moneyCents(listing.sale.processingFee ?? adminFeeCentsFor(listing.sale.amount + (listing.sale.buyerFee ?? buyerFeeFor(listing.sale.amount, side))))}</p></div>
                    <div className="bg-[var(--surface)] rounded-lg p-3"><p className="text-[11px] uppercase tracking-widest text-[var(--dim)]">Invoice total due</p><p className="font-display text-2xl font-bold tabular">{moneyCents((listing.sale.amount + (listing.sale.buyerFee ?? buyerFeeFor(listing.sale.amount, side))) * 100 + (listing.sale.processingFee ?? adminFeeCentsFor(listing.sale.amount + (listing.sale.buyerFee ?? buyerFeeFor(listing.sale.amount, side)))))}</p></div>
                    <div className="bg-[var(--surface)] rounded-lg p-3"><p className="text-[11px] uppercase tracking-widest text-[var(--dim)]">Seller fee</p><p className="font-display text-2xl font-bold tabular">Free</p></div>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-sm text-[var(--dim)] mt-1">{listingType === "trade" ? "No trade proposals came in — ask the site owner to relist it." : listing.bidCount === 0 ? "No bids — this one didn't sell. Ask the site owner to relist it." : listing.reservePrice != null && !listing.reserveMet ? `High bid was ${money(price)} but the reserve wasn't met — no sale, and no fees are owed.` : `Winner: ${listing.highBidder} at ${money(price)}. Seller and winner arrange payment and pickup directly.`}</p>
                  {ownerStatus.data?.isOwner && (
                    <div className="mt-4">
                      {!showRelist ? (
                        <button
                          type="button"
                          onClick={() => {
                            setRelistStart(String(listing.startingPrice));
                            setRelistReserve(listing.reservePrice != null ? String(listing.reservePrice) : "");
                            setRelistBuyNow(listing.buyNowPrice != null ? String(listing.buyNowPrice) : "");
                            setRelistDuration("168");
                            setMsg(null);
                            setShowRelist(true);
                          }}
                          className="px-6 py-2.5 rounded-xl bg-[var(--accent-strong)] text-black font-display text-xl font-bold uppercase"
                          aria-label={`Relist this ${itemWord}`}
                        >
                          Relist this {itemWord}
                        </button>
                      ) : (
                        <form className="bg-[var(--surface)] rounded-xl p-4" onSubmit={(e: FormEvent) => { e.preventDefault(); setMsg(null); relistMut.mutate(); }}>
                          <p className="font-semibold">Relist this car</p>
                          <p className="text-xs text-[var(--dim)] mt-1">A fresh listing is created with the same details, photos, and seller info — and a new clock. The old listing stays here as history. Adjust the prices or length first if you want.</p>
                          <div className="grid sm:grid-cols-2 gap-3 mt-3">
                            <div>
                              <label htmlFor="relist-duration" className="text-xs font-semibold uppercase tracking-widest text-[var(--dim)]">{listingType === "auction" ? "Auction length" : "Listing length"}</label>
                              <select id="relist-duration" value={relistDuration} onChange={(e) => setRelistDuration(e.target.value)} className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-3 text-base">
                                <option value="24">1 day</option><option value="48">2 days</option><option value="72">3 days</option><option value="120">5 days</option><option value="168">7 days</option><option value="336">14 days</option>
                              </select>
                            </div>
                            {listingType !== "trade" && (
                              <div>
                                <label htmlFor="relist-start" className="text-xs font-semibold uppercase tracking-widest text-[var(--dim)]">{listingType === "fixed" ? "Price ($)" : "Starting bid ($)"}</label>
                                <input id="relist-start" type="number" inputMode="numeric" min={1} step={1} value={relistStart} onChange={(e) => setRelistStart(e.target.value)} required className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-3 text-base tabular" />
                              </div>
                            )}
                            {listingType === "auction" && (
                              <>
                                <div>
                                  <label htmlFor="relist-reserve" className="text-xs font-semibold uppercase tracking-widest text-[var(--dim)]">Reserve price ($) — optional</label>
                                  <input id="relist-reserve" type="number" inputMode="numeric" min={0} step={1} value={relistReserve} onChange={(e) => setRelistReserve(e.target.value)} placeholder="No reserve" className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-3 text-base tabular" />
                                </div>
                                <div>
                                  <label htmlFor="relist-buynow" className="text-xs font-semibold uppercase tracking-widest text-[var(--dim)]">Buy Now price ($) — optional</label>
                                  <input id="relist-buynow" type="number" inputMode="numeric" min={0} step={1} value={relistBuyNow} onChange={(e) => setRelistBuyNow(e.target.value)} placeholder="No Buy Now" className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-3 text-base tabular" />
                                </div>
                              </>
                            )}
                          </div>
                          <div className="flex flex-wrap gap-2 mt-4">
                            <button type="submit" disabled={relistMut.isPending} className="px-6 py-2.5 rounded-xl bg-[var(--accent-strong)] text-black font-display text-xl font-bold uppercase disabled:opacity-50" aria-label="Confirm relist">
                              {relistMut.isPending ? "Relisting…" : "Relist it"}
                            </button>
                            <button type="button" onClick={() => setShowRelist(false)} className="px-6 py-2.5 rounded-xl border-2 border-[var(--text)] font-display text-lg font-bold uppercase" aria-label="Cancel relisting">Cancel</button>
                          </div>
                          {msg && <p role="status" className={`mt-3 text-sm font-semibold ${msg.kind === "ok" ? "text-green-600" : "text-[var(--danger)]"}`}>{msg.text}</p>}
                        </form>
                      )}
                    </div>
                  )}
                  {markSoldBox}
                </>
              )}
            </div>
          ) : listingType === "trade" ? (
            <form className="mt-5" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!bidderName.trim() || !bidderPhone.trim() || !bidderEmail.trim() || !tradeOffer.trim()) { setMsg({ kind: "err", text: "Fill in your name, mobile phone, email, and what you're offering first." }); return; } setMsg(null); tradeMut.mutate(); }}>
              <div className="grid sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="bidder-name" className="text-xs font-semibold uppercase tracking-widest text-[var(--dim)]">Your name</label>
                  <input id="bidder-name" value={bidderName} onChange={(e) => setBidderName(e.target.value)} required placeholder="e.g. Charles M." className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-3 text-base" />
                </div>
                <div>
                  <label htmlFor="bidder-phone" className="text-xs font-semibold uppercase tracking-widest text-[var(--dim)]">Your mobile phone (required — for texts)</label>
                  <input id="bidder-phone" type="tel" value={bidderPhone} onChange={(e) => setBidderPhone(e.target.value)} required placeholder="So the seller can reach you" className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-3 text-base" />
                </div>
                <div>
                  <label htmlFor="bidder-email" className="text-xs font-semibold uppercase tracking-widest text-[var(--dim)]">Your email (required)</label>
                  <input id="bidder-email" type="email" value={bidderEmail} onChange={(e) => setBidderEmail(e.target.value)} onBlur={() => void checkVerified(bidderEmail)} required placeholder="you@example.com" className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-3 text-base" />
                </div>
              </div>
              <div className="mt-3">
                <label htmlFor="trade-offer" className="text-xs font-semibold uppercase tracking-widest text-[var(--dim)]">What are you offering in trade?</label>
                <textarea id="trade-offer" required rows={3} value={tradeOffer} onChange={(e) => setTradeOffer(e.target.value)} placeholder="e.g. A running 2008 Silverado 1500, plus $500 cash…" className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-3 text-base" />
              </div>
              <p className="text-xs text-[var(--dim)] mt-2">Your proposal goes straight to the seller by text and email, with your name and contact info. No payment goes through AuctionFloor on a trade — that's between you and the seller.</p>
              <button type="submit" disabled={tradeMut.isPending} className="mt-3 px-8 py-3 rounded-xl bg-[var(--accent-strong)] text-black font-display text-xl font-bold uppercase tracking-wide disabled:opacity-50" aria-label="Send trade proposal">
                {tradeMut.isPending ? "Sending…" : "Send trade proposal"}
              </button>
              {msg && <p role="status" className={`mt-3 text-sm font-semibold ${msg.kind === "ok" ? "text-green-600" : "text-[var(--danger)]"}`}>{msg.text}</p>}
            </form>
          ) : listingType === "fixed" ? (
            <>
              <div className="mt-5 grid sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="bidder-name" className="text-xs font-semibold uppercase tracking-widest text-[var(--dim)]">Your name</label>
                  <input id="bidder-name" value={bidderName} onChange={(e) => setBidderName(e.target.value)} required placeholder="e.g. Charles M." className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-3 text-base" />
                </div>
                <div>
                  <label htmlFor="bidder-phone" className="text-xs font-semibold uppercase tracking-widest text-[var(--dim)]">Your mobile phone (required — for texts)</label>
                  <input id="bidder-phone" type="tel" value={bidderPhone} onChange={(e) => setBidderPhone(e.target.value)} required placeholder="So the seller can reach you" className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-3 text-base" />
                </div>
                <div>
                  <label htmlFor="bidder-email" className="text-xs font-semibold uppercase tracking-widest text-[var(--dim)]">Your email (required)</label>
                  <input id="bidder-email" type="email" value={bidderEmail} onChange={(e) => setBidderEmail(e.target.value)} onBlur={() => void checkVerified(bidderEmail)} required placeholder="you@example.com" className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-3 text-base" />
                </div>
              </div>
              <p className="text-xs text-[var(--dim)] mt-2">Fill in your name, mobile phone, and email — the seller needs them to reach you — then buy it below.</p>
              {listing.buyNowPrice != null && (
                <div className="mt-5 bg-[var(--surface2)] rounded-xl p-4">
                  <p className="font-display text-2xl font-semibold uppercase">Buy it now — {money(listing.buyNowPrice)}</p>
                  <p className="text-sm text-[var(--dim)] mt-1">One set price, no bidding. You'll be invoiced {moneyCents((listing.buyNowPrice + buyerFeeFor(listing.buyNowPrice, side)) * 100 + adminFeeCentsFor(listing.buyNowPrice + buyerFeeFor(listing.buyNowPrice, side)))} total ({money(listing.buyNowPrice)} + {money(buyerFeeFor(listing.buyNowPrice, side))} buyer fee + {moneyCents(adminFeeCentsFor(listing.buyNowPrice + buyerFeeFor(listing.buyNowPrice, side)))} administrative fee), payable by card through Stripe — same as winning an auction. Fill in your name, phone, and email above first.</p>
                  <button
                    type="button"
                    disabled={buyNowMut.isPending}
                    onClick={() => {
                      if (!bidderName.trim() || !bidderPhone.trim() || !bidderEmail.trim()) { setMsg({ kind: "err", text: "Fill in your name, mobile phone, and email above first — the seller needs them to reach you." }); return; }
                      if (!confirmBuyNow) { setConfirmBuyNow(true); return; }
                      setMsg(null); buyNowMut.mutate();
                    }}
                    className="mt-3 w-full sm:w-auto px-8 py-3 rounded-xl bg-[var(--accent-strong)] text-black font-display text-xl font-bold uppercase tracking-wide disabled:opacity-50"
                    aria-label={`Buy now for ${money(listing.buyNowPrice)}`}
                  >
                    {buyNowMut.isPending ? "Buying…" : confirmBuyNow ? `Tap again to confirm — buy for ${money(listing.buyNowPrice)}` : `Buy it now for ${money(listing.buyNowPrice)}`}
                  </button>
                  {confirmBuyNow && <p className="text-xs text-[var(--dim)] mt-2">This buys the car at the listed price and invoices you the total above.</p>}
                </div>
              )}
              {msg && <p role="status" className={`mt-3 text-sm font-semibold ${msg.kind === "ok" ? "text-green-600" : "text-[var(--danger)]"}`}>{msg.text}</p>}
            </>
          ) : (
            <>
            <form className="mt-5" onSubmit={(e: FormEvent) => { e.preventDefault(); setMsg(null); bidMut.mutate(); }}>
              <div className="grid sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="bidder-name" className="text-xs font-semibold uppercase tracking-widest text-[var(--dim)]">Your name</label>
                  <input id="bidder-name" value={bidderName} onChange={(e) => setBidderName(e.target.value)} required placeholder="e.g. Charles M." className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-3 text-base" />
                </div>
                <div>
                  <label htmlFor="bidder-phone" className="text-xs font-semibold uppercase tracking-widest text-[var(--dim)]">Your mobile phone (required — for texts)</label>
                  <input id="bidder-phone" type="tel" value={bidderPhone} onChange={(e) => setBidderPhone(e.target.value)} required placeholder="So the seller can reach you" className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-3 text-base" />
                </div>
                <div>
                  <label htmlFor="bidder-email" className="text-xs font-semibold uppercase tracking-widest text-[var(--dim)]">Your email (required)</label>
                  <input id="bidder-email" type="email" value={bidderEmail} onChange={(e) => setBidderEmail(e.target.value)} onBlur={() => void checkVerified(bidderEmail)} required placeholder="you@example.com" className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-3 text-base" />
                </div>
              </div>
              <div className="grid sm:grid-cols-[1fr_auto] gap-3 mt-3">
                <div>
                  <label htmlFor="bid-amount" className="text-xs font-semibold uppercase tracking-widest text-[var(--dim)]">Your bid (min {money(minBid)})</label>
                  <input id="bid-amount" type="number" inputMode="numeric" min={minBid} step={1} value={amount} onChange={(e) => setAmount(e.target.value)} required placeholder={String(suggested)} className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-3 text-base tabular" />
                </div>
                <button type="submit" disabled={bidMut.isPending} className="self-end py-3 px-6 rounded-xl bg-[var(--accent-strong)] text-black font-display text-xl font-bold uppercase tracking-wide disabled:opacity-50" aria-label="Place bid">
                  {bidMut.isPending ? "Bidding…" : "Place bid"}
                </button>
              </div>
              <div className="flex items-start gap-3 mt-3">
                <input id="bid-private" type="checkbox" checked={bidPrivate} onChange={(e) => setBidPrivate(e.target.checked)} className="mt-1 h-4 w-4 shrink-0 accent-black" />
                <label htmlFor="bid-private" className="text-sm">
                  <span className="block font-semibold">Bid privately</span>
                  <span className="block text-xs text-[var(--dim)] mt-0.5">Only your initials (like C.M.) will show on the bid history and as high bidder. If you win, the seller still gets your real name and contact info so you can arrange pickup.</span>
                </label>
              </div>
              {verified === true ? (
                <p className="text-xs text-green-600 mt-2 font-semibold">✓ Your card is verified — no deposit needed to bid.</p>
              ) : (
                <p className="text-xs text-[var(--dim)] mt-2">First time bidding? A one-time $10 refundable deposit verifies your card before your first bid — it's a temporary hold, never charged, and drops off your card automatically within a few days. You only do it once.</p>
              )}
              <p className="text-xs text-[var(--dim)] mt-2">If you win, an invoice for the winning bid plus the buyer fee plus an administrative fee (2.9% of the subtotal + $0.30) is sent to you by email to pay by card through Stripe (live mode — a real card payment), and you and the seller get each other's contact info. Buyer fee if you win: {buyerFeeRate(Number(amount) || price, side)} of the winning bid ({money(buyerFeeFor(Number(amount) || price, side))} at {money(Number(amount) || price)}), plus an administrative fee of {moneyCents(adminFeeCentsFor((Number(amount) || price) + buyerFeeFor(Number(amount) || price, side)))}. The seller is paid after Stripe verifies your invoice payment and both sides confirm the pickup.</p>
              <div className="flex flex-wrap gap-2 mt-3">
                {[100, 250, 500, 1000].map((inc) => (
                  <button key={inc} type="button" onClick={() => setAmount(String((listing.currentBid ?? listing.startingPrice) + inc))} className="px-3 py-1.5 rounded-full border border-[var(--border)] text-sm font-semibold" aria-label={`Set bid to current plus ${inc} dollars`}>+{money(inc)}</button>
                ))}
                <span className="text-xs text-[var(--dim)] self-center">Bids in the last 2 minutes extend the clock by 2 minutes.</span>
              </div>
              {msg && <p role="status" className={`mt-3 text-sm font-semibold ${msg.kind === "ok" ? "text-green-600" : "text-[var(--danger)]"}`}>{msg.text}</p>}
            </form>
            {listing.buyNowPrice != null && (listing.currentBid == null || listing.buyNowPrice > listing.currentBid) && (
              <div className="mt-5 bg-[var(--surface2)] rounded-xl p-4">
                <p className="font-display text-2xl font-semibold uppercase">Buy Now — {money(listing.buyNowPrice)}</p>
                <p className="text-sm text-[var(--dim)] mt-1">Skip the bidding and end the auction now at the seller's asking price. You'll be invoiced {moneyCents((listing.buyNowPrice + buyerFeeFor(listing.buyNowPrice, side)) * 100 + adminFeeCentsFor(listing.buyNowPrice + buyerFeeFor(listing.buyNowPrice, side)))} total ({money(listing.buyNowPrice)} + {money(buyerFeeFor(listing.buyNowPrice, side))} buyer fee + {moneyCents(adminFeeCentsFor(listing.buyNowPrice + buyerFeeFor(listing.buyNowPrice, side)))} administrative fee), payable by card through Stripe — same as winning a bid. Fill in your name, phone, and email above first.</p>
                <button
                  type="button"
                  disabled={buyNowMut.isPending}
                  onClick={() => {
                    if (!bidderName.trim() || !bidderPhone.trim() || !bidderEmail.trim()) { setMsg({ kind: "err", text: "Fill in your name, mobile phone, and email above first — the seller needs them to reach you." }); return; }
                    if (!confirmBuyNow) { setConfirmBuyNow(true); return; }
                    setMsg(null); buyNowMut.mutate();
                  }}
                  className="mt-3 w-full sm:w-auto px-8 py-3 rounded-xl bg-[var(--accent-strong)] text-black font-display text-xl font-bold uppercase tracking-wide disabled:opacity-50"
                  aria-label={`Buy now for ${money(listing.buyNowPrice)}`}
                >
                  {buyNowMut.isPending ? "Buying…" : confirmBuyNow ? `Tap again to confirm — buy for ${money(listing.buyNowPrice)}` : `Buy Now for ${money(listing.buyNowPrice)}`}
                </button>
                {confirmBuyNow && <p className="text-xs text-[var(--dim)] mt-2">This ends the auction immediately and invoices you the total above. Bidding stops.</p>}
              </div>
            )}
            </>
          )}

          {!ended && markSoldBox}

          {listingType === "auction" && (
          <div className="mt-7">
            <h3 className="font-display text-2xl font-semibold uppercase">Bid history</h3>
            {bids.length === 0 ? <p className="text-sm text-[var(--dim)] mt-2">No bids yet — the first one takes it at the starting price.</p> : (
              <ul className="mt-2 divide-y divide-[var(--border)]">
                {bids.map((b, i) => (
                  <li key={b.id} className="py-2.5 flex items-center justify-between text-sm">
                    <span className="font-semibold">{b.bidderName}{i === 0 ? <span className="ml-2 text-[11px] uppercase tracking-widest bg-[var(--accent-strong)] text-black px-2 py-0.5 rounded-full">High bid</span> : null}</span>
                    <span className="flex items-center gap-3">
                      <span className="tabular font-semibold">{money(b.amount)} <span className="text-[var(--dim)] font-normal">· {new Date(b.createdAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span></span>
                      {ownerStatus.data?.isOwner && (
                        confirmRemoveBid === b.id ? (
                          <span className="flex gap-2 items-center">
                            <button type="button" onClick={() => removeBidMut.mutate(b.id)} disabled={removeBidMut.isPending} className="px-2 py-1 rounded-lg bg-[var(--danger)] text-white text-xs font-semibold disabled:opacity-50" aria-label={`Confirm remove this ${money(b.amount)} bid`}>Remove?</button>
                            <button type="button" onClick={() => setConfirmRemoveBid(null)} className="underline text-xs" aria-label="Keep this bid">Keep</button>
                          </span>
                        ) : (
                          <button type="button" onClick={() => setConfirmRemoveBid(b.id)} className="text-xs text-[var(--danger)] underline underline-offset-2" aria-label={`Remove this ${money(b.amount)} bid`}>Remove</button>
                        )
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          )}

          <div className="mt-7 pt-4 border-t border-[var(--border)]">
            {!confirmDelete ? (
              <button type="button" onClick={() => setConfirmDelete(true)} className="text-sm text-[var(--danger)] underline underline-offset-4" aria-label="Remove this listing">Seller: remove this listing</button>
            ) : (
              <span className="flex flex-wrap gap-3 items-center text-sm">
                <span className="font-semibold">Remove this listing and all its bids?</span>
                <button type="button" onClick={() => deleteMut.mutate()} className="px-3 py-1.5 rounded-lg bg-[var(--danger)] text-white font-semibold" aria-label="Confirm remove listing">Yes, remove</button>
                <button type="button" onClick={() => setConfirmDelete(false)} className="underline" aria-label="Cancel removal">Cancel</button>
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

type PhotoItem = { dataBase64: string; mimeType: "image/jpeg" | "image/png" | "image/webp" | "image/gif"; preview: string; name: string };
const MAX_PHOTOS = 8;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];

function SellForm({ side, onDone }: { side: Side; onDone: (id: number) => void }) {
  const queryClient = useQueryClient();
  const isMarketplace = side === "marketplace";
  const [f, setF] = useState({ year: new Date().getFullYear().toString(), make: "", model: "", trim: "", mileage: "", condition: (isMarketplace ? ITEM_CONDITIONS[0] : CONDITIONS[0]) as string, titleStatus: TITLES[0] as string, itemTitle: "", category: MARKETPLACE_CATEGORIES[0] as string, location: "", zipCode: "", description: "", sellerName: "", sellerPhone: "", sellerEmail: "", listingType: "auction" as string, tradeFor: "", startingPrice: "", reservePrice: "", buyNowPrice: "", duration: "72", privateSeller: false, noMechanicalIssues: false });
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [photoErr, setPhotoErr] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState("");
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));

  async function addFiles(list: FileList | File[]) {
    const files = Array.from(list);
    if (files.length === 0) return;
    setPhotoErr("");
    const room = MAX_PHOTOS - photos.length;
    if (files.length > room) {
      setPhotoErr(room <= 0 ? `Up to ${MAX_PHOTOS} photos per listing.` : `Only room for ${room} more photo${room === 1 ? "" : "s"} — the first ${room} were added.`);
    }
    const accepted: File[] = [];
    for (const file of files.slice(0, Math.max(room, 0))) {
      if (!PHOTO_TYPES.includes(file.type)) { setPhotoErr("Please pick JPG, PNG, WebP, or GIF pictures."); continue; }
      if (file.size > MAX_PHOTO_BYTES) { setPhotoErr(`"${file.name}" is over 8 MB — pick a smaller one.`); continue; }
      accepted.push(file);
    }
    if (accepted.length === 0) return;
    try {
      const converted = await Promise.all(accepted.map(async (file) => {
        const { dataBase64, mimeType } = await fileToBase64(file);
        return { dataBase64, mimeType: mimeType as PhotoItem["mimeType"], preview: URL.createObjectURL(file), name: file.name };
      }));
      setPhotos((prev) => [...prev, ...converted].slice(0, MAX_PHOTOS));
    } catch {
      setPhotoErr("Couldn't read one of those pictures — try another file.");
    }
  }

  function removePhoto(i: number) {
    setPhotos((prev) => {
      const removed = prev[i];
      if (removed) URL.revokeObjectURL(removed.preview);
      return prev.filter((_, j) => j !== i);
    });
  }

  function makeMain(i: number) {
    setPhotos((prev) => {
      if (i <= 0 || i >= prev.length) return prev;
      const next = [...prev];
      const [picked] = next.splice(i, 1);
      return [picked, ...next];
    });
  }

  const mut = useMutation({
    mutationFn: () => {
      // Shared fields for both sides; car fields or marketplace fields
      // are added below. The server validates each side's own fields.
      const base = {
        location: f.location, zipCode: f.zipCode, description: f.description,
        photos: photos.map((p) => ({ dataBase64: p.dataBase64, mimeType: p.mimeType })),
        sellerName: f.sellerName, sellerPhone: f.sellerPhone, sellerEmail: f.sellerEmail,
        privateSeller: f.privateSeller,
        listingType: f.listingType, tradeFor: f.tradeFor,
        startingPrice: f.listingType === "trade" ? 0 : Number(f.startingPrice), reservePrice: f.listingType === "auction" && f.reservePrice ? Number(f.reservePrice) : 0, buyNowPrice: f.listingType === "auction" && f.buyNowPrice ? Number(f.buyNowPrice) : 0, durationHours: Number(f.duration),
      };
      return api.createListing(isMarketplace
        ? { ...base, side: "marketplace", itemTitle: f.itemTitle, category: f.category, condition: f.condition }
        : {
            ...base, side: "car",
            year: Number(f.year), make: f.make, model: f.model, trim: f.trim, mileage: Number(f.mileage),
            condition: f.condition, titleStatus: f.titleStatus,
            noMechanicalIssuesConfirmed: f.noMechanicalIssues,
          });
    },
    onSuccess: (r) => { queryClient.invalidateQueries({ queryKey: ["auctions"] }); onDone(r.id); },
    onError: (e) => setErr(e instanceof Error ? e.message : "Couldn't create the listing — check the fields and try again."),
  });

  // Intro copy differs by side (cars vs items) and by listing type.
  // Marketplace buyer fee is a flat 2.5%; car buyer fee is 5% under
  // $5,000 / 2.5% at $5,000+. Both sides add the 2.9% + $0.30 admin fee.
  const itemWord = isMarketplace ? "item" : "car";
  const sellIntro = f.listingType === "trade"
    ? `Anyone can list. It goes live the moment you submit. There's no cash price — buyers offer you a trade, and their proposal comes straight to you by text and email. No payment goes through AuctionFloor on a trade. Your mobile phone and email are required so buyers can reach you. AuctionFloor is local to the Chattanooga (423) area — your ${itemWord} must be within 250 miles of ZIP 37406.`
    : f.listingType === "fixed"
      ? isMarketplace
        ? "Anyone can list. It goes live the moment you submit at one set price — no bidding. A buyer clicks Buy It Now and gets invoiced the price plus their buyer fee (2.5%) and an administrative fee (2.9% of the subtotal + $0.30), payable by card through Stripe, and you get paid once Stripe verifies the invoice payment and both sides confirm the pickup. Your mobile phone and email are required — when your item sells, you and the buyer instantly get a text and an email with each other's contact info. Selling is free — there is no seller fee. AuctionFloor is local to the Chattanooga (423) area — your item must be within 250 miles of ZIP 37406."
        : "Anyone can list. It goes live the moment you submit at one set price — no bidding. A buyer clicks Buy It Now and gets invoiced the price plus their buyer fee and an administrative fee (2.9% of the subtotal + $0.30), payable by card through Stripe, and you get paid once Stripe verifies the invoice payment and both sides confirm the pickup. Your mobile phone and email are required — when your car sells, you and the buyer instantly get a text and an email with each other's contact info. Selling is free — there is no seller fee. AuctionFloor is local to the Chattanooga (423) area — your car must be within 250 miles of ZIP 37406."
      : isMarketplace
        ? "Anyone can list. It goes live the moment you submit, and bidding stays open until the clock runs out. Your mobile phone and email are required — when your item sells, you and the buyer instantly get a text and an email with each other's contact info. Selling is free — there is no seller fee. The buyer is invoiced the winning bid plus their buyer fee (2.5% of the winning bid) and an administrative fee (2.9% of the subtotal + $0.30), payable by card through Stripe (live account — real card payments), and you get paid once Stripe verifies the invoice payment and both sides confirm the pickup. AuctionFloor is local to the Chattanooga (423) area — your item must be within 250 miles of ZIP 37406."
        : "Anyone can list. It goes live the moment you submit, and bidding stays open until the clock runs out. Your mobile phone and email are required — when your car sells, you and the buyer instantly get a text and an email with each other's contact info. Selling is free — there is no seller fee. The buyer is invoiced the winning bid plus their buyer fee and an administrative fee (2.9% of the subtotal + $0.30), payable by card through Stripe (live account — real card payments), and you get paid once Stripe verifies the invoice payment and both sides confirm the pickup. AuctionFloor is local to the Chattanooga (423) area — your car must be within 250 miles of ZIP 37406.";
  const inputCls = "mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base";
  const labelCls = "text-xs font-semibold uppercase tracking-widest text-[var(--dim)]";

  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); setErr(""); mut.mutate(); }} className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 sm:p-6 pb-6">
      <h2 className="font-display text-3xl font-bold uppercase">{isMarketplace ? (f.listingType === "trade" ? "List an item for trade" : f.listingType === "fixed" ? "List an item for sale" : "List an item for auction") : (f.listingType === "trade" ? "List a car for trade" : f.listingType === "fixed" ? "List a car for sale" : "List a car for auction")}</h2>
      <p className="text-sm text-[var(--dim)] mt-1">{sellIntro}</p>
      <div className="grid sm:grid-cols-3 gap-3 mt-4" role="radiogroup" aria-label="How do you want to sell it?">
        {([
          ["auction", "Auction", "Bidding with a clock — highest bid wins"],
          ["fixed", "Fixed price", "One set price — buyer clicks Buy It Now"],
          ["trade", "Trade only", "No cash price — buyers offer a trade"],
        ] as const).map(([value, label, hint]) => (
          <button key={value} type="button" role="radio" aria-checked={f.listingType === value} onClick={() => setF((s) => ({ ...s, listingType: value }))} className={`text-left rounded-xl border-2 px-4 py-3 ${f.listingType === value ? "border-[var(--accent-strong)] bg-[var(--bg)]" : "border-[var(--border)] bg-[var(--bg)]"}`}>
            <span className="block font-display text-xl font-bold uppercase">{label}</span>
            <span className="block text-xs text-[var(--dim)] mt-0.5">{hint}</span>
          </button>
        ))}
      </div>
      <div className="grid sm:grid-cols-3 gap-4 mt-5">
        {isMarketplace ? (
          <>
            <div className="sm:col-span-2"><label htmlFor="sf-itemtitle" className={labelCls}>Title</label><input id="sf-itemtitle" required maxLength={120} value={f.itemTitle} onChange={set("itemTitle")} placeholder="e.g. Dewalt 20V drill kit with two batteries" className={inputCls} /></div>
            <div><label htmlFor="sf-category" className={labelCls}>Category</label><select id="sf-category" required value={f.category} onChange={set("category")} className={inputCls}>{MARKETPLACE_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></div>
          </>
        ) : (
          <>
            <div><label htmlFor="sf-year" className={labelCls}>Year</label><input id="sf-year" type="number" required min={1900} max={2030} value={f.year} onChange={set("year")} className={inputCls} /></div>
            <div><label htmlFor="sf-make" className={labelCls}>Make</label><input id="sf-make" required value={f.make} onChange={set("make")} placeholder="Ford" className={inputCls} /></div>
            <div><label htmlFor="sf-model" className={labelCls}>Model</label><input id="sf-model" required value={f.model} onChange={set("model")} placeholder="F-150" className={inputCls} /></div>
            <div><label htmlFor="sf-trim" className={labelCls}>Trim (optional)</label><input id="sf-trim" value={f.trim} onChange={set("trim")} placeholder="XLT, Sport…" className={inputCls} /></div>
            <div><label htmlFor="sf-mileage" className={labelCls}>Mileage</label><input id="sf-mileage" type="number" required min={0} value={f.mileage} onChange={set("mileage")} placeholder="145000" className={inputCls} /></div>
          </>
        )}
        <div><label htmlFor="sf-location" className={labelCls}>Location (city, state)</label><input id="sf-location" required value={f.location} onChange={set("location")} placeholder="Chattanooga, TN" className={inputCls} /></div>
        <div><label htmlFor="sf-zip" className={labelCls}>ZIP code (required)</label><input id="sf-zip" required inputMode="numeric" pattern="[0-9]{5}" maxLength={5} value={f.zipCode} onChange={set("zipCode")} placeholder="37406" className={inputCls} /><p className="text-xs text-[var(--dim)] mt-1">Must be within 250 miles of Chattanooga, TN 37406.</p></div>
        <div><label htmlFor="sf-condition" className={labelCls}>Condition</label><select id="sf-condition" value={f.condition} onChange={set("condition")} className={inputCls}>{(isMarketplace ? ITEM_CONDITIONS : CONDITIONS).map((c) => <option key={c}>{c}</option>)}</select></div>
        {!isMarketplace && f.condition === "Runs & drives" && (
          <div className="sm:col-span-3 flex items-start gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5">
            <input id="sf-no-mech" type="checkbox" required checked={f.noMechanicalIssues} onChange={(e) => setF((s) => ({ ...s, noMechanicalIssues: e.target.checked }))} className="mt-1 h-4 w-4 shrink-0 accent-black" />
            <label htmlFor="sf-no-mech" className="text-sm">
              <span className="block font-semibold">I confirm this vehicle has no mechanical issues <span className="text-[var(--danger)]">(required)</span></span>
              <span className="block text-xs text-[var(--dim)] mt-0.5">Required because you listed it as Runs &amp; drives. If it has any mechanical problems, pick "Runs, needs work" instead and describe them.</span>
            </label>
          </div>
        )}
        {!isMarketplace && (
          <div><label htmlFor="sf-title" className={labelCls}>Title status</label><select id="sf-title" value={f.titleStatus} onChange={set("titleStatus")} className={inputCls}>{TITLES.map((t) => <option key={t}>{t}</option>)}</select></div>
        )}
        <div><label htmlFor="sf-duration" className={labelCls}>Listing length</label><select id="sf-duration" value={f.duration} onChange={set("duration")} className={inputCls}><option value="24">1 day</option><option value="48">2 days</option><option value="72">3 days</option><option value="120">5 days</option><option value="168">7 days</option><option value="336">14 days</option></select></div>
        {f.listingType === "trade" ? (
          <div className="sm:col-span-2"><label htmlFor="sf-tradefor" className={labelCls}>What are you looking for in trade?</label><input id="sf-tradefor" required maxLength={500} value={f.tradeFor} onChange={set("tradeFor")} placeholder="e.g. A running truck, a 4-wheeler, or a boat" className={inputCls} /></div>
        ) : f.listingType === "fixed" ? (
          <div><label htmlFor="sf-start" className={labelCls}>Price ($)</label><input id="sf-start" type="number" required min={1} value={f.startingPrice} onChange={set("startingPrice")} placeholder="2500" className={inputCls} /><p className="text-xs text-[var(--dim)] mt-1">One set price — the buyer pays this plus their buyer fee and administrative fee.</p></div>
        ) : (
          <>
            <div><label htmlFor="sf-start" className={labelCls}>Starting bid ($)</label><input id="sf-start" type="number" required min={1} value={f.startingPrice} onChange={set("startingPrice")} placeholder="500" className={inputCls} /></div>
            <div><label htmlFor="sf-reserve" className={labelCls}>Reserve price ($) — optional</label><input id="sf-reserve" type="number" min={0} value={f.reservePrice} onChange={set("reservePrice")} placeholder="Leave blank for no reserve" className={inputCls} /></div>
            <div><label htmlFor="sf-buynow" className={labelCls}>Buy Now price ($) — optional</label><input id="sf-buynow" type="number" min={0} value={f.buyNowPrice} onChange={set("buyNowPrice")} placeholder="Leave blank for auction only" className={inputCls} /><p className="text-xs text-[var(--dim)] mt-1">If set, any buyer can end the auction early by paying this price. Must be at least the starting bid.</p></div>
          </>
        )}
        <div><label htmlFor="sf-seller" className={labelCls}>Your name (seller)</label><input id="sf-seller" required value={f.sellerName} onChange={set("sellerName")} placeholder={f.privateSeller ? "Only the winning buyer will see this" : "Shown on the listing"} className={inputCls} /></div>
        <div className="sm:col-span-3 flex items-start gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5">
          <button type="button" role="switch" aria-checked={f.privateSeller} aria-label="Stay private during the auction" onClick={() => setF((s) => ({ ...s, privateSeller: !s.privateSeller }))} className={`mt-0.5 shrink-0 w-11 h-6 rounded-full relative transition-colors ${f.privateSeller ? "bg-[var(--accent-strong)]" : "bg-[var(--border)]"}`}>
            <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${f.privateSeller ? "left-[22px]" : "left-0.5"}`} />
          </button>
          <span>
            <span className="block text-sm font-semibold">Stay private while it's listed</span>
            <span className="block text-xs text-[var(--dim)] mt-0.5">Your name won't show on the listing — it will show as "Private seller" instead. Only the buyer learns who you are, once the deal is made. Your phone and email are still required so the buyer can reach you.</span>
          </span>
        </div>
        <div><label htmlFor="sf-phone" className={labelCls}>Your mobile phone (required — for texts)</label><input id="sf-phone" type="tel" required value={f.sellerPhone} onChange={set("sellerPhone")} placeholder="So the winner can reach you" className={inputCls} /></div>
        <div><label htmlFor="sf-email" className={labelCls}>Your email (required)</label><input id="sf-email" type="email" required value={f.sellerEmail} onChange={set("sellerEmail")} placeholder="you@example.com" className={inputCls} /></div>
      </div>
      <div className="mt-4">
        <span className={labelCls}>{isMarketplace ? "Photos of the item — drag & drop, or tap to pick" : "Photos of the vehicle — drag & drop, or tap to pick"}</span>
        <div
          role="button" tabIndex={0} aria-label="Add photos: drop pictures here or tap to choose files"
          onClick={() => fileInputRef.current?.click()}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInputRef.current?.click(); } }}
          onDragEnter={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => { e.preventDefault(); setDragOver(false); void addFiles(e.dataTransfer.files); }}
          className={`mt-1 w-full rounded-xl border-2 border-dashed px-4 py-8 text-center cursor-pointer ${dragOver ? "border-[var(--accent-strong)] bg-[var(--surface2)]" : "border-[var(--border)] bg-[var(--bg)]"}`}
        >
          <p className="font-semibold">Drop pictures here, or tap to choose from your phone or computer</p>
          <p className="text-sm text-[var(--dim)] mt-1">JPG, PNG, WebP, or GIF, up to 8 MB each. Up to {MAX_PHOTOS} photos — the first one is the main photo on the listing card. Optional, but {isMarketplace ? "items" : "cars"} with photos sell faster.</p>
        </div>
        <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple onChange={(e) => { void addFiles(e.target.files ?? []); e.target.value = ""; }} className="sr-only" aria-label="Choose photos" />
        {photoErr && <p role="alert" className="mt-1 text-sm font-semibold text-[var(--danger)]">{photoErr}</p>}
        {photos.length > 0 && (
          <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-3">
            {photos.map((p, i) => (
              <div key={p.preview} className="relative">
                <img src={p.preview} alt={`Preview ${i + 1}: ${p.name}`} className="h-24 w-full object-cover rounded-xl border border-[var(--border)]" />
                {i === 0 && <span className="absolute top-1 left-1 text-[10px] font-bold uppercase tracking-widest bg-[var(--accent-strong)] text-black px-1.5 py-0.5 rounded">Main photo</span>}
                <div className="flex gap-2 mt-1">
                  <button type="button" onClick={() => removePhoto(i)} className="text-xs underline underline-offset-4 text-[var(--danger)]" aria-label={`Remove ${p.name}`}>Remove</button>
                  {i > 0 && <button type="button" onClick={() => makeMain(i)} className="text-xs underline underline-offset-4" aria-label={`Make ${p.name} the main photo`}>Make main</button>}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="mt-4"><label htmlFor="sf-desc" className={labelCls}>{isMarketplace ? "Description — be honest about its condition" : "Description — be honest about what it needs"}</label><textarea id="sf-desc" required rows={4} value={f.description} onChange={set("description")} placeholder={isMarketplace ? "What it is, what condition it's in, what's included, any flaws or damage…" : "What runs, what doesn't, what's been replaced, any rust, leaks, or warning lights…"} className={inputCls} /></div>
      {err && <p role="alert" className="mt-3 text-sm font-semibold text-[var(--danger)]">{err}</p>}
      <button type="submit" disabled={mut.isPending} className="mt-5 w-full sm:w-auto px-8 py-3.5 rounded-xl bg-[var(--accent-strong)] text-black font-display text-2xl font-bold uppercase tracking-wide disabled:opacity-50" aria-label={f.listingType === "trade" ? "List it for trade" : f.listingType === "fixed" ? "List it for sale" : "Start the auction"}>
        {mut.isPending ? "Listing…" : f.listingType === "trade" ? "List it for trade" : f.listingType === "fixed" ? "List it for sale" : "Start the auction"}
      </button>
    </form>
  );
}

function channelBadge(m: Message) {
  if (m.channel === "in_app") return "In-app copy";
  if (m.channel === "sms") return m.sentAt ? "Text · sent" : "Text · queued";
  return m.sentAt ? "Email · sent" : "Email · queued";
}

function MessageCard({ m, onOpen }: { m: Message; onOpen: () => void }) {
  return (
    <article className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={onOpen} className="font-display text-2xl font-semibold uppercase leading-none text-left underline-offset-4 hover:underline" aria-label={`View the auction for ${m.car}`}>{m.car}</button>
        <span className={`text-[11px] font-semibold uppercase tracking-widest px-2 py-0.5 rounded-full ${m.sentAt ? "bg-[var(--accent-strong)] text-black" : "bg-[var(--surface2)] text-[var(--dim)]"}`}>{channelBadge(m)}</span>
      </div>
      <p className="text-xs text-[var(--dim)] mt-1">{m.role === "owner" ? "Fee / win notice for the site owner" : m.role === "buyer" ? "Sent to the winning buyer" : "Sent to the seller"} · {new Date(m.createdAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</p>
      <p className="text-[15px] leading-relaxed mt-2">{m.body}</p>
    </article>
  );
}

function AlertSubscriberCount() {
  const q = useQuery({ queryKey: ["alertSubscriberCount"], queryFn: () => api.alertSubscriberCount(), refetchInterval: 15000 });
  const list = useQuery({ queryKey: ["alertSubscribers"], queryFn: () => api.alertSubscribers(), refetchInterval: 15000 });
  return (
    <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4">
      <p className="font-display text-xl font-bold uppercase">New-listing alert signups</p>
      {q.isPending ? <p className="text-sm text-[var(--dim)] mt-1">Loading…</p>
        : q.error ? <p className="text-sm text-[var(--danger)] mt-1">Couldn't load the count.</p>
        : <p className="text-sm mt-1"><strong className="font-display text-3xl">{q.data.activeCount}</strong> {q.data.activeCount === 1 ? "person" : "people"} signed up for an email when a new car is listed.{q.data.totalCount > q.data.activeCount ? ` (${q.data.totalCount - q.data.activeCount} unsubscribed.)` : ""}</p>}
      {list.isPending ? <p className="text-sm text-[var(--dim)] mt-3">Loading the list…</p>
        : list.error ? <p className="text-sm text-[var(--danger)] mt-3">Couldn't load the list.</p>
        : list.data.subscribers.length === 0 ? <p className="text-sm text-[var(--dim)] mt-3">No signups yet.</p>
        : (
          <ul className="mt-3 flex flex-col gap-1.5">
            {list.data.subscribers.map((s) => (
              <li key={s.email} className="flex flex-wrap items-baseline gap-x-2 text-sm">
                <span className="font-medium break-all">{s.email}</span>
                <span className={`text-[11px] font-semibold uppercase tracking-widest px-2 py-0.5 rounded-full ${s.active ? "bg-[var(--accent-strong)] text-black" : "bg-[var(--surface2)] text-[var(--dim)]"}`}>{s.active ? "Subscribed" : "Unsubscribed"}</span>
                <span className="text-xs text-[var(--dim)]">signed up {new Date(s.createdAt).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}</span>
              </li>
            ))}
          </ul>
        )}
      <p className="text-xs text-[var(--dim)] mt-3">Signups don't send you any email — check this list anytime.</p>
    </div>
  );
}

function OwnerSettingsForm() {
  const queryClient = useQueryClient();
  const contact = useQuery({ queryKey: ["ownerContact"], queryFn: () => api.getOwnerContact({}) });
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (contact.data) { setName(contact.data.ownerName); setPhone(contact.data.ownerPhone); setEmail(contact.data.ownerEmail); }
  }, [contact.data]);
  const mut = useMutation({
    mutationFn: () => api.saveOwnerContact({ ownerName: name.trim(), ownerPhone: phone.trim(), ownerEmail: email.trim() }),
    onSuccess: () => { setSaved(true); queryClient.invalidateQueries({ queryKey: ["ownerContact"] }); queryClient.invalidateQueries({ queryKey: ["ownerMessages"] }); },
  });
  const inputCls = "mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base";
  const labelCls = "text-xs font-semibold uppercase tracking-widest text-[var(--dim)]";
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); setSaved(false); mut.mutate(); }} className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 sm:p-5">
      <h3 className="font-display text-2xl font-bold uppercase">Owner contact — where win &amp; fee messages go</h3>
      <p className="text-sm text-[var(--dim)] mt-1">Site owner only: every time a car or item sells, a win message and the fee breakdown (selling is free for the seller · buyer fee — cars: 5% under $5,000 / 2.5% at $5,000+, Marketplace items: 2.5% — plus a 2.9% + $0.30 administrative fee) are texted and emailed to this mobile number and email address — along with invoice-paid, pickup, payout, and delivery-request updates.</p>
      {!contact.isPending && contact.data && !contact.data.isSet && <p role="status" className="mt-2 text-sm font-semibold text-[var(--danger)]">Not set yet — until you save your number and email, win and fee messages can't be texted or emailed to you (in-app copies still appear below).</p>}
      <div className="grid sm:grid-cols-3 gap-3 mt-3">
        <div><label htmlFor="oc-name" className={labelCls}>Your name</label><input id="oc-name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Charles Morton" className={inputCls} /></div>
        <div><label htmlFor="oc-phone" className={labelCls}>Your mobile phone</label><input id="oc-phone" type="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="For text messages" className={inputCls} /></div>
        <div><label htmlFor="oc-email" className={labelCls}>Your email</label><input id="oc-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" className={inputCls} /></div>
      </div>
      {mut.error && <p role="alert" className="mt-2 text-sm font-semibold text-[var(--danger)]">{mut.error instanceof Error ? mut.error.message : "Couldn't save — check the fields and try again."}</p>}
      {saved && !mut.isPending && <p role="status" className="mt-2 text-sm font-semibold text-green-600">Saved — win and fee messages will be texted and emailed here on every sale.</p>}
      <button type="submit" disabled={mut.isPending || contact.isPending} className="mt-3 px-6 py-2.5 rounded-xl bg-[var(--accent-strong)] text-black font-display text-xl font-bold uppercase disabled:opacity-50" aria-label="Save owner contact info">
        {mut.isPending ? "Saving…" : "Save my contact info"}
      </button>
    </form>
  );
}

type DeliveryRequest = ApiResponse<typeof api, "listDeliveryRequests">["requests"][number];

function DeliveryRequestCard({ r }: { r: DeliveryRequest }) {
  const queryClient = useQueryClient();
  const [quote, setQuote] = useState("");
  const [err, setErr] = useState("");
  const [sent, setSent] = useState(false);
  const fmt = (iso: string) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const bothAgreed = r.deliveryBuyerAgreedAt != null && r.deliverySellerAgreedAt != null;
  const quoteMut = useMutation({
    mutationFn: () => api.quoteDelivery({ saleId: r.saleId, quoteCents: Math.round(Number(quote) * 100) }),
    onSuccess: () => {
      setSent(true);
      setQuote("");
      queryClient.invalidateQueries({ queryKey: ["deliveryRequests"] });
      queryClient.invalidateQueries({ queryKey: ["ownerMessages"] });
    },
    onError: (e) => setErr(e instanceof Error ? e.message : "Couldn't send the quote — try again."),
  });
  const inputCls = "mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base";
  const labelCls = "text-xs font-semibold uppercase tracking-widest text-[var(--dim)]";
  return (
    <article className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h4 className="font-display text-2xl font-bold uppercase leading-none">{r.car}</h4>
        {bothAgreed ? (
          <span className="text-[11px] font-bold uppercase tracking-widest px-2.5 py-1 rounded-full bg-[var(--accent-strong)] text-black">Booked at {r.deliveryQuoteCents != null ? moneyCents(r.deliveryQuoteCents) : ""}</span>
        ) : r.deliveryQuoteCents != null ? (
          <span className="text-[11px] font-bold uppercase tracking-widest px-2.5 py-1 rounded-full bg-[var(--surface2)] border border-[var(--border)]">Quoted {moneyCents(r.deliveryQuoteCents)} — awaiting agreement</span>
        ) : (
          <span className="text-[11px] font-bold uppercase tracking-widest px-2.5 py-1 rounded-full bg-[var(--surface2)] border border-[var(--border)]">Needs your quote</span>
        )}
      </div>
      <p className="text-sm mt-2">Pickup: <strong>{r.pickupLocation}</strong> (seller {r.sellerName} — {r.sellerContact})<br />Deliver to: <strong>{r.deliveryAddress}</strong> (buyer {r.buyerName} — {r.buyerContact}){r.deliveryNotes ? <><br />Notes: {r.deliveryNotes}</> : null}{r.deliveryRequestedAt ? <><br /><span className="text-[var(--dim)]">Requested {fmt(r.deliveryRequestedAt)}</span></> : null}</p>
      {r.deliveryQuoteCents != null && (
        <p className="text-sm mt-2">Quote: <strong>{moneyCents(r.deliveryQuoteCents)} for the whole trip</strong>{r.deliveryQuotedAt ? ` · sent ${fmt(r.deliveryQuotedAt)}` : ""}<br />
          Buyer: {r.deliveryBuyerAgreedAt ? <span className="font-semibold text-green-600">✓ agreed {fmt(r.deliveryBuyerAgreedAt)}</span> : "not agreed yet"} · Seller: {r.deliverySellerAgreedAt ? <span className="font-semibold text-green-600">✓ agreed {fmt(r.deliverySellerAgreedAt)}</span> : "not agreed yet"}
        </p>
      )}
      {!bothAgreed && (
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); setErr(""); setSent(false); quoteMut.mutate(); }} className="mt-3">
          <div className="grid sm:grid-cols-[1fr_auto] gap-3 items-end">
            <div>
              <label htmlFor={`dq-${r.saleId}`} className={labelCls}>{r.deliveryQuoteCents != null ? "New quote for this trip ($)" : "Your quote for this trip ($)"}</label>
              <input id={`dq-${r.saleId}`} type="number" inputMode="decimal" min={0.01} step="0.01" required value={quote} onChange={(e) => setQuote(e.target.value)} placeholder="e.g. 150" className={`${inputCls} tabular`} />
            </div>
            <button type="submit" disabled={quoteMut.isPending} className="py-2.5 px-5 rounded-xl bg-[var(--accent-strong)] text-black font-display text-lg font-bold uppercase disabled:opacity-50" aria-label={`Send the delivery quote for the ${r.car}`}>
              {quoteMut.isPending ? "Sending…" : r.deliveryQuoteCents != null ? "Send new quote" : "Send quote"}
            </button>
          </div>
          <p className="text-xs text-[var(--dim)] mt-2">One price for the whole trip — no flat rate, no per-mile rate. The quote goes to both buyer and seller by text, email, and in-app, and shows in their checkout; each side agrees to it there before the haul is booked.{r.deliveryQuoteCents != null ? " Sending a new quote replaces the old one and clears any agreement already given." : ""}</p>
          {err && <p role="alert" className="mt-2 text-sm font-semibold text-[var(--danger)]">{err}</p>}
          {sent && !quoteMut.isPending && <p role="status" className="mt-2 text-sm font-semibold text-green-600">Quote sent — buyer and seller can see it in the checkout and agree to it.</p>}
        </form>
      )}
      {bothAgreed && <p className="text-sm text-[var(--dim)] mt-2">Both sides agreed to this price — arrange the haul and contact buyer and seller to schedule it.</p>}
    </article>
  );
}

function DeliveryRequestsPanel() {
  const requests = useQuery({ queryKey: ["deliveryRequests"], queryFn: () => api.listDeliveryRequests({}), refetchInterval: 15000 });
  return (
    <section aria-label="Delivery requests" className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 sm:p-5">
      <h3 className="font-display text-2xl font-bold uppercase">Delivery requests — quote per trip</h3>
      <p className="text-sm text-[var(--dim)] mt-1">Site owner only: when a buyer or seller asks for delivery, it lands here with the pickup and delivery addresses and notes. Quote one price for the whole trip — there is no flat rate and no per-mile rate. Both sides see the quoted price in their checkout and agree to it before you haul.</p>
      {requests.isPending ? <p className="py-6 text-center text-[var(--dim)]">Loading delivery requests…</p>
        : requests.error ? <p className="py-6 text-center text-[var(--danger)]">Couldn't load delivery requests. <button type="button" className="underline" onClick={() => requests.refetch()} aria-label="Retry loading delivery requests">Retry</button></p>
        : !requests.data || requests.data.requests.length === 0 ? <p className="text-sm text-[var(--dim)] mt-3">No delivery requests yet — when a buyer or seller taps "Arrange delivery" in a sale's checkout, it shows up here for your per-trip quote.</p>
        : (
          <div className="flex flex-col gap-3 mt-4">
            {requests.data.requests.map((r) => <DeliveryRequestCard key={r.saleId} r={r} />)}
          </div>
        )}
    </section>
  );
}

type Checkout = ApiResponse<typeof api, "getSaleCheckout">;

function stripeStatusLabel(c: Checkout): { label: string; paid: boolean } {
  if (c.invoicePaidAt || c.stripePaymentStatus === "paid") return { label: "Paid — verified by Stripe", paid: true };
  switch (c.stripePaymentStatus) {
    case "creating": return { label: "Creating your Stripe checkout link…", paid: false };
    case "open": return { label: "Awaiting card payment on Stripe", paid: false };
    case "expired": return { label: "Stripe checkout link expired — create a new one", paid: false };
    case "failed": return { label: "Stripe payment failed — try again", paid: false };
    default: return { label: "Not paid yet", paid: false };
  }
}

function CheckoutPanel({ code }: { code: string }) {
  const queryClient = useQueryClient();
  const checkout = useQuery({ queryKey: ["saleCheckout", { code }], queryFn: () => api.getSaleCheckout({ accessCode: code }), enabled: code.trim().length >= 6, refetchInterval: 5000 });
  const [address, setAddress] = useState("");
  const [notes, setNotes] = useState("");
  const [actionErr, setActionErr] = useState("");
  const [checkMsg, setCheckMsg] = useState("");
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["saleCheckout"] });
    queryClient.invalidateQueries({ queryKey: ["myMessages"] });
  };
  const onErr = (e: unknown) => setActionErr(e instanceof Error ? e.message : "Something went wrong — try again.");
  const createStripeMut = useMutation({ mutationFn: () => api.createStripeCheckout({ accessCode: code }), onSuccess: refresh, onError: onErr });
  const checkStripeMut = useMutation({
    mutationFn: () => api.checkStripePayment({ accessCode: code }),
    onSuccess: () => { setCheckMsg("Checking with Stripe now — this page refreshes on its own. If you just paid, the paid status usually shows within a minute."); refresh(); },
    onError: onErr,
  });
  const pickupMut = useMutation({ mutationFn: (role: "buyer" | "seller") => api.confirmPickup({ accessCode: code, role }), onSuccess: refresh, onError: onErr });
  const deliveryMut = useMutation({ mutationFn: () => api.requestDelivery({ accessCode: code, deliveryAddress: address.trim(), deliveryNotes: notes.trim() }), onSuccess: refresh, onError: onErr });
  const agreeDeliveryMut = useMutation({ mutationFn: (role: "buyer" | "seller") => api.agreeToDelivery({ accessCode: code, role }), onSuccess: refresh, onError: onErr });

  if (checkout.isPending) return <p className="mt-4 text-[var(--dim)]">Loading this sale's checkout…</p>;
  if (checkout.error || !checkout.data || !checkout.data.found) return null;
  const c = checkout.data as Checkout;
  const itemWord = c.side === "marketplace" ? "item" : "car";
  const fmt = (iso: string) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const inputCls = "mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base";
  const labelCls = "text-xs font-semibold uppercase tracking-widest text-[var(--dim)]";
  const busy = createStripeMut.isPending || checkStripeMut.isPending || pickupMut.isPending || deliveryMut.isPending || agreeDeliveryMut.isPending;
  const stripe = stripeStatusLabel(c);

  return (
    <section aria-label={`Checkout for ${c.car}`} className="mt-4 bg-[var(--surface)] border-2 border-[var(--accent-strong)] rounded-2xl p-4 sm:p-5">
      <h3 className="font-display text-3xl font-bold uppercase leading-none">Checkout — {c.car}</h3>
      <p className="text-sm text-[var(--dim)] mt-1">Buyer: {c.buyerName} · Seller: {c.sellerName}. The seller gets paid only when Stripe has verified the invoice payment <em>and</em> both sides confirm the pickup.</p>

      <div className="grid sm:grid-cols-2 gap-4 mt-4">
        <div className="bg-[var(--surface2)] rounded-xl p-4">
          <p className="text-[11px] uppercase tracking-widest text-[var(--dim)]">Step 1 · Buyer invoice — pay by card through Stripe</p>
          <p className="font-display text-3xl font-bold tabular mt-1">{c.totalDue != null ? moneyCents(Math.round(c.totalDue * 100)) : "—"}</p>
          <p className="text-sm text-[var(--dim)]">Winning bid {c.amount != null ? money(c.amount) : "—"} + buyer fee {c.buyerFee != null ? money(c.buyerFee) : "—"} + administrative fee {c.processingFee != null ? moneyCents(c.processingFee) : "—"} (2.9% of the subtotal + $0.30). Seller fee: free.</p>
          <p role="status" className={`mt-3 inline-block text-[11px] font-bold uppercase tracking-widest px-2.5 py-1 rounded-full ${stripe.paid ? "bg-[var(--accent-strong)] text-black" : "bg-[var(--surface)] border border-[var(--border)]"}`}>
            Stripe payment: {stripe.label}
          </p>
          <p className="text-xs text-[var(--dim)] mt-2">Stripe account: {c.stripeAccountName ?? "Cash 4 Cars C&B"} · <strong>Live mode</strong> — real card payments; real money moves.</p>
          {stripe.paid ? (
            <div className="mt-2 text-sm">
              <p role="status" className="font-semibold text-green-600">✓ Invoice paid by card through Stripe{c.invoicePaidAt ? ` — verified ${fmt(c.invoicePaidAt)}` : ""}</p>
              {c.stripePaymentIntentId && <p className="text-[var(--dim)] mt-1">Stripe payment: {c.stripePaymentIntentId}</p>}
              {c.stripeCheckoutSessionId && <p className="text-[var(--dim)]">Checkout session: {c.stripeCheckoutSessionId}</p>}
            </div>
          ) : (
            <>
              <p className="text-sm mt-2">{c.invoiceSentAt ? `Invoice sent ${fmt(c.invoiceSentAt)} by email with your Stripe pay link.` : "Your Stripe pay link is sent by email."} Pay on Stripe's secure checkout page — the invoice only counts as paid once Stripe verifies the payment. There is no "I've paid" button anymore.</p>
              {c.stripeCheckoutUrl ? (
                <>
                  <a href={c.stripeCheckoutUrl} target="_blank" rel="noreferrer" className="mt-3 block w-full text-center py-3 rounded-xl bg-[var(--accent-strong)] text-black font-display text-xl font-bold uppercase" aria-label="Pay the invoice by card on Stripe">
                    Pay {c.totalDue != null ? moneyCents(Math.round(c.totalDue * 100)) : ""} by card on Stripe
                  </a>
                  <button type="button" disabled={busy} onClick={() => { setActionErr(""); setCheckMsg(""); checkStripeMut.mutate(); }} className="mt-2 w-full py-2.5 rounded-xl border-2 border-[var(--text)] font-display text-lg font-bold uppercase disabled:opacity-50" aria-label="Check my Stripe payment status">
                    {checkStripeMut.isPending ? "Asking Stripe…" : "I paid on Stripe — check payment status"}
                  </button>
                  {checkMsg && <p role="status" className="mt-2 text-xs text-[var(--dim)]">{checkMsg}</p>}
                  <p className="text-xs text-[var(--dim)] mt-2">After paying on Stripe, come back here and tap check payment status — AuctionFloor asks Stripe directly{c.stripeLastCheckedAt ? ` (last checked ${fmt(c.stripeLastCheckedAt)})` : ""}.</p>
                </>
              ) : c.stripePaymentStatus === "creating" ? (
                <p role="status" className="mt-3 text-sm font-semibold">Creating your Stripe checkout link… this page refreshes on its own — your pay button and a texted/emailed link appear in a moment.</p>
              ) : (
                <button type="button" disabled={busy} onClick={() => { setActionErr(""); createStripeMut.mutate(); }} className="mt-3 w-full py-2.5 rounded-xl bg-[var(--accent-strong)] text-black font-display text-xl font-bold uppercase disabled:opacity-50" aria-label="Create my Stripe checkout link to pay by card">
                  {createStripeMut.isPending ? "Creating…" : c.stripePaymentStatus === "expired" ? "Create a new Stripe checkout link" : "Pay by card — create my Stripe checkout"}
                </button>
              )}
            </>
          )}
        </div>

        <div className="bg-[var(--surface2)] rounded-xl p-4">
          <p className="text-[11px] uppercase tracking-widest text-[var(--dim)]">Step 2 · Pickup — both sides confirm</p>
          {c.payoutReleasedAt ? (
            <p role="status" className="mt-2 text-base font-semibold text-green-600">✓ Seller paid {c.amount != null ? money(c.amount) : ""} — payout released {fmt(c.payoutReleasedAt)}. This sale is complete.</p>
          ) : (
            <>
              <p className="text-sm mt-2">When the {itemWord} changes hands, each side taps their own button:</p>
              <div className="flex flex-col gap-2 mt-3">
                {c.buyerPickupConfirmedAt ? (
                  <p role="status" className="text-sm font-semibold text-green-600">✓ Buyer confirmed pickup — {fmt(c.buyerPickupConfirmedAt)}</p>
                ) : (
                  <button type="button" disabled={busy} onClick={() => { setActionErr(""); pickupMut.mutate("buyer"); }} className="py-2.5 rounded-xl bg-[var(--text)] text-[var(--bg)] font-display text-lg font-bold uppercase disabled:opacity-50" aria-label="Buyer confirms the car was picked up">
                    Buyer: confirm pickup
                  </button>
                )}
                {c.sellerPickupConfirmedAt ? (
                  <p role="status" className="text-sm font-semibold text-green-600">✓ Seller confirmed pickup — {fmt(c.sellerPickupConfirmedAt)}</p>
                ) : (
                  <button type="button" disabled={busy} onClick={() => { setActionErr(""); pickupMut.mutate("seller"); }} className="py-2.5 rounded-xl bg-[var(--text)] text-[var(--bg)] font-display text-lg font-bold uppercase disabled:opacity-50" aria-label="Seller confirms the car was picked up">
                    Seller: confirm pickup
                  </button>
                )}
              </div>
              <p className="text-xs text-[var(--dim)] mt-2">
                {!c.invoicePaidAt && !c.buyerPickupConfirmedAt && !c.sellerPickupConfirmedAt ? "Payout releases as soon as Stripe verifies the invoice payment and both confirmations are in." :
                  !c.invoicePaidAt ? "Both confirmations are in — the payout releases the moment Stripe verifies the invoice payment." :
                  "Invoice payment is verified by Stripe — the payout releases the moment both confirmations are in."}
              </p>
            </>
          )}
        </div>
      </div>

      <div className="bg-[var(--surface2)] rounded-xl p-4 mt-4">
        <p className="text-[11px] uppercase tracking-widest text-[var(--dim)]">Or · Delivery arranged by the site owner — priced per trip</p>
        {c.deliveryRequestedAt ? (
          <div className="mt-2 text-sm">
            <p role="status" className="font-semibold text-green-600">✓ Delivery requested — {fmt(c.deliveryRequestedAt)}</p>
            <p className="mt-1">Deliver to: <strong>{c.deliveryAddress}</strong>{c.deliveryNotes ? <><br />Notes: {c.deliveryNotes}</> : null}</p>
            {c.deliveryQuoteCents == null ? (
              <p className="text-[var(--dim)] mt-2">Delivery is priced per trip — no flat rate, no per-mile rate. The site owner is quoting the cost for this trip from the pickup and delivery addresses and notes entered. The quoted price will show here, and both buyer and seller agree to it before the haul is booked.</p>
            ) : c.deliveryBuyerAgreedAt && c.deliverySellerAgreedAt ? (
              <div className="mt-3">
                <p role="status" className="font-semibold text-green-600">✓ Delivery booked at the quoted price — both sides agreed {fmt(c.deliverySellerAgreedAt > c.deliveryBuyerAgreedAt ? c.deliverySellerAgreedAt : c.deliveryBuyerAgreedAt)}.</p>
                <p className="font-display text-3xl font-bold tabular mt-1">{moneyCents(c.deliveryQuoteCents)} <span className="text-base font-semibold text-[var(--dim)]">for the whole trip</span></p>
                <p className="text-[var(--dim)] mt-1">The site owner will personally arrange the haul and contact both sides to schedule it.</p>
              </div>
            ) : (
              <div className="mt-3">
                <p className="text-[11px] uppercase tracking-widest text-[var(--dim)]">Quoted delivery price — per trip{c.deliveryQuotedAt ? ` · quoted ${fmt(c.deliveryQuotedAt)}` : ""}</p>
                <p className="font-display text-4xl font-bold tabular leading-none mt-1">{moneyCents(c.deliveryQuoteCents)}</p>
                <p className="text-[var(--dim)] mt-1">One price for the whole trip, quoted by the site owner from the pickup and delivery addresses — no flat rate, no per-mile rate. Delivery is booked only when <em>both</em> sides agree to this price:</p>
                <div className="flex flex-col gap-2 mt-3">
                  {c.deliveryBuyerAgreedAt ? (
                    <p role="status" className="text-sm font-semibold text-green-600">✓ Buyer agreed to {moneyCents(c.deliveryQuoteCents)} — {fmt(c.deliveryBuyerAgreedAt)}</p>
                  ) : (
                    <button type="button" disabled={busy} onClick={() => { setActionErr(""); agreeDeliveryMut.mutate("buyer"); }} className="py-2.5 rounded-xl bg-[var(--text)] text-[var(--bg)] font-display text-lg font-bold uppercase disabled:opacity-50" aria-label={`Buyer agrees to delivery at ${moneyCents(c.deliveryQuoteCents)}`}>
                      Buyer: agree to delivery at {moneyCents(c.deliveryQuoteCents)}
                    </button>
                  )}
                  {c.deliverySellerAgreedAt ? (
                    <p role="status" className="text-sm font-semibold text-green-600">✓ Seller agreed to {moneyCents(c.deliveryQuoteCents)} — {fmt(c.deliverySellerAgreedAt)}</p>
                  ) : (
                    <button type="button" disabled={busy} onClick={() => { setActionErr(""); agreeDeliveryMut.mutate("seller"); }} className="py-2.5 rounded-xl bg-[var(--text)] text-[var(--bg)] font-display text-lg font-bold uppercase disabled:opacity-50" aria-label={`Seller agrees to delivery at ${moneyCents(c.deliveryQuoteCents)}`}>
                      Seller: agree to delivery at {moneyCents(c.deliveryQuoteCents)}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : (
          <form onSubmit={(e: FormEvent) => { e.preventDefault(); setActionErr(""); deliveryMut.mutate(); }} className="mt-2">
            <p className="text-sm">Skip the pickup run — the site owner will personally arrange delivery from the seller to the buyer. Delivery is priced per trip: no flat rate and no per-mile rate. The owner quotes the cost for the trip from the pickup and delivery addresses and the notes you enter, and that quoted price is shown to both buyer and seller here before either side agrees to delivery.</p>
            <div className="grid sm:grid-cols-2 gap-3 mt-3">
              <div><label htmlFor="dlv-address" className={labelCls}>Delivery address (where the {itemWord} goes)</label><input id="dlv-address" required minLength={5} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Street, city, state" className={inputCls} /></div>
              <div><label htmlFor="dlv-notes" className={labelCls}>Notes (optional)</label><input id="dlv-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Timing, gate, does it roll…" className={inputCls} /></div>
            </div>
            <button type="submit" disabled={busy} className="mt-3 px-6 py-2.5 rounded-xl border-2 border-[var(--text)] font-display text-lg font-bold uppercase disabled:opacity-50" aria-label="Request delivery arranged by the site owner">
              {deliveryMut.isPending ? "Sending…" : "Arrange delivery"}
            </button>
          </form>
        )}
      </div>

      {actionErr && <p role="alert" className="mt-3 text-sm font-semibold text-[var(--danger)]">{actionErr}</p>}
    </section>
  );
}

function OwnerLoginForm() {
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey: ["ownerStatus"], queryFn: () => api.ownerStatus() });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const isSetup = status.data && !status.data.ownerExists;
  const mut = useMutation({
    mutationFn: () =>
      isSetup ? api.ownerSetup({ email: email.trim(), password }) : api.ownerLogin({ email: email.trim(), password }),
    onSuccess: () => {
      setDone(isSetup ? "Owner account created — you are now logged in." : "Logged in as the site owner.");
      queryClient.invalidateQueries({ queryKey: ["ownerStatus"] });
      queryClient.invalidateQueries({ queryKey: ["ownerContact"] });
      queryClient.invalidateQueries({ queryKey: ["ownerMessages"] });
      queryClient.invalidateQueries({ queryKey: ["deliveryRequests"] });
    },
    onError: (e) => setErr(e instanceof Error ? e.message : "Login failed."),
  });
  const inputCls = "mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base";
  const labelCls = "text-xs font-semibold uppercase tracking-widest text-[var(--dim)]";
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); setErr(""); setDone(""); mut.mutate(); }} className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 sm:p-5">
      <h3 className="font-display text-2xl font-bold uppercase">{isSetup ? "Set up the owner account" : "Owner login"}</h3>
      <p className="text-sm text-[var(--dim)] mt-1">
        {isSetup
          ? "No owner account exists yet. Create it here — this email and password are how the site owner signs in to see fee notices, delivery quotes, and owner settings. (On the original site this was automatic; on the public site the owner signs in.)"
          : "Fee notices carry both parties' contact info, so this tab is visible only to the site owner. Log in with the owner email and password."}
      </p>
      <div className="grid sm:grid-cols-2 gap-3 mt-3">
        <div><label htmlFor="ol-email" className={labelCls}>Owner email</label><input id="ol-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" className={inputCls} /></div>
        <div><label htmlFor="ol-password" className={labelCls}>Password (8+ characters)</label><input id="ol-password" type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} className={inputCls} /></div>
      </div>
      {err && <p role="alert" className="mt-2 text-sm font-semibold text-[var(--danger)]">{err}</p>}
      {done && <p role="status" className="mt-2 text-sm font-semibold text-green-600">{done}</p>}
      <button type="submit" disabled={mut.isPending || status.isPending} className="mt-3 px-6 py-2.5 rounded-xl bg-[var(--accent-strong)] text-black font-display text-xl font-bold uppercase disabled:opacity-50">
        {mut.isPending ? "Working…" : isSetup ? "Create owner account" : "Log in"}
      </button>
    </form>
  );
}

// "Contact us" — public form. Anyone can write in about a listing, a
// payment or invoice, pickup or delivery, their account or bidding, or
// anything else. The message is stored and emailed to the owner; the
// owner's phone and email are shown below for anyone who'd rather
// reach out directly.
function ContactView() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [topic, setTopic] = useState<(typeof CONTACT_TOPICS)[number]>(CONTACT_TOPICS[0]);
  const [listingRef, setListingRef] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const contact = useQuery({ queryKey: ["ownerContact"], queryFn: () => api.getOwnerContact({}) });
  const inputCls = "mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base";
  const labelCls = "text-xs font-semibold uppercase tracking-widest text-[var(--dim)]";

  async function submit(e: FormEvent) {
    e.preventDefault();
    const trimmed = message.trim();
    if (trimmed.length < 10) { setMsg({ kind: "err", text: "Tell us a little more — at least 10 characters." }); return; }
    if (trimmed.length > 2000) { setMsg({ kind: "err", text: "Keep it under 2,000 characters." }); return; }
    setBusy(true);
    setMsg(null);
    try {
      await api.submitContactMessage({
        senderName: name.trim(), senderEmail: email.trim(), topic,
        listingRef: listingRef.trim() || undefined, message: trimmed,
      });
      setSent(true);
      setMsg({ kind: "ok", text: "Thanks — your message is on its way and we'll get back to you." });
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : "Couldn't send your message — try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pb-10">
      <h2 className="font-display text-4xl font-bold uppercase leading-none">Contact us</h2>
      <p className="text-sm text-[var(--dim)] mt-2">Something wrong with a listing, a payment, or a pickup — or anything else at all? Send us a message and we'll get back to you.</p>

      {sent ? (
        <div className="py-12 text-center bg-[var(--surface)] border border-dashed border-[var(--border)] rounded-2xl mt-4 px-6">
          <p className="font-display text-3xl font-bold uppercase">Message sent</p>
          <p className="text-[var(--dim)] mt-2">Thanks — your message is on its way and we'll get back to you.</p>
        </div>
      ) : (
        <form onSubmit={submit} className="max-w-lg mt-4 flex flex-col gap-3">
          <div>
            <label htmlFor="contact-name" className={labelCls}>Your name</label>
            <input id="contact-name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" autoComplete="name" maxLength={80} className={inputCls} />
          </div>
          <div>
            <label htmlFor="contact-email" className={labelCls}>Your email</label>
            <input id="contact-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" maxLength={160} className={inputCls} />
          </div>
          <div>
            <label htmlFor="contact-topic" className={labelCls}>What's this about?</label>
            <select id="contact-topic" value={topic} onChange={(e) => setTopic(e.target.value as (typeof CONTACT_TOPICS)[number])} className={inputCls}>
              {CONTACT_TOPICS.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="contact-listing" className={labelCls}>Listing link or number <span className="normal-case tracking-normal">(optional)</span></label>
            <input id="contact-listing" value={listingRef} onChange={(e) => setListingRef(e.target.value)} placeholder="Paste a listing link or number, if it's about one" maxLength={200} className={inputCls} />
          </div>
          <div>
            <label htmlFor="contact-message" className={labelCls}>Your message</label>
            <textarea id="contact-message" required value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Tell us what's going on…" rows={6} maxLength={2000} className={`${inputCls} resize-y`} />
            <p className="text-xs text-[var(--dim)] mt-1">{message.trim().length} / 2,000 characters · at least 10</p>
          </div>
          {msg && <p role={msg.kind === "err" ? "alert" : "status"} className={`text-sm font-semibold ${msg.kind === "err" ? "text-[var(--danger)]" : "text-green-600"}`}>{msg.text}</p>}
          <div>
            <button type="submit" disabled={busy} className="px-6 py-2.5 rounded-xl bg-[var(--accent-strong)] text-black font-display text-xl font-bold uppercase disabled:opacity-50">
              {busy ? "Sending…" : "Send message"}
            </button>
          </div>
        </form>
      )}

      {contact.data?.isSet && (
        <div className="max-w-lg mt-8 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 sm:p-5">
          <h3 className="font-display text-2xl font-bold uppercase">Prefer to reach us directly?</h3>
          <p className="text-sm text-[var(--dim)] mt-1">
            {contact.data.ownerName ? <>{contact.data.ownerName} · </> : null}
            {contact.data.ownerPhone ? <a href={`tel:${contact.data.ownerPhone.replace(/[^+\d]/g, "")}`} className="font-semibold underline underline-offset-4">{contact.data.ownerPhone}</a> : null}
            {contact.data.ownerPhone && contact.data.ownerEmail ? " · " : null}
            {contact.data.ownerEmail ? <a href={`mailto:${contact.data.ownerEmail}`} className="font-semibold underline underline-offset-4">{contact.data.ownerEmail}</a> : null}
          </p>
        </div>
      )}
    </div>
  );
}

// Owner inbox section for the public "Contact us" messages: newest
// first, with a mark-as-handled action that stamps read_at.
function ContactMessagesPanel() {
  const queryClient = useQueryClient();
  const contactMsgs = useQuery({
    queryKey: ["contactMessages"],
    queryFn: () => api.listContactMessages({}),
    refetchInterval: 15000,
  });
  const markMut = useMutation({
    mutationFn: (id: number) => api.markContactMessageRead({ id }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["contactMessages"] }),
  });
  const fmt = (iso: string) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const unread = (contactMsgs.data?.messages ?? []).filter((m) => !m.readAt).length;

  return (
    <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 sm:p-5">
      <h3 className="font-display text-2xl font-bold uppercase">Contact messages{unread > 0 ? ` — ${unread} new` : ""}</h3>
      <p className="text-sm text-[var(--dim)] mt-1">Messages from the Contact page, newest first. Mark one handled once you've dealt with it.</p>
      {contactMsgs.isPending ? <p className="py-6 text-center text-[var(--dim)]">Loading contact messages…</p>
        : contactMsgs.error ? <p className="py-6 text-center text-[var(--danger)]">Couldn't load contact messages. <button type="button" className="underline" onClick={() => contactMsgs.refetch()} aria-label="Retry loading contact messages">Retry</button></p>
        : !contactMsgs.data || contactMsgs.data.messages.length === 0 ? (
          <p className="py-6 text-center text-[var(--dim)]">No contact messages yet — the first one from the Contact page will land here.</p>
        ) : (
          <div className="flex flex-col gap-3 mt-3">
            {contactMsgs.data.messages.map((m) => (
              <article key={m.id} className={`border rounded-2xl p-4 ${m.readAt ? "border-[var(--border)]" : "border-[var(--accent-strong)]"}`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold">{m.senderName} · <a href={`mailto:${m.senderEmail}`} className="underline underline-offset-4 break-all">{m.senderEmail}</a></p>
                    <p className="text-xs text-[var(--dim)] mt-0.5">{m.topic}{m.listingRef ? ` · Listing: ${m.listingRef}` : ""} · {fmt(m.createdAt)}</p>
                  </div>
                  {m.readAt ? (
                    <span className="text-[11px] font-bold uppercase tracking-widest px-2.5 py-1 rounded-full bg-[var(--surface2)] border border-[var(--border)]">Handled</span>
                  ) : (
                    <button type="button" onClick={() => markMut.mutate(m.id)} disabled={markMut.isPending} className="text-[11px] font-bold uppercase tracking-widest px-2.5 py-1 rounded-full bg-[var(--accent-strong)] text-black disabled:opacity-50">
                      Mark handled
                    </button>
                  )}
                </div>
                <p className="text-sm mt-2 whitespace-pre-wrap break-words">{m.message}</p>
              </article>
            ))}
          </div>
        )}
    </div>
  );
}

function MessagesView({ onOpenListing }: { onOpenListing: (id: number) => void }) {
  const [tab, setTab] = useState<"mine" | "owner">("mine");
  const [code, setCode] = useState("");
  const contact = useQuery({ queryKey: ["ownerContact"], queryFn: () => api.getOwnerContact({}) });
  const isOwner = contact.data?.isOwner === true;
  const mine = useQuery({
    queryKey: ["myMessages", { code }],
    queryFn: () => api.listMyMessages({ accessCode: code }),
    enabled: tab === "mine" && code.trim().length >= 6,
  });
  const owner = useQuery({
    queryKey: ["ownerMessages"],
    queryFn: () => api.listOwnerMessages({}),
    enabled: tab === "owner" && isOwner,
    refetchInterval: 15000,
  });
  const inputCls = "mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base";
  const labelCls = "text-xs font-semibold uppercase tracking-widest text-[var(--dim)]";

  return (
    <div className="pb-10">
      <h2 className="font-display text-4xl font-bold uppercase leading-none">Messages</h2>
      <p className="text-sm text-[var(--dim)] mt-2">When an auction is won, the buyer is invoiced by email with a Stripe pay link (winning bid + buyer fee + a 2.9% + $0.30 administrative fee — Stripe account in live mode, real card payments), buyer and seller get each other's contact info, and the site owner gets the win + fee message as well. Enter a sale's access code below to see its messages and its checkout — pay the invoice by card on Stripe, confirm the pickup (both sides), or arrange delivery through the owner (priced per trip: the owner quotes the cost, and both sides see and agree to the quoted price before the haul is booked).</p>
      <div className="flex flex-wrap gap-2 mt-4" role="tablist" aria-label="Message inboxes">
        <button type="button" role="tab" aria-selected={tab === "mine"} onClick={() => setTab("mine")} className={`px-4 py-2 rounded-full font-display text-lg font-semibold uppercase tracking-wide ${tab === "mine" ? "bg-[var(--text)] text-[var(--bg)]" : "bg-[var(--surface)] border border-[var(--border)]"}`}>My messages</button>
        <button type="button" role="tab" aria-selected={tab === "owner"} onClick={() => setTab("owner")} className={`px-4 py-2 rounded-full font-display text-lg font-semibold uppercase tracking-wide ${tab === "owner" ? "bg-[var(--text)] text-[var(--bg)]" : "bg-[var(--surface)] border border-[var(--border)]"}`}>Owner — fees &amp; settings</button>
      </div>

      {tab === "mine" ? (
        <div className="mt-4">
          <div className="max-w-md">
            <label htmlFor="msg-code" className={labelCls}>Sale access code — from your win text or email</label>
            <input id="msg-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. K7QX2M9P" autoCapitalize="characters" className={`${inputCls} uppercase tracking-widest`} aria-describedby="msg-code-note" />
            <p id="msg-code-note" className="text-xs text-[var(--dim)] mt-1">Each sale's win text and email carries an 8-letter access code for that sale. It keeps the other side's contact info private — a phone number or email alone can't pull up anyone's messages.</p>
          </div>
          {code.trim().length < 6 ? (
            <p className="py-10 text-center text-[var(--dim)]">Enter the access code from your win text or email, and that sale's messages will show up here.</p>
          ) : mine.isPending ? <p className="py-10 text-center text-[var(--dim)]">Loading the sale's messages…</p>
            : mine.error ? <p className="py-10 text-center text-[var(--danger)]">Couldn't load messages. <button type="button" className="underline" onClick={() => mine.refetch()} aria-label="Retry loading messages">Retry</button></p>
            : !mine.data || mine.data.messages.length === 0 ? (
              <div className="py-12 text-center bg-[var(--surface)] border border-dashed border-[var(--border)] rounded-2xl mt-4 px-6">
                <p className="font-display text-3xl font-bold uppercase">No sale found for that code</p>
                <p className="text-[var(--dim)] mt-2">Check the code in your win text or email and try again — codes are 8 characters, letters and numbers.</p>
              </div>
            ) : (
              <>
                <CheckoutPanel code={code.trim()} />
                <div className="flex flex-col gap-3 mt-4">
                  {mine.data.messages.map((m) => <MessageCard key={m.id} m={m} onOpen={() => onOpenListing(m.listingId)} />)}
                </div>
              </>
            )}
        </div>
      ) : contact.isPending ? <p className="py-10 text-center text-[var(--dim)]">Checking owner access…</p>
      : !isOwner ? (
        <div className="mt-4 flex flex-col gap-4">
          <OwnerLoginForm />
          <div className="py-8 text-center bg-[var(--surface)] border border-dashed border-[var(--border)] rounded-2xl px-6">
            <p className="font-display text-3xl font-bold uppercase">Owner only</p>
            <p className="text-[var(--dim)] mt-2 max-w-md mx-auto">Fee notices carry both parties' contact info, so this tab — and the owner's contact settings — are visible only to the site owner after logging in above.</p>
          </div>
        </div>
      ) : (
        <div className="mt-4 flex flex-col gap-4">
          <OwnerSettingsForm />
          <AlertSubscriberCount />
          <DeliveryRequestsPanel />
          <ContactMessagesPanel />
          {owner.isPending ? <p className="py-8 text-center text-[var(--dim)]">Loading fee notices…</p>
            : owner.error ? <p className="py-8 text-center text-[var(--danger)]">Couldn't load fee notices. <button type="button" className="underline" onClick={() => owner.refetch()} aria-label="Retry loading fee notices">Retry</button></p>
            : !owner.data || owner.data.messages.length === 0 ? (
              <div className="py-12 text-center bg-[var(--surface)] border border-dashed border-[var(--border)] rounded-2xl px-6">
                <p className="font-display text-3xl font-bold uppercase">No sales yet</p>
                <p className="text-[var(--dim)] mt-2">The first time a car or item sells, the win message and the fee notice (selling is free · buyer fee — cars 5% under $5,000 / 2.5% at $5,000+, Marketplace items 2.5% — plus a 2.9% + $0.30 administrative fee) are texted and emailed to the owner contact above, and copies land here — along with invoice, pickup, payout, and delivery updates.</p>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                {owner.data.messages.map((m) => <MessageCard key={m.id} m={m} onOpen={() => onOpenListing(m.listingId)} />)}
              </div>
            )}
        </div>
      )}
    </div>
  );
}

// "See my bids" — no accounts. The bidder enters the email they bid
// with, gets a 6-digit code by email, and sees their bids: what they
// bid, the current high bid, whether they're winning, and the outcome
// once the auction ends.
function MyBidsView({ onOpenListing }: { onOpenListing: (id: number) => void }) {
  const now = useNow();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [bids, setBids] = useState<any[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const inputCls = "mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base";
  const labelCls = "text-xs font-semibold uppercase tracking-widest text-[var(--dim)]";

  async function requestCode(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.requestBidLookup({ email: email.trim() });
      if (r.retryAfterSec) {
        setMsg({ kind: "err", text: `A code was just sent — wait ${r.retryAfterSec} seconds before asking for another.` });
      } else {
        setStep("code");
        setMsg({ kind: "ok", text: `Code sent to ${email.trim()} — check your inbox (and spam). It expires in 15 minutes.` });
      }
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : "Couldn't send the code." });
    } finally {
      setBusy(false);
    }
  }

  async function fetchBids(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.getMyBids({ email: email.trim(), code: code.trim() });
      setBids(r.bids);
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : "Couldn't load your bids." });
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setStep("email");
    setCode("");
    setBids(null);
    setMsg(null);
  }

  function statusLine(b: any) {
    if (!b.isEnded) {
      const cd = countdown(b.endsAt, now);
      return b.amHighBidder
        ? <span className="font-semibold">You're winning ✓ · {cd.label} left</span>
        : <span className="font-semibold">Outbid — current bid is {money(b.currentBid ?? 0)} · {cd.label} left</span>;
    }
    if (b.outcome === "won") return <span className="font-semibold">You won! Check Messages for your invoice.</span>;
    if (b.outcome === "lost") return <span className="font-semibold">Sold to someone else.</span>;
    if (b.outcome === "reserve_not_met") return <span className="font-semibold">Reserve not met — didn't sell.</span>;
    if (b.outcome === "no_sale") return <span className="font-semibold">Didn't sell.</span>;
    return <span className="font-semibold">Ended — result coming.</span>;
  }

  return (
    <div className="pb-10">
      <h2 className="font-display text-4xl font-bold uppercase leading-none">See my bids</h2>
      <p className="text-sm text-[var(--dim)] mt-2">No account needed. Enter the email you bid with and we'll send you a 6-digit code — that keeps anyone else from looking up your bids.</p>

      {bids === null ? (
        <div className="max-w-md mt-4">
          {step === "email" ? (
            <form onSubmit={requestCode}>
              <label htmlFor="mybids-email" className={labelCls}>Email you bid with</label>
              <input id="mybids-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" className={inputCls} />
              <button type="submit" disabled={busy} className="mt-3 px-5 py-2.5 rounded-xl bg-[var(--accent-strong)] text-black font-display text-lg font-bold uppercase disabled:opacity-50">
                {busy ? "Sending…" : "Email me a code"}
              </button>
            </form>
          ) : (
            <form onSubmit={fetchBids}>
              <label htmlFor="mybids-code" className={labelCls}>6-digit code from your email</label>
              <input id="mybids-code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="123456" inputMode="numeric" autoComplete="one-time-code" className={`${inputCls} tracking-[0.3em]`} />
              <div className="flex flex-wrap items-center gap-3 mt-3">
                <button type="submit" disabled={busy || code.trim().length !== 6} className="px-5 py-2.5 rounded-xl bg-[var(--accent-strong)] text-black font-display text-lg font-bold uppercase disabled:opacity-50">
                  {busy ? "Loading…" : "See my bids"}
                </button>
                <button type="button" onClick={reset} className="text-sm font-semibold underline underline-offset-4">Use a different email</button>
              </div>
            </form>
          )}
          {msg && <p className={`mt-3 text-sm ${msg.kind === "err" ? "text-[var(--danger)]" : ""}`}>{msg.text}</p>}
        </div>
      ) : bids.length === 0 ? (
        <div className="py-12 text-center bg-[var(--surface)] border border-dashed border-[var(--border)] rounded-2xl mt-4 px-6">
          <p className="font-display text-3xl font-bold uppercase">No bids yet for that email</p>
          <p className="text-[var(--dim)] mt-2">Make sure it's the same email you used when you placed the bid — that's the one your bids are filed under.</p>
          <button type="button" onClick={reset} className="mt-4 text-sm font-semibold underline underline-offset-4">Try a different email</button>
        </div>
      ) : (
        <div className="mt-4">
          <button type="button" onClick={reset} className="text-sm font-semibold underline underline-offset-4 mb-3">Look up a different email</button>
          <div className="flex flex-col gap-3">
            {bids.map((b) => (
              <button key={`${b.listingId}-${b.myBidAt}`} type="button" onClick={() => onOpenListing(b.listingId)} className="text-left bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden flex gap-0 hover:border-[var(--accent-strong)]" aria-label={`View ${b.car}`}>
                {b.imageUrl ? (
                  <img src={b.imageUrl} alt="" className="w-28 sm:w-40 shrink-0 object-cover" loading="lazy" />
                ) : (
                  <span className="w-28 sm:w-40 shrink-0 bg-[#1c1d20] text-[#f4f1ea] flex items-center justify-center font-display font-bold text-xl">{b.car.split(" ")[0]}</span>
                )}
                <span className="p-3 sm:p-4 min-w-0">
                  <span className="block font-display text-xl sm:text-2xl font-bold uppercase leading-tight truncate">{b.car}</span>
                  <span className="block text-xs text-[var(--dim)] mt-0.5">{b.location} · Your bid {money(b.myBid)}</span>
                  <span className="block text-sm mt-1.5">{statusLine(b)}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function App() {
  const now = useNow();
  const [filter, setFilter] = useState<"live" | "ending" | "ended" | "watched" | "all">("live");
  const [search, setSearch] = useState("");
  const [condition, setCondition] = useState("");
  // Marketplace category browse filter ("All categories" = no filter).
  // Cars have no categories, so this only applies on the Marketplace side.
  const [category, setCategory] = useState("");
  const [sort, setSort] = useState<"ending" | "price_low" | "price_high" | "newest">("ending");
  const [view, setView] = useState<AppView>(() => viewFromPath(window.location.pathname));
  // Which side of the site is showing: cars, or the Marketplace
  // (miscellaneous non-car items). The toggle in the header switches
  // it, and the URL carries it for section pages (/marketplace/...).
  // A deep link to /listing/:id starts on the car side until the
  // listing loads and reports its own side (DetailView onListingSide).
  const [side, setSide] = useState<Side>(() => sideFromPath(window.location.pathname));
  // Shown on the floor when a listing link didn't resolve.
  const [notFoundNotice, setNotFoundNotice] = useState(false);
  const [depositReturn, setDepositReturn] = useState<{ sessionId: string; listingId: number } | { cancelled: true; listingId: number } | null>(null);
  // Which marketplace section the floor is showing. Detail/sell/messages/
  // mybids views aren't sections — the floor query just isn't used there.
  const section: SectionView["kind"] = view.kind === "forsale" || view.kind === "steals" || view.kind === "trades" ? view.kind : "floor";

  // Navigation keeps the URL in sync with the view: a listing pushes
  // /listing/:id, a section pushes its page URL, everything else is "/".
  // Browser back/forward (popstate) re-reads the URL and shows the
  // matching view.
  function goTo(next: AppView, sideOverride?: Side) {
    setView(next);
    const url = pathForView(next, sideOverride ?? side);
    if (window.location.pathname !== url) window.history.pushState({}, "", url);
    window.scrollTo({ top: 0 });
  }
  function openListing(id: number) {
    setNotFoundNotice(false);
    goTo({ kind: "detail", id });
  }
  function goHome() {
    goTo({ kind: "floor" });
  }
  // The Cars | Marketplace toggle: switch sides and land on the other
  // side's matching section (Steals & Deals is cars-only, so it falls
  // back to the Marketplace floor).
  function toggleSide() {
    const nextSide: Side = side === "car" ? "marketplace" : "car";
    setSide(nextSide);
    setCondition("");
    setCategory("");
    setSearch("");
    const target: AppView = view.kind === "forsale" || view.kind === "trades" || view.kind === "sell" || view.kind === "contact" ? view : { kind: "floor" };
    goTo(target, nextSide);
  }
  function goToView(kind: "sell" | "messages" | "mybids" | "forsale" | "steals" | "trades" | "contact" | "shop" | "giveaway") {
    goTo({ kind });
  }
  useEffect(() => {
    const onPop = () => {
      setNotFoundNotice(false);
      setView(viewFromPath(window.location.pathname));
      setSide(sideFromPath(window.location.pathname));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Returning from the $10 deposit checkout: open the listing so
  // DetailView can confirm the deposit (and place the pending bid).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const dep = params.get("deposit");
    const listingId = Number(params.get("listing"));
    if (!dep || !Number.isFinite(listingId) || listingId <= 0) return;
    if (dep === "success" && params.get("session_id")) {
      setDepositReturn({ sessionId: params.get("session_id")!, listingId });
      setView({ kind: "detail", id: listingId });
    } else if (dep === "cancelled") {
      setDepositReturn({ cancelled: true, listingId });
      setView({ kind: "detail", id: listingId });
    }
    window.history.replaceState({}, "", `/listing/${listingId}`);
  }, []);

  const sectionListingType = section === "forsale" ? "fixed" : section === "trades" ? "trade" : section === "steals" ? "all" : "auction";
  const auctions = useQuery({
    queryKey: ["auctions", { search, filter, condition, sort, section, side, category }],
    queryFn: () => api.listAuctions({ search, filter, condition, sort, listingType: sectionListingType, side, category }),
    refetchInterval: 15000,
  });
  const queryClient = useQueryClient();
  const watchMut = useMutation({
    mutationFn: (id: number) => api.toggleWatch({ listingId: id }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["auctions"] }),
  });

  // Steals & Deals is a price cut across auctions and fixed-price cars —
  // trade-only cars have no price, so they never qualify.
  const listings = useMemo(() => {
    const all = auctions.data?.listings ?? [];
    if (section !== "steals") return all;
    return all.filter((l) => (l.listingType ?? "auction") !== "trade" && (l.currentBid ?? l.startingPrice) <= STEALS_MAX_PRICE);
  }, [auctions.data, section]);
  const stats = auctions.data?.stats;
  const featured = useMemo(() => (section === "floor" && filter === "live" && !search ? listings[0] : undefined), [listings, filter, search, section]);
  const gridListings = featured ? listings.slice(1) : listings;

  const tabs: { key: typeof filter; label: string }[] = [
    { key: "live", label: "Live now" }, { key: "ending", label: "Ending < 24h" }, { key: "watched", label: "Watchlist" }, { key: "ended", label: "Ended" }, { key: "all", label: "All" },
  ];

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <header className="sticky top-0 z-20 bg-[#111214] text-[#f4f1ea] pt-safe shadow-md">
        <div className="max-w-6xl mx-auto px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
          <button type="button" onClick={goHome} className="text-left min-w-0" aria-label="Go to the auction floor">
            <span className="font-display text-2xl sm:text-3xl font-bold uppercase tracking-wide leading-none">Auction<span className="text-[var(--accent-strong)]">Floor</span></span>
            <span className="block text-[10px] sm:text-[11px] uppercase tracking-[0.2em] text-[#a39d90]">{side === "marketplace" ? "Tools, parts & more · Open to everyone" : "Cars · Open to everyone"}</span>
          </button>
          <div className="flex rounded-xl border border-[#f4f1ea]/40 overflow-hidden shrink-0 order-3 sm:order-none w-full sm:w-auto" role="tablist" aria-label="Switch between cars and Marketplace">
            <button type="button" role="tab" aria-selected={side === "car"} onClick={() => { if (side !== "car") toggleSide(); }} className={`flex-1 sm:flex-none px-3 sm:px-4 py-2.5 font-display text-lg sm:text-xl font-bold uppercase ${side === "car" ? "bg-[var(--accent-strong)] text-black" : "text-[#f4f1ea]"}`}>
              Cars
            </button>
            <button type="button" role="tab" aria-selected={side === "marketplace"} onClick={() => { if (side !== "marketplace") toggleSide(); }} className={`flex-1 sm:flex-none px-3 sm:px-4 py-2.5 font-display text-lg sm:text-xl font-bold uppercase ${side === "marketplace" ? "bg-[var(--accent-strong)] text-black" : "text-[#f4f1ea]"}`}>
              Marketplace
            </button>
          </div>
          <div className="shrink-0 flex items-center gap-2">
            <button type="button" onClick={() => goToView("shop")} className="px-3 sm:px-4 py-2.5 rounded-xl border border-[#f4f1ea]/40 text-[#f4f1ea] font-display text-lg sm:text-xl font-bold uppercase whitespace-nowrap" aria-label="Shop the Faith Line">Shop</button>
            <button type="button" onClick={() => goToView("giveaway")} className="px-3 sm:px-4 py-2.5 rounded-xl border border-[#f4f1ea]/40 text-[#f4f1ea] font-display text-lg sm:text-xl font-bold uppercase whitespace-nowrap" aria-label="See the giveaway">Giveaway</button>
            <button type="button" onClick={() => goToView("mybids")} className="px-3 sm:px-4 py-2.5 rounded-xl border border-[#f4f1ea]/40 text-[#f4f1ea] font-display text-lg sm:text-xl font-bold uppercase whitespace-nowrap" aria-label="See my bids">
              My bids
            </button>
            <button type="button" onClick={() => goToView("messages")} className="px-3 sm:px-4 py-2.5 rounded-xl border border-[#f4f1ea]/40 text-[#f4f1ea] font-display text-lg sm:text-xl font-bold uppercase whitespace-nowrap" aria-label="Open messages">
              Messages
            </button>
            <button type="button" onClick={() => goToView("contact")} className="px-3 sm:px-4 py-2.5 rounded-xl border border-[#f4f1ea]/40 text-[#f4f1ea] font-display text-lg sm:text-xl font-bold uppercase whitespace-nowrap" aria-label="Contact us">
              Contact
            </button>
            <button type="button" onClick={() => goToView("sell")} className="px-3 sm:px-4 py-2.5 rounded-xl bg-[var(--accent-strong)] text-black font-display text-lg sm:text-xl font-bold uppercase whitespace-nowrap" aria-label={side === "marketplace" ? "List an item — sell or auction it, or trade it" : "Sell a car — list it for auction, sale, or trade"}>
              {side === "marketplace" ? "+ List an item" : "+ Sell a car"}
            </button>
          </div>
        </div>
      </header>
      <PromoBanner onShop={() => goToView("shop")} onGiveaway={() => goToView("giveaway")} />

      <main className="max-w-6xl mx-auto px-4 py-4">
        {view.kind === "shop" ? (
          <div>
            <button type="button" onClick={goHome} className="text-sm font-semibold underline underline-offset-4 mb-3" aria-label="Back to auctions">← Back to auctions</button>
            <ShopView onGiveaway={() => goToView("giveaway")} />
          </div>
        ) : view.kind === "giveaway" ? (
          <div>
            <button type="button" onClick={goHome} className="text-sm font-semibold underline underline-offset-4 mb-3" aria-label="Back to auctions">← Back to auctions</button>
            <GiveawayView onShop={() => goToView("shop")} />
          </div>
        ) : view.kind === "detail" ? (
          <DetailView key={view.id} id={view.id} now={now} onClose={goHome} onOpenListing={openListing} onNotFound={() => { setNotFoundNotice(true); goTo({ kind: "floor" }); }} depositReturn={depositReturn && depositReturn.listingId === view.id ? depositReturn : null} onListingSide={(s) => setSide(s)} />
        ) : view.kind === "mybids" ? (
          <div>
            <button type="button" onClick={goHome} className="text-sm font-semibold underline underline-offset-4 mb-3" aria-label="Back to auctions">← Back to auctions</button>
            <MyBidsView onOpenListing={openListing} />
          </div>
        ) : view.kind === "messages" ? (
          <div>
            <button type="button" onClick={goHome} className="text-sm font-semibold underline underline-offset-4 mb-3" aria-label="Back to auctions">← Back to auctions</button>
            <MessagesView onOpenListing={openListing} />
          </div>
        ) : view.kind === "contact" ? (
          <div>
            <button type="button" onClick={goHome} className="text-sm font-semibold underline underline-offset-4 mb-3" aria-label="Back to auctions">← Back to auctions</button>
            <ContactView />
          </div>
        ) : view.kind === "sell" ? (
          <div>
            <button type="button" onClick={goHome} className="text-sm font-semibold underline underline-offset-4 mb-3" aria-label="Back to auctions">← Back to auctions</button>
            <SellForm key={side} side={side} onDone={openListing} />
          </div>
        ) : (
          <>
            <nav className="flex gap-2 overflow-x-auto pb-1 -mx-4 px-4 mb-4" aria-label="Marketplace sections">
              {((side === "marketplace"
                ? [["floor", "Auctions"], ["forsale", "For Sale"], ["trades", "Trades Only"]]
                : [["floor", "Auctions"], ["forsale", "For Sale"], ["steals", "Steals & Deals"], ["trades", "Trades Only"]]) as Array<readonly [SectionView["kind"], string]>).map(([key, label]) => (
                <button key={key} type="button" aria-current={section === key ? "page" : undefined} onClick={() => (key === "floor" ? goHome() : goToView(key))} className={`shrink-0 px-4 py-2 rounded-full font-display text-lg font-semibold uppercase tracking-wide ${section === key ? "bg-[var(--text)] text-[var(--bg)]" : "bg-[var(--surface)] border border-[var(--border)]"}`}>
                  {label}
                </button>
              ))}
            </nav>
            {side === "marketplace" && (
              <div className="flex gap-2 overflow-x-auto pb-1 -mx-4 px-4 mb-4" role="tablist" aria-label="Browse Marketplace by category">
                {["", ...MARKETPLACE_CATEGORIES].map((c) => (
                  <button key={c || "all"} type="button" role="tab" aria-selected={category === c} onClick={() => setCategory(c)} className={`shrink-0 px-4 py-2 rounded-full font-display text-lg font-semibold uppercase tracking-wide ${category === c ? "bg-[var(--text)] text-[var(--bg)]" : "bg-[var(--surface)] border border-[var(--border)]"}`}>
                    {c || "All categories"}
                  </button>
                ))}
              </div>
            )}
            {section !== "floor" && (
              <div className="mb-4">
                <h1 className="font-display text-3xl sm:text-4xl font-bold uppercase leading-none">{section === "forsale" ? "For Sale" : section === "steals" ? "Steals & Deals" : "Trades Only"}</h1>
                <p className="text-sm text-[var(--dim)] mt-1">{section === "forsale" ? "Set price, no auction — buy it now at the listed price." : section === "steals" ? `Every live car at ${money(STEALS_MAX_PRICE)} or less — auctions and fixed-price cars.` : "No cash price — offer something in trade and work it out with the seller."}</p>
              </div>
            )}
            {notFoundNotice && (
              <div role="status" className="mb-4 flex items-start justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
                <p className="text-sm"><strong>That listing isn't here anymore</strong> — it may have ended or been removed. Here are the {side === "marketplace" ? "items" : "cars"} on the floor now.</p>
                <button type="button" onClick={() => setNotFoundNotice(false)} aria-label="Dismiss this message" className="text-lg leading-none shrink-0">×</button>
              </div>
            )}
            {stats && (
              <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-[var(--dim)] mb-4" aria-label="Marketplace totals">
                <span><strong className="text-[var(--text)] font-display text-xl">{stats.live}</strong> live</span>
                <span><strong className="text-[var(--text)] font-display text-xl">{stats.totalBids}</strong> bids placed</span>
                <span><strong className="text-[var(--text)] font-display text-xl">{stats.ended}</strong> sold / ended</span>
                <span><strong className="text-[var(--text)] font-display text-xl">{stats.watched}</strong> watched</span>
              </div>
            )}

            <div className="flex gap-2 overflow-x-auto pb-1 -mx-4 px-4" role="tablist" aria-label="Auction filters">
              {tabs.map((t) => (
                <button key={t.key} type="button" role="tab" aria-selected={filter === t.key} onClick={() => setFilter(t.key)} className={`shrink-0 px-4 py-2 rounded-full font-display text-lg font-semibold uppercase tracking-wide ${filter === t.key ? "bg-[var(--text)] text-[var(--bg)]" : "bg-[var(--surface)] border border-[var(--border)]"}`}>
                  {t.label}
                </button>
              ))}
            </div>

            <div className="grid sm:grid-cols-[1fr_180px_180px] gap-3 mt-3">
              <div>
                <label htmlFor="search" className="sr-only">Search {side === "marketplace" ? "items" : "cars"}</label>
                <input id="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={side === "marketplace" ? "Search items — e.g. drill, toolbox, Chattanooga" : "Search make, model, or town — e.g. Ford, Silverado, Chattanooga"} className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base" />
              </div>
              <div>
                <label htmlFor="cond-filter" className="sr-only">Filter by condition</label>
                <select id="cond-filter" value={condition} onChange={(e) => setCondition(e.target.value)} className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base">
                  <option value="">Any condition</option>
                  {(side === "marketplace" ? ITEM_CONDITIONS : CONDITIONS).map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="sort" className="sr-only">Sort auctions</label>
                <select id="sort" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base">
                  <option value="ending">Ending soonest</option>
                  <option value="price_low">Price: low to high</option>
                  <option value="price_high">Price: high to low</option>
                  <option value="newest">Newest listed</option>
                </select>
              </div>
            </div>

            <AlertSignup side={side} />

            {auctions.isPending ? <p className="py-16 text-center text-[var(--dim)]">Loading the floor…</p>
              : auctions.error ? <p className="py-16 text-center text-[var(--danger)]">Couldn't load auctions. <button type="button" className="underline" onClick={() => auctions.refetch()} aria-label="Retry loading auctions">Retry</button></p>
              : listings.length === 0 ? (
                <div className="py-14 text-center bg-[var(--surface)] border border-dashed border-[var(--border)] rounded-2xl mt-6 px-6">
                  <p className="font-display text-3xl font-bold uppercase">{filter === "watched" ? "Nothing on your watchlist yet" : filter === "ended" ? "No ended auctions yet" : section === "steals" ? "No steals right now" : section === "forsale" ? "Nothing for sale yet" : section === "trades" ? "No trades listed yet" : side === "marketplace" ? (category ? `No ${category} items yet` : "The marketplace is empty") : "The floor is empty"}</p>
                  <p className="text-[var(--dim)] mt-2 max-w-md mx-auto">{filter === "watched" ? `Tap ☆ Watch on any ${side === "marketplace" ? "item" : "car"} and it'll wait for you here.` : section === "floor" ? `No ${side === "marketplace" ? "items" : "cars"} match right now. Be the first to put one on the block — listing is free and takes about two minutes.` : `No ${side === "marketplace" ? "items" : "cars"} match right now. List one yourself — it's free and takes about two minutes.`}</p>
                  {filter !== "watched" && <button type="button" onClick={() => goToView("sell")} className="mt-5 px-6 py-3 rounded-xl bg-[var(--accent-strong)] text-black font-display text-xl font-bold uppercase" aria-label={side === "marketplace" ? "List the first item" : "List the first car"}>{side === "marketplace" ? "List an item" : "List a car"}</button>}
                </div>
              ) : (
                <>
                  {featured && (
                    <section aria-label="Ending soonest" className="mt-5 bg-[#111214] text-[#f4f1ea] rounded-2xl overflow-hidden">
                      <div className="grid md:grid-cols-2">
                        <button type="button" onClick={() => openListing(featured.id)} className="block text-left" aria-label={`View featured ${listingName(featured)}`}>
                          <CarVisual listing={featured} large />
                        </button>
                        <div className="p-5 sm:p-7 flex flex-col">
                          <p className="text-[11px] uppercase tracking-[0.25em] text-[var(--accent-strong)] font-semibold">Ending soonest</p>
                          <h2 className="font-display text-4xl sm:text-5xl font-bold uppercase leading-none mt-2">{listingName(featured)}</h2>
                          <p className="text-sm text-[#a39d90] mt-2">{featured.side === "marketplace" ? `${featured.category} · ${featured.condition} · ${featured.location}` : `${featured.mileage.toLocaleString()} mi · ${featured.condition} · ${featured.location}`}</p>
                          <div className="flex gap-8 mt-5">
                            <div><p className="text-[11px] uppercase tracking-widest text-[#a39d90]">{featured.currentBid != null ? "Current bid" : "Starting bid"}</p><p className="font-display text-5xl font-bold tabular leading-none">{money(featured.currentBid ?? featured.startingPrice)}</p></div>
                            <div><p className="text-[11px] uppercase tracking-widest text-[#a39d90]">Time left</p><p className={`font-display text-5xl font-bold tabular leading-none ${countdown(featured.endsAt, now).urgent ? "text-red-400" : ""}`}>{countdown(featured.endsAt, now).label}</p></div>
                          </div>
                          <button type="button" onClick={() => openListing(featured.id)} className="mt-auto pt-6" aria-label={`Bid on the featured ${listingName(featured)}`}>
                            <span className="block w-full text-center py-3.5 rounded-xl bg-[var(--accent-strong)] text-black font-display text-2xl font-bold uppercase">Bid now — {featured.bidCount} bid{featured.bidCount === 1 ? "" : "s"} in</span>
                          </button>
                        </div>
                      </div>
                    </section>
                  )}
                  <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 mt-5">
                    {gridListings.map((l) => (
                      <ListingCard key={l.id} listing={l} now={now} onOpen={() => openListing(l.id)} onWatch={() => watchMut.mutate(l.id)} />
                    ))}
                  </div>
                </>
              )}

            <footer className="mt-10 text-sm text-[var(--dim)] leading-relaxed border-t border-[var(--border)] pt-4 pb-6">
              <p><strong className="text-[var(--text)]">How it works:</strong> anyone lists a {side === "marketplace" ? "item" : "car"} with a starting bid and a clock. Highest bid when the clock runs out wins (reserve must be met if the seller set one). If the seller set a Buy Now price, any buyer can end the auction early by paying it — same invoice, buyer fee, and administrative fee as winning a bid. Bids in the final 2 minutes extend the auction by 2 minutes so nobody gets sniped. First-time bidders verify their card with a one-time $10 refundable deposit — a temporary hold, never charged, that drops off automatically. Contact info — mobile phone and email — is required to list and to bid: the moment an auction is won, the buyer is invoiced by email, buyer and seller get each other's contact info, and the site owner gets the win and fee message too. The buyer pays the invoice by card on Stripe's secure checkout page, and the invoice counts as paid only once Stripe verifies it; when the {side === "marketplace" ? "item" : "car"} is picked up, both buyer and seller confirm the pickup in the checkout under Messages — and that's when the seller gets paid. Prefer delivery? Either side can ask the site owner to arrange delivery from seller to buyer from the same checkout. Delivery is priced per trip — no flat rate and no per-mile rate: the owner personally quotes the cost for the trip from the pickup and delivery addresses and notes entered, and that quoted price is shown to both buyer and seller in the checkout before either side agrees to it.</p>
              <p className="mt-2"><strong className="text-[var(--text)]">{side === "marketplace" ? "Fees when an item sells:" : "Fees when a car sells:"}</strong> selling is free — the seller pays no fee. {side === "marketplace" ? "The buyer pays 2.5% of the winning bid on top of it, plus an administrative fee of 2.9% of the subtotal (winning bid + buyer fee) plus $0.30. No sale, no fees." : "The buyer pays 5% of the winning bid on anything under $5,000, and 2.5% on $5,000 or more, on top of the winning bid, plus an administrative fee of 2.9% of the subtotal (winning bid + buyer fee) plus $0.30. No sale, no fees."}</p>
              <p className="mt-2"><strong className="text-[var(--text)]">More ways to buy:</strong> {side === "marketplace" ? "For Sale items have one set price — buy it now at that price, with the same invoice, buyer fee, and administrative fee as winning an auction. Trades Only items have no cash price: send the seller a trade proposal and work it out directly — no payment goes through AuctionFloor on a trade." : <>For Sale cars have one set price — buy it now at that price, with the same invoice, buyer fee, and administrative fee as winning an auction. Steals &amp; Deals is every live car at {money(STEALS_MAX_PRICE)} or less. Trades Only cars have no cash price: send the seller a trade proposal and work it out directly — no payment goes through AuctionFloor on a trade.</>}</p>
              <p className="mt-2"><strong className="text-[var(--text)]">Need help?</strong> Something wrong with a listing, a payment, or a pickup — or anything else at all — <button type="button" onClick={() => goToView("contact")} className="font-semibold underline underline-offset-4" aria-label="Contact us">contact us</button> and we'll get back to you.</p>
            </footer>
          </>
        )}
      </main>
    </div>
  );
}
