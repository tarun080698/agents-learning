"use client";

import type { PrintOrderView, PrintQuote, ShippingLevel } from "@trip/social";
import { ArrowLeft, ArrowRight, Check, Minus, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Panel } from "@/components/social/Panel";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { formatMoney } from "@/lib/money";

/*
 * "Print this book" for the post's author: copies and shipping (a live price), the address, payment (mock unless
 * Stripe test keys are set), and a confirmation; then "Your printed books" follows each order to the doorstep.
 * The address goes to the server once, with the order, and only the city and country ever come back.
 */

type Step = "quote" | "address" | "pay" | "done";

const LEVELS: { id: ShippingLevel; label: string; note: string }[] = [
  { id: "MAIL", label: "Standard", note: "Slowest" },
  { id: "PRIORITY_MAIL", label: "Priority", note: "Faster" },
  { id: "GROUND", label: "Ground", note: "Tracked" },
  { id: "EXPEDITED", label: "Expedited", note: "Tracked, quick" },
  { id: "EXPRESS", label: "Express", note: "Fastest" },
];

const COUNTRIES = ["US", "CA", "GB", "IE", "AU", "NZ", "DE", "FR", "ES", "IT", "NL", "BE", "PT", "AT", "CH", "SE", "DK", "NO", "FI", "JP", "SG", "IN", "MX", "BR", "AE"];
const STATE_NEEDED = new Set(["US", "CA", "AU", "MX", "BR", "IN"]);

interface Address { name: string; street1: string; street2: string; city: string; stateCode: string; postcode: string; phone: string; email: string }
const EMPTY: Address = { name: "", street1: "", street2: "", city: "", stateCode: "", postcode: "", phone: "", email: "" };

type Answer<T> = { ok: true; data: T } | { ok: false; status: number; error: string; code?: string };

async function call<T>(url: string, init?: { method?: string; body?: unknown }): Promise<Answer<T>> {
  try {
    const res = await fetch(url, {
      method: init?.method ?? "GET",
      headers: init?.body === undefined ? undefined : { "content-type": "application/json" },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
      cache: "no-store",
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string; code?: string };
    if (!res.ok) return { ok: false, status: res.status, error: data.error ?? "Something went wrong. Try again.", code: data.code };
    return { ok: true, data };
  } catch {
    return { ok: false, status: 0, error: "You seem to be offline. Try again." };
  }
}

const money = (minor: number, currency: string): string => formatMoney(minor / 100, currency, { cents: true });
const major = (n: number, currency: string): string => formatMoney(n, currency, { cents: true });

function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/* ------------------------------------------------------------------ pieces in the app's sheet style */

function Section({ label, hint, children, id }: { label: string; hint?: ReactNode; children: ReactNode; id: string }) {
  return (
    <section className="border-t border-line py-4 first:border-t-0 first:pt-1" aria-labelledby={`${id}-l`}>
      <div className="mb-2.5 flex items-baseline justify-between gap-3">
        <h3 id={`${id}-l`} className="text-[14.5px] font-semibold">{label}</h3>
        {hint ? <span className="text-right text-[12.5px] text-ink-3">{hint}</span> : null}
      </div>
      {children}
    </section>
  );
}

function Field({ label, value, onChange, placeholder, autoComplete, inputMode, className, testId }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; autoComplete?: string;
  inputMode?: "text" | "tel" | "email" | "numeric"; className?: string; testId?: string;
}) {
  return (
    <label className={cn("flex h-12 items-center gap-2 rounded-2xl border border-line-strong bg-paper/60 px-3.5 focus-within:border-ink", className)}>
      <span className="sr-only">{label}</span>
      <input
        value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder ?? label} autoComplete={autoComplete} inputMode={inputMode}
        className="min-w-0 flex-1 bg-transparent text-[15px] outline-none" data-testid={testId}
      />
    </label>
  );
}

function PriceLines({ lines, total, note }: { lines: [string, string][]; total: [string, string]; note?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-line bg-paper/60 px-4 py-3">
      <dl className="grid grid-cols-[1fr_auto] gap-y-1.5 text-[14px]">
        {lines.map(([k, v]) => <div key={k} className="contents"><dt className="text-ink-2">{k}</dt><dd className="text-right tnum">{v}</dd></div>)}
        <div className="contents"><dt className="border-t border-line pt-2 font-semibold">{total[0]}</dt><dd className="border-t border-line pt-2 text-right font-semibold tnum" data-testid="print-total">{total[1]}</dd></div>
      </dl>
      {note ? <p className="mt-2 text-[12px] leading-snug text-ink-3">{note}</p> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ order progress */

const PROGRESS: { id: PrintOrderView["status"]; label: string }[] = [
  { id: "paid", label: "Paid" },
  { id: "submitted", label: "At the printer" },
  { id: "in_production", label: "Printing" },
  { id: "shipped", label: "Shipped" },
];
const REACHED: Record<PrintOrderView["status"], number> = { quoted: -1, paid: 0, submitting: 0, submitted: 1, in_production: 2, shipped: 3, rejected: -2, cancelled: -2, failed: -2 };
const STATUS_WORDS: Record<PrintOrderView["status"], string> = {
  quoted: "Not paid yet", paid: "Paid · sending to the printer", submitting: "Sending to the printer", submitted: "At the printer",
  in_production: "Printing", shipped: "Shipped", rejected: "Not printed", cancelled: "Cancelled", failed: "Not sent",
};

function OrderCard({ order, devTools, onAdvance, busy }: { order: PrintOrderView; devTools: boolean; onAdvance: (s: "in_production" | "shipped") => void; busy: boolean }) {
  const reached = REACHED[order.status];
  const stopped = reached === -2;
  const made = new Date(order.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  return (
    <li className="rounded-2xl border border-line px-4 py-3.5" data-testid="print-order" data-status={order.status}>
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-[14.5px] font-semibold">{order.quantity === 1 ? "1 copy" : `${order.quantity} copies`} · {money(order.totalMinor, order.currency)}</p>
        <span className={cn("rounded-full px-2 py-0.5 text-[11.5px] font-semibold", stopped ? "bg-bad-soft text-bad" : order.status === "shipped" ? "bg-ok-soft text-ok" : "bg-accent-soft text-accent-deep")}>{STATUS_WORDS[order.status]}</span>
      </div>
      <p className="mt-0.5 text-[12.5px] text-ink-3">
        Ordered {made}{order.shipTo ? ` · to ${order.shipTo.city}, ${countryName(order.shipTo.countryCode)}` : ""} · {order.billedPages} pages
        {order.mode !== "live" ? ` · ${order.mode === "mock" ? "demo order" : "test order"}` : ""}
      </p>
      {!stopped ? (
        <ol className="mt-3 grid grid-cols-4 gap-1.5" aria-label="Progress">
          {PROGRESS.map((p, i) => (
            <li key={p.id} className="min-w-0">
              <div className={cn("h-1.5 rounded-full", i <= reached ? "bg-accent" : "bg-line")} />
              <p className={cn("mt-1 truncate text-[11.5px]", i <= reached ? "font-semibold text-ink" : "text-ink-3")}>{i <= reached ? <Check size={11} className="mr-0.5 inline" aria-hidden /> : null}{p.label}</p>
            </li>
          ))}
        </ol>
      ) : null}
      {order.note ? <p className="mt-2.5 text-[13px] text-ink-2">{order.note}</p> : null}
      {order.tracking ? <p className="mt-2 text-[13px]"><a className="font-semibold text-accent-deep underline underline-offset-2" href={order.tracking} target="_blank" rel="noopener noreferrer">Track the parcel</a></p> : null}
      {devTools && order.printProvider === "mock" && order.printRef && (order.status === "submitted" || order.status === "in_production") ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-dashed border-line pt-2.5">
          <span className="text-[11.5px] font-semibold uppercase tracking-wide text-ink-3">Dev · mock printer</span>
          {order.status === "submitted" ? <Button size="sm" onClick={() => onAdvance("in_production")} disabled={busy} data-testid="print-sim-production">Start printing</Button> : null}
          <Button size="sm" onClick={() => onAdvance("shipped")} disabled={busy} data-testid="print-sim-shipped">Mark shipped</Button>
        </div>
      ) : null}
    </li>
  );
}

/* ------------------------------------------------------------------ the toolbar entry */

export function PrintOrders({ postId, title, live, devTools }: { postId: string; title: string; live: boolean; devTools: boolean }) {
  const [open, setOpen] = useState(false);
  const [ordersOpen, setOrdersOpen] = useState(false);
  const [orders, setOrders] = useState<PrintOrderView[]>([]);
  const [step, setStep] = useState<Step>("quote");
  const [qty, setQty] = useState(1);
  const [level, setLevel] = useState<ShippingLevel>("MAIL");
  const [country, setCountry] = useState("US");
  const [quote, setQuote] = useState<PrintQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [address, setAddress] = useState<Address>(EMPTY);
  const [order, setOrder] = useState<PrintOrderView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Photos the book page measured below print resolution (ImageAudit): worth knowing before paying.
  const [small, setSmall] = useState(0);
  useEffect(() => {
    const read = () => setSmall(Number(document.querySelector<HTMLElement>(".tsb")?.dataset.lowRes ?? 0) || 0);
    read();
    window.addEventListener("tsb:audit", read);
    return () => window.removeEventListener("tsb:audit", read);
  }, []);

  const loadOrders = useCallback(async () => {
    const r = await call<{ orders: PrintOrderView[] }>(`/api/posts/${postId}/print/orders`);
    if (r.ok) setOrders(r.data.orders.filter((o) => o.status !== "quoted"));
  }, [postId]);
  useEffect(() => { void loadOrders(); }, [loadOrders]);

  // While the worker is sending an order, look again every few seconds.
  const moving = orders.some((o) => o.status === "paid" || o.status === "submitting");
  useEffect(() => {
    if (!moving || !ordersOpen) return;
    const t = setInterval(() => void loadOrders(), 4000);
    return () => clearInterval(t);
  }, [moving, ordersOpen, loadOrders]);

  // A live price for copies, speed and country (no address needed yet).
  useEffect(() => {
    if (!open || step !== "quote" || !live) return;
    let stale = false;
    setQuoting(true);
    const t = setTimeout(() => {
      void call<{ quote: PrintQuote }>(`/api/posts/${postId}/print/quote`, { method: "POST", body: { quantity: qty, level, countryCode: country } }).then((r) => {
        if (stale) return;
        setQuoting(false);
        if (r.ok) { setQuote(r.data.quote); setError(null); } else setError(r.error);
      });
    }, 250);
    return () => { stale = true; clearTimeout(t); };
  }, [open, step, live, postId, qty, level, country]);

  const start = () => { setStep("quote"); setOrder(null); setError(null); setOpen(true); };
  const set = (k: keyof Address) => (v: string) => setAddress((a) => ({ ...a, [k]: v }));
  const needsState = STATE_NEEDED.has(country);
  const addressReady = useMemo(() =>
    address.name.trim().length >= 2 && address.street1.trim().length >= 3 && address.city.trim() && address.postcode.trim().length >= 2
    && address.phone.trim().length >= 6 && (!needsState || address.stateCode.trim()), [address, needsState]);

  const placeOrder = async () => {
    setBusy(true); setError(null);
    const r = await call<{ order: PrintOrderView; quote: PrintQuote }>(`/api/posts/${postId}/print/orders`, {
      method: "POST",
      body: {
        quantity: qty, level, email: address.email.trim() || undefined,
        address: { name: address.name, street1: address.street1, street2: address.street2 || null, city: address.city, stateCode: address.stateCode || null, postcode: address.postcode, countryCode: country, phone: address.phone },
      },
    });
    setBusy(false);
    if (!r.ok) { setError(r.error); return; }
    setOrder(r.data.order);
    setStep("pay");
  };

  const pay = async () => {
    if (!order) return;
    setBusy(true); setError(null);
    const r = await call<{ order: PrintOrderView }>(`/api/print-orders/${order.id}/pay`, { method: "POST", body: {} });
    setBusy(false);
    if (!r.ok) { setError(r.error); return; }
    setOrder(r.data.order);
    // The address stays on the server with the order; the form forgets it.
    setAddress((a) => ({ ...EMPTY, email: a.email }));
    setStep("done");
    void loadOrders();
  };

  const advance = async (id: string, status: "in_production" | "shipped") => {
    setBusy(true);
    await call(`/api/dev/print-orders/${id}`, { method: "POST", body: { status } });
    setBusy(false);
    void loadOrders();
  };

  const cur = quote?.currency ?? order?.currency ?? "USD";
  const footer = (() => {
    const err = error ? <p className="mb-2.5 rounded-xl bg-bad-soft px-3 py-2 text-[13px] font-medium text-bad" role="alert">{error}</p> : null;
    if (!live) return null;
    if (step === "quote") return <div>{err}<Button variant="primary" size="lg" className="w-full" disabled={!quote || quoting} onClick={() => { setError(null); setStep("address"); }} data-testid="print-next">Ship to… <ArrowRight size={16} aria-hidden /></Button></div>;
    if (step === "address") {
      return (
        <div>{err}
          <div className="flex gap-2">
            <Button size="lg" onClick={() => { setError(null); setStep("quote"); }} disabled={busy} aria-label="Back to copies and shipping"><ArrowLeft size={16} aria-hidden /></Button>
            <Button variant="primary" size="lg" className="flex-1" disabled={!addressReady || busy} onClick={() => void placeOrder()} data-testid="print-review">{busy ? "Pricing for your address…" : <>Review and pay <ArrowRight size={16} aria-hidden /></>}</Button>
          </div>
        </div>
      );
    }
    if (step === "pay" && order) {
      return (
        <div>{err}
          <Button variant="primary" size="lg" className="w-full" disabled={busy} onClick={() => void pay()} data-testid="print-pay">{busy ? "Paying…" : `Pay ${money(order.totalMinor, order.currency)}`}</Button>
          <p className="mt-2 text-center text-[12px] leading-snug text-ink-3">
            {order.mode === "mock" ? "Demo payment: no card is charged." : order.mode === "sandbox" ? "Test mode: a Stripe test card is used; no money moves." : "Your card is charged once the printer accepts the book."}
          </p>
        </div>
      );
    }
    if (step === "done") return <Button size="lg" className="w-full" onClick={() => { setOpen(false); setOrdersOpen(true); }} data-testid="print-see-orders">See your order</Button>;
    return null;
  })();

  return (
    <div className="tsb-orders">
      {orders.length > 0 ? <button type="button" className="tsb-link" onClick={() => setOrdersOpen(true)} data-testid="print-orders-open">Your orders ({orders.length})</button> : null}
      <button type="button" className="tsb-btn" onClick={start} data-testid="print-open">Print this book</button>

      <Panel open={open} onClose={() => { if (!busy) setOpen(false); }} title={step === "done" ? "Order placed" : "Print this book"} eyebrow={`Printed book · ${title}`} footer={footer} testId="print-sheet">
        {!live ? (
          <p className="py-3 text-[14.5px] text-ink-2">Publish this trip first. Printed copies can be ordered once the post is live, so the printer reads the same book everyone sees.</p>
        ) : step === "quote" ? (
          <>
            <Section id="print-copies" label="Copies" hint="A5 softcover, full colour">
              <div className="flex items-center justify-between gap-3 py-1.5">
                <div className="text-[14.5px] font-medium">How many</div>
                <div className="flex items-center gap-1" role="group" aria-label="Copies">
                  <button type="button" onClick={() => setQty((n) => Math.max(1, n - 1))} disabled={qty <= 1} aria-label="One fewer copy" className="grid size-11 place-items-center rounded-full border border-line-strong hover:bg-sunken disabled:opacity-35 desk:size-9"><Minus size={16} aria-hidden /></button>
                  <output className="w-8 text-center font-display text-[24px] leading-none tnum" aria-live="polite" data-testid="print-qty">{qty}</output>
                  <button type="button" onClick={() => setQty((n) => Math.min(20, n + 1))} disabled={qty >= 20} aria-label="One more copy" className="grid size-11 place-items-center rounded-full border border-line-strong hover:bg-sunken disabled:opacity-35 desk:size-9"><Plus size={16} aria-hidden /></button>
                </div>
              </div>
            </Section>
            <Section id="print-ship" label="Shipping">
              <label className="mb-2 flex h-12 items-center gap-2 rounded-2xl border border-line-strong bg-paper/60 px-3.5 focus-within:border-ink">
                <span className="shrink-0 text-[13.5px] text-ink-2">Ship to</span>
                <select value={country} onChange={(e) => { setCountry(e.target.value); setAddress((a) => ({ ...a, stateCode: "" })); }} className="min-w-0 flex-1 bg-transparent text-right text-[15px] outline-none" data-testid="print-country">
                  {COUNTRIES.map((c) => <option key={c} value={c}>{countryName(c)}</option>)}
                </select>
              </label>
              <div className="grid grid-cols-2 gap-2 min-[460px]:grid-cols-3" role="radiogroup" aria-label="Shipping speed">
                {LEVELS.map((l) => (
                  <button key={l.id} type="button" role="radio" aria-checked={level === l.id} onClick={() => setLevel(l.id)}
                    className={cn("flex min-h-12 flex-col items-start justify-center rounded-2xl border px-3 py-1.5 text-left transition-colors", level === l.id ? "border-ink bg-ink text-paper" : "border-line-strong hover:border-ink")}>
                    <span className="text-[13.5px] font-semibold">{l.label}</span>
                    <span className={cn("text-[11.5px]", level === l.id ? "opacity-80" : "text-ink-3")}>{l.note}</span>
                  </button>
                ))}
              </div>
            </Section>
            <Section id="print-price" label="Price" hint={quoting ? "Checking…" : quote?.sample ? "Sample price" : null}>
              {quote ? (
                <PriceLines
                  lines={[[`Book × ${quote.quantity} (${quote.billedPages} pages)`, major(quote.unit * quote.quantity, cur)], ["Shipping", major(quote.shipping, cur)], ...(quote.tax > 0 ? [["Tax", major(quote.tax, cur)] as [string, string]] : [])]}
                  total={["Total", major(quote.total, cur)]}
                  note={<>{quote.billedPages > quote.pages ? `${quote.billedPages - quote.pages} blank note pages reach the printer's ${quote.billedPages}-page minimum. ` : ""}The exact price, with tax, is set for your address on the next step.</>}
                />
              ) : <div className="h-[118px] animate-pulse rounded-2xl bg-sunken" aria-hidden />}
              {small > 0 ? (
                <p className="mt-2.5 rounded-xl bg-warn-soft px-3 py-2 text-[12.5px] leading-snug text-warn" data-testid="print-small-photos">
                  {small === 1 ? "One photo is" : `${small} photos are`} small for a printed page and may look soft. Swapping in a larger original gives a sharper book.
                </p>
              ) : null}
            </Section>
          </>
        ) : step === "address" ? (
          <Section id="print-address" label="Ship to" hint={countryName(country)}>
            <div className="grid gap-2">
              <Field label="Full name" value={address.name} onChange={set("name")} autoComplete="shipping name" testId="print-name" />
              <Field label="Street address" value={address.street1} onChange={set("street1")} autoComplete="shipping address-line1" testId="print-street1" />
              <Field label="Apartment, suite (optional)" value={address.street2} onChange={set("street2")} autoComplete="shipping address-line2" />
              <div className="grid grid-cols-2 gap-2">
                <Field label="City" value={address.city} onChange={set("city")} autoComplete="shipping address-level2" testId="print-city" />
                <Field label={needsState ? "State" : "Region (optional)"} value={address.stateCode} onChange={set("stateCode")} autoComplete="shipping address-level1" testId="print-state" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label={country === "US" ? "ZIP code" : "Postcode"} value={address.postcode} onChange={set("postcode")} autoComplete="shipping postal-code" testId="print-postcode" />
                <Field label="Phone, for the courier" value={address.phone} onChange={set("phone")} autoComplete="shipping tel" inputMode="tel" testId="print-phone" />
              </div>
              <Field label="Email for shipping updates (optional)" value={address.email} onChange={set("email")} autoComplete="email" inputMode="email" testId="print-email" />
            </div>
            <p className="mt-2.5 text-[12px] leading-snug text-ink-3">Your address is used for this order only: we pass it to the printer and delete it 90 days after the book ships.</p>
          </Section>
        ) : step === "pay" && order ? (
          <Section id="print-review" label="Your order" hint={order.shipTo ? `To ${order.shipTo.name}, ${order.shipTo.city}` : null}>
            <PriceLines
              lines={[[`Book × ${order.quantity} (${order.billedPages} pages)`, money(order.unitMinor * order.quantity, order.currency)], [`Shipping · ${LEVELS.find((l) => l.id === order.level)?.label ?? order.level}`, money(order.shippingMinor, order.currency)], ...(order.taxMinor > 0 ? [["Tax", money(order.taxMinor, order.currency)] as [string, string]] : [])]}
              total={["Total", money(order.totalMinor, order.currency)]}
              note={order.sample ? "Sample prices from the demo printer." : null}
            />
          </Section>
        ) : step === "done" && order ? (
          <div className="py-2" data-testid="print-done">
            <div className="mb-3 grid size-12 place-items-center rounded-full bg-ok-soft text-ok"><Check size={22} aria-hidden /></div>
            <p className="text-[15px] font-semibold">{order.quantity === 1 ? "One copy" : `${order.quantity} copies`} of “{title}” are on the way to the printer.</p>
            <p className="mt-1.5 text-[14px] text-ink-2">We send the print files within a few minutes. Printing takes a few business days, then the courier has it; tracking appears on your order once it ships.</p>
            <p className="mt-3 text-[12.5px] text-ink-3">Order {order.id.slice(0, 8)} · {money(order.totalMinor, order.currency)}{order.mode === "mock" ? " · demo" : order.mode === "sandbox" ? " · test" : ""}</p>
          </div>
        ) : null}
      </Panel>

      <Panel open={ordersOpen} onClose={() => setOrdersOpen(false)} title="Your printed books" eyebrow={title} testId="print-orders">
        {orders.length === 0 ? <p className="py-3 text-[14.5px] text-ink-2">No orders yet.</p> : (
          <ul className="grid gap-2.5 pb-2">
            {orders.map((o) => <OrderCard key={o.id} order={o} devTools={devTools} busy={busy} onAdvance={(s) => void advance(o.id, s)} />)}
          </ul>
        )}
      </Panel>
    </div>
  );
}
