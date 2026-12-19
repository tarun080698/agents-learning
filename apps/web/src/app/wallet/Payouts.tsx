"use client";

import type { Money, PayoutsView, PayoutView } from "@trip/protocol";
import { ArrowUpRight, Banknote, Check, CircleAlert, Info, Loader2, RefreshCw, Undo2, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { TestModeLabel } from "@/components/social/CommerceBits";
import { Pill } from "@/components/ui/Bits";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { cn } from "@/lib/cn";
import { shortDate } from "@/lib/format";
import { idempotencyKey, money } from "@/lib/social/commerce";
import {
  ACCOUNT_STATUS, PAYOUT_STATUS, amountText, fetchPayouts, onboardPayouts, parseAmount, refreshPayouts, requestPayout,
  requirementLabel, safeRedirect,
} from "@/lib/social/commerceAccount";

type Load = { status: "loading" } | { status: "off" } | { status: "error"; message: string } | { status: "ready"; view: PayoutsView };
type Say = { tone: "ok" | "info" | "warn" | "bad"; text: ReactNode } | null;

const PAYOUT_ICON: Record<PayoutView["status"], LucideIcon> = { processing: Loader2, paid: Check, failed: CircleAlert, returned: Undo2 };

function SayBox({ say, id }: { say: NonNullable<Say>; id?: string }) {
  const cls = { ok: "border-ok/25 bg-ok-soft", info: "border-info/25 bg-info-soft", warn: "border-warn/30 bg-warn-soft", bad: "border-bad/25 bg-bad-soft" }[say.tone];
  const Icon = say.tone === "ok" ? Check : say.tone === "bad" ? CircleAlert : Info;
  return (
    <div id={id} className={cn("flex items-start gap-2.5 rounded-2xl border px-3.5 py-3 text-[13.5px] leading-snug text-ink", cls)} role={say.tone === "bad" ? "alert" : "status"} data-testid="payout-say" data-tone={say.tone}>
      <Icon size={16} className="mt-0.5 shrink-0" aria-hidden /><div className="min-w-0">{say.text}</div>
    </div>
  );
}

/**
 * Creator payouts on the wallet: connect a payout account, see what can be paid out, request a payout and read the
 * history. Only confirmed cash credit counts: demo credit never can. With payouts switched off this renders nothing.
 */
export function Payouts({ demo, onChanged }: { demo: Money | null; onChanged: () => void }) {
  const toast = useToast();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [busy, setBusy] = useState<"connect" | "check" | "payout" | null>(null);
  const [amount, setAmount] = useState("");
  const [touched, setTouched] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [say, setSay] = useState<Say>(null);
  const key = useRef<{ key: string; amount: number | null } | null>(null);
  const amountId = useId();
  const errId = useId();
  const hintId = useId();
  const view = load.status === "ready" ? load.view : null;

  const read = useCallback(async () => {
    const r = await fetchPayouts();
    if (!r.ok) {
      // Off (403 payouts_off, 404) or not for this session: show nothing extra.
      if (r.status === 403 || r.status === 404 || r.status === 401) { setLoad({ status: "off" }); return null; }
      setLoad((p) => (p.status === "ready" ? p : { status: "error", message: r.error }));
      return null;
    }
    setLoad(r.data.enabled ? { status: "ready", view: r.data } : { status: "off" });
    return r.data;
  }, []);

  const check = useCallback(async (quiet = false): Promise<PayoutsView | null> => {
    setBusy("check");
    const r = await refreshPayouts();
    setBusy(null);
    if (!r.ok) { if (!quiet) setSay({ tone: "bad", text: r.error }); return null; }
    setLoad(r.data.enabled ? { status: "ready", view: r.data } : { status: "off" });
    return r.data;
  }, []);

  useEffect(() => {
    void (async () => {
      const first = await read();
      // Back from the onboarding page (Stripe's, or the test one): ask for the account's state again.
      const back = new URLSearchParams(window.location.search).get("payouts");
      if (back) window.history.replaceState(null, "", "/wallet");
      if (!first?.enabled) return;
      if (back === "return") {
        const v = await check(true);
        if (v?.account?.status === "active") setSay({ tone: "ok", text: <><b className="font-semibold">Your payout account is ready.</b> You can pay out confirmed credit from here.</> });
        else if (v?.account) setSay({ tone: "warn", text: <><b className="font-semibold">Setup is not finished.</b> Continue where you left off, below.</> });
      } else if (back === "refresh") {
        setSay({ tone: "warn", text: <><b className="font-semibold">That setup link ran out.</b> Continue setup to get a fresh one.</> });
      }
    })();
  }, [read, check]);

  // The amount field starts at everything that can be paid out, until the traveler types.
  useEffect(() => { if (view && !touched) setAmount(view.available.minor > 0 ? amountText(view.available.minor) : ""); }, [view, touched]);

  const connect = async () => {
    setBusy("connect"); setSay(null);
    const r = await onboardPayouts();
    if (!r.ok) { setBusy(null); setSay({ tone: "bad", text: r.error }); return; }
    const to = safeRedirect(r.data.url, window.location.origin);
    if (!to) { setBusy(null); setSay({ tone: "bad", text: "The setup page could not open. Try again." }); return; }
    window.location.assign(to);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!view || busy) return;
    const parsed = parseAmount(amount, { available: view.available, minimum: view.minimum });
    if (!parsed.ok) { setFieldError(parsed.message); document.getElementById(amountId)?.focus(); return; }
    setFieldError(null); setSay(null);
    // One key per attempt at one amount: a double click or a retry after a dropped connection is the same payout.
    if (!key.current || key.current.amount !== parsed.minor) key.current = { key: idempotencyKey(), amount: parsed.minor };
    setBusy("payout");
    const r = await requestPayout({ amountMinor: parsed.all ? undefined : parsed.minor, idempotencyKey: key.current.key });
    setBusy(null);
    if (!r.ok) {
      setSay({ tone: "bad", text: r.error });
      void read();
      return;
    }
    key.current = null; setTouched(false);
    const p = r.data;
    if (p.status === "failed" || p.status === "returned") setSay({ tone: "bad", text: <><b className="font-semibold">The payout of {money(p.amount, { exact: true })} failed.</b> {p.failure ?? PAYOUT_STATUS[p.status].note} Your balance is unchanged.</> });
    else if (p.status === "processing") setSay({ tone: "info", text: <><b className="font-semibold">{money(p.amount, { exact: true })} is on its way.</b> {PAYOUT_STATUS.processing.note}</> });
    else { setSay({ tone: "ok", text: <><b className="font-semibold">{money(p.amount, { exact: true })} was sent.</b> {view.provider === "mock" ? "Test mode: nothing really moved." : PAYOUT_STATUS.paid.note}</> }); toast.ok("Payout sent."); }
    await read();
    onChanged();
  };

  if (load.status === "off") return null;
  if (load.status === "loading") return <div className="mt-7 space-y-3" role="status" aria-label="Loading payouts"><div className="skeleton h-5 w-24 rounded" /><div className="skeleton h-44 rounded-[22px]" /></div>;
  if (load.status === "error") {
    return (
      <section className="mt-7" aria-labelledby="pay-h">
        <h2 id="pay-h" className="eyebrow mb-2 px-1">Payouts</h2>
        <div className="rounded-[22px] border border-line bg-surface p-5 text-center shadow-card" role="alert">
          <p className="text-[14.5px] text-ink-2">{load.message}</p>
          <Button variant="solid" className="mt-3 max-desk:h-11" onClick={() => { setLoad({ status: "loading" }); void read(); }}>Try again</Button>
        </div>
      </section>
    );
  }

  const v = load.view;
  const acct = v.account;
  const st = acct ? ACCOUNT_STATUS[acct.status] : null;
  const ready = acct?.status === "active";
  const test = v.mode !== "live";
  const parsed = parseAmount(amount, { available: v.available, minimum: v.minimum });
  const label = parsed.ok ? `Pay out ${money({ minor: parsed.minor, currency: v.available.currency }, { exact: true })}` : "Pay out";

  return (
    <section className="mt-7" aria-labelledby="pay-h" data-testid="payouts" data-account={acct?.status ?? "none"}>
      <div className="mb-2 flex flex-wrap items-center gap-2 px-1">
        <h2 id="pay-h" className="eyebrow">Payouts</h2>
        {test ? <TestModeLabel /> : null}
      </div>

      <div className="divide-y divide-line rounded-[22px] border border-line bg-surface shadow-card">
        {/* The payout account */}
        <div className="p-4 desk:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[15px] font-semibold">Payout account</h3>
            <span data-testid="account-status">{st ? <Pill tone={st.tone}>{st.label}</Pill> : <Pill>Not connected</Pill>}</span>
          </div>
          {!acct ? (
            <p className="mt-1.5 max-w-[52ch] text-[14px] leading-relaxed text-ink-2">
              {v.provider === "mock"
                ? "Connect a payout account to get paid for the trips you share. In test mode this takes one tap and needs no bank details."
                : "Connect a payout account with Stripe to get paid for the trips you share. It takes a few minutes and Stripe asks for your bank details."}
            </p>
          ) : ready ? (
            <p className="mt-1.5 text-[14px] leading-relaxed text-ink-2">{v.provider === "mock" ? "A test payout account. Payouts are pretend: nothing is sent anywhere." : "Your account can receive payouts."}</p>
          ) : acct.status === "pending" ? (
            <p className="mt-1.5 text-[14px] leading-relaxed text-ink-2">Setup is not finished yet. Pick it up where you left off.</p>
          ) : acct.status === "restricted" ? (
            <div className="mt-1.5 text-[14px] leading-relaxed text-ink-2">
              <p>Stripe needs a few more details before it can send you money.</p>
              {acct.requirements.length > 0 ? (
                <ul className="mt-2 list-disc space-y-0.5 pl-5 text-[13.5px]" aria-label="What Stripe still needs" data-testid="requirements">
                  {acct.requirements.map((r) => <li key={r}>{requirementLabel(r)}</li>)}
                </ul>
              ) : null}
            </div>
          ) : (
            <p className="mt-1.5 text-[14px] leading-relaxed text-ink-2">Stripe has turned payouts off for this account, so we can not send money to it. Check the status again later, or contact Stripe.</p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {!acct ? (
              <Button variant="primary" className="max-desk:h-11" disabled={busy != null} onClick={() => void connect()} data-testid="payout-connect" aria-busy={busy === "connect"}>
                {busy === "connect" ? <><Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden />Opening</> : "Connect payout account"}
              </Button>
            ) : acct.status === "pending" || acct.status === "restricted" ? (
              <Button variant="solid" className="max-desk:h-11" disabled={busy != null} onClick={() => void connect()} data-testid="payout-continue" icon={<ArrowUpRight size={15} />}>{busy === "connect" ? "Opening" : acct.status === "pending" ? "Continue setup" : "Add details"}</Button>
            ) : null}
            {acct ? (
              <Button variant="quiet" className="max-desk:h-11" disabled={busy != null} onClick={() => void check()} data-testid="payout-check" icon={<RefreshCw size={14} className={busy === "check" ? "animate-spin motion-reduce:animate-none" : ""} />}>{busy === "check" ? "Checking" : "Check status"}</Button>
            ) : null}
          </div>
        </div>

        {/* What can be paid out, and the request */}
        <form onSubmit={(e) => void submit(e)} className="p-4 desk:p-5" noValidate aria-labelledby="pay-avail-h" data-testid="payout-form">
          <h3 id="pay-avail-h" className="text-[15px] font-semibold">Available to pay out</h3>
          <p className="mt-1 font-display text-[48px] leading-none tnum" data-testid="payout-available">{money(v.available, { exact: true })}</p>
          <p className="mt-2 max-w-[52ch] text-[13.5px] leading-snug text-ink-3" id={hintId}>
            Confirmed cash credit from trips you shared. Payouts start at {money(v.minimum)}.
            {demo && demo.minor > 0 ? <> You also hold {money(demo, { exact: true })} of demo credit, which can not be paid out.</> : <> Demo credit can not be paid out.</>}
          </p>

          {!v.canRequest && v.reason ? (
            <p className="mt-3 flex items-start gap-2 rounded-xl bg-sunken px-3.5 py-2.5 text-[13.5px] leading-snug text-ink-2" data-testid="payout-reason"><Info size={15} className="mt-0.5 shrink-0" aria-hidden />{v.reason}</p>
          ) : null}

          <div className="mt-4 flex flex-wrap items-start gap-2.5">
            <div className="min-w-0 grow basis-40">
              <label htmlFor={amountId} className="mb-1.5 block text-[13px] font-semibold text-ink-2">Amount in {v.available.currency}</label>
              <div className="relative">
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[15px] text-ink-3" aria-hidden>$</span>
                <input
                  id={amountId} inputMode="decimal" autoComplete="off" value={amount} disabled={!v.canRequest || busy === "payout"}
                  onChange={(e) => { setAmount(e.target.value); setTouched(true); setFieldError(null); }}
                  aria-invalid={fieldError ? true : undefined} aria-describedby={fieldError ? `${errId} ${hintId}` : hintId}
                  className="h-12 w-full rounded-xl border border-line-strong bg-paper/60 pl-7 pr-3.5 font-mono text-[15px] tnum outline-none focus:border-ink disabled:opacity-50 aria-[invalid=true]:border-bad" data-testid="payout-amount"
                />
              </div>
            </div>
            <Button type="submit" variant="primary" size="lg" className="mt-[26px] max-desk:h-12 max-desk:w-full" disabled={!v.canRequest || busy != null} aria-busy={busy === "payout"} data-testid="payout-submit">
              {busy === "payout" ? <><Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden />Sending</> : <><Banknote size={16} aria-hidden />{label}</>}
            </Button>
          </div>
          {fieldError ? <p id={errId} className="mt-2 text-[13px] font-semibold text-bad" role="alert" data-testid="payout-field-error">{fieldError}</p> : null}
          {say ? <div className="mt-3"><SayBox say={say} /></div> : null}
        </form>
      </div>

      {/* History */}
      <h3 className="eyebrow mb-2 mt-6 px-1">Payout history</h3>
      {v.payouts.length === 0 ? (
        <p className="rounded-[22px] border border-dashed border-line-strong px-5 py-6 text-center text-[14px] text-ink-2" data-testid="payout-empty">No payouts yet. When you pay out, it shows up here.</p>
      ) : (
        <ul className="divide-y divide-line rounded-[22px] border border-line bg-surface px-4 shadow-card" data-testid="payout-history">
          {v.payouts.map((p) => {
            const s = PAYOUT_STATUS[p.status];
            const Icon = PAYOUT_ICON[p.status];
            const back = p.status === "failed" || p.status === "returned";
            return (
              <li key={p.id} className="flex items-start gap-3 py-3.5" data-testid="payout-row" data-status={p.status}>
                <span className={cn("mt-0.5 grid size-10 shrink-0 place-items-center rounded-full", back ? "bg-bad-soft text-bad" : p.status === "paid" ? "bg-ok-soft text-ok" : "bg-info-soft text-info")}>
                  <Icon size={17} className={p.status === "processing" ? "motion-safe:animate-spin" : ""} aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-[15px] font-semibold tnum">{money(p.amount, { exact: true })}</span>
                    <Pill tone={s.tone} className="!py-0.5 text-[11.5px]">{s.label}</Pill>
                  </div>
                  <p className="mt-0.5 text-[13px] leading-snug text-ink-2">{back && p.failure ? `${p.failure} ${s.note}` : s.note}</p>
                  <p className="mt-1 text-[12px] text-ink-3">Requested {shortDate(p.createdAt)}{p.paidAt ? ` · paid ${shortDate(p.paidAt)}` : ""}</p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
