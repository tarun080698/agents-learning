"use client";

import type { WalletEntry, WalletView } from "@trip/protocol";
import { ArrowUpRight, BadgeCheck, Coins, Scale, Undo2, Wallet as WalletIcon, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppHeader } from "@/components/home/AppHeader";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { shortDate } from "@/lib/format";
import { fetchWallet, money } from "@/lib/social/commerce";
import { useSentinel } from "@/lib/social/hooks";
import { Payouts } from "./Payouts";

const KIND: Record<WalletEntry["kind"], { icon: LucideIcon; label: string }> = {
  credit_demo: { icon: Coins, label: "Your share of a booking" },
  creator: { icon: BadgeCheck, label: "Your share of a booking" },
  match_credit: { icon: Scale, label: "Price match" },
  adjustment: { icon: Undo2, label: "Adjustment" },
  payout: { icon: ArrowUpRight, label: "Paid out" },
};

/** A payout entry is negative when the money left, and positive when a failed or returned payout put it back. */
function kindOf(e: WalletEntry): { icon: LucideIcon; label: string } {
  if (e.kind === "payout" && e.amount.minor > 0) return { icon: Undo2, label: "Payout put back" };
  return KIND[e.kind] ?? { icon: BadgeCheck, label: "Credit" };
}

type State = { status: "loading" | "ready" | "more" | "error"; view: WalletView | null; message?: string };

/**
 * Credit earned from trips: an author's share when someone books a copy, and price-match credit on a copy. It is
 * demo credit for now, which is said on the balance itself and on every entry, so nobody mistakes it for cash.
 */
export function Wallet() {
  const [s, setS] = useState<State>({ status: "loading", view: null });
  const sentinel = useRef<HTMLDivElement>(null);
  const load = useCallback(async (cursor: string | null, quiet = false) => {
    if (!quiet) setS((p) => ({ ...p, status: cursor ? "more" : "loading" }));
    const r = await fetchWallet(cursor);
    if (!r.ok) { setS((p) => ({ ...p, status: "error", message: r.error })); return; }
    setS((p) => ({ status: "ready", view: cursor && p.view ? { ...r.data, entries: [...p.view.entries, ...r.data.entries.filter((e) => !p.view!.entries.some((x) => x.id === e.id))] } : r.data }));
  }, []);
  useEffect(() => { void load(null); }, [load]);
  const v = s.view;
  useSentinel(sentinel, () => { if (s.status === "ready" && v?.next) void load(v.next); }, s.status === "ready" && v?.next != null);

  return (
    <div className="min-h-dvh">
      <AppHeader signedIn tab="you" />
      <main className="mx-auto w-full max-w-[640px] px-4 pb-16 pt-6 desk:pt-10" data-testid="wallet">
        <p className="eyebrow mb-1.5">Wallet</p>
        <h1 className="font-display text-[44px] leading-none tracking-[-0.02em] desk:text-[56px]">Travel credit</h1>

        {s.status === "loading" ? <div className="mt-6 space-y-3" role="status" aria-label="Loading your wallet"><div className="skeleton h-40 rounded-[24px]" /><div className="skeleton h-16 rounded-2xl" /><div className="skeleton h-16 rounded-2xl" /></div> : null}

        {s.status === "error" && !v ? (
          <div className="mt-6 rounded-[22px] border border-line bg-surface p-6 text-center shadow-card" role="alert">
            <p className="text-[15px] text-ink-2">{s.message}</p>
            <Button variant="solid" className="mt-3 max-desk:h-11" onClick={() => void load(null)}>Try again</Button>
          </div>
        ) : null}

        {v ? (
          <>
            <section className="relative mt-6 overflow-hidden rounded-[24px] bg-ink p-5 text-paper shadow-pop desk:p-6" aria-labelledby="bal-h" data-testid="wallet-balance">
              <div className="flex items-center justify-between gap-3">
                <h2 id="bal-h" className="font-mono text-[11px] uppercase tracking-[0.14em] opacity-75">Balance</h2>
                <WalletIcon size={18} className="opacity-60" aria-hidden />
              </div>
              {v.balances.length === 0 ? (
                <p className="mt-2 font-display text-[56px] leading-none tnum">$0</p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {v.balances.map((b) => (
                    <li key={`${b.amount.currency}-${b.demo}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                      <span className="font-display text-[56px] leading-none tnum">{money(b.amount, { exact: true })}</span>
                      <span className={cn("rounded-full px-2.5 py-1 text-[11.5px] font-bold uppercase tracking-wider", b.demo ? "bg-warn-soft text-warn" : "bg-ok-soft text-ok")}>{b.demo ? "Demo credit" : "Cash"}</span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-3 max-w-[48ch] text-[13.5px] leading-snug opacity-80" data-testid="wallet-note">{v.note}</p>
              <div className="barcode pointer-events-none absolute right-5 top-[58px] h-9 w-20 opacity-15" aria-hidden />
            </section>

            <Payouts demo={v.balances.find((b) => b.demo)?.amount ?? null} onChanged={() => void load(null, true)} />

            <section aria-labelledby="hist-h" className="mt-7">
              <h2 id="hist-h" className="eyebrow mb-2 px-1">Credit history</h2>
              {v.entries.length === 0 ? (
                <div className="rounded-[22px] border border-dashed border-line-strong px-6 py-9 text-center" data-testid="wallet-empty">
                  <span className="mx-auto grid size-12 place-items-center rounded-full bg-sunken text-ink-2"><Coins size={20} aria-hidden /></span>
                  <h3 className="mt-3 font-display text-[26px] leading-tight">No credit yet</h3>
                  <p className="mx-auto mt-1.5 max-w-[44ch] text-[14.5px] leading-relaxed text-ink-2">When someone books a trip they copied from one of yours, your share lands here. A copy that costs more than the original can earn price-match credit too.</p>
                  <Link href="/trips" className="mt-4 inline-flex h-11 items-center rounded-full border border-line-strong px-5 text-[14px] font-semibold hover:border-ink">Post one of your trips</Link>
                </div>
              ) : (
                <ul className="divide-y divide-line rounded-[22px] border border-line bg-surface px-4 shadow-card">
                  {v.entries.map((e) => {
                    const k = kindOf(e);
                    const Icon = k.icon;
                    const neg = e.amount.minor < 0;
                    return (
                      <li key={e.id} className="flex items-start gap-3 py-3.5" data-testid="wallet-entry" data-kind={e.kind}>
                        <span className={cn("mt-0.5 grid size-10 shrink-0 place-items-center rounded-full", neg ? "bg-sunken text-ink-2" : "bg-ok-soft text-ok")}><Icon size={17} aria-hidden /></span>
                        <div className="min-w-0 flex-1">
                          <p className="text-[14.5px] font-semibold leading-snug">{k.label}</p>
                          <p className="mt-0.5 text-[13px] leading-snug text-ink-2">{e.note}</p>
                          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[12px] text-ink-3">
                            {shortDate(e.createdAt)}
                            {e.demo ? <span className="font-semibold text-warn">Demo credit</span> : e.kind === "creator" ? <span className="font-semibold text-ok">Cash credit</span> : null}
                            {e.tripId ? <Link href={`/trips/${encodeURIComponent(e.tripId)}`} className="underline decoration-line-strong underline-offset-2 hover:text-ink">The trip</Link> : null}
                          </p>
                        </div>
                        <span className={cn("shrink-0 text-[15px] font-semibold tnum", neg ? "text-ink-2" : "text-ok")}>{money(e.amount, { exact: true, signed: true })}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
              {v.next ? <div ref={sentinel} className="h-px" aria-hidden /> : null}
              {s.status === "more" ? <div className="skeleton mt-3 h-16 rounded-2xl" role="status" aria-label="Loading more" /> : null}
              {s.status === "error" && v ? (
                <p className="mt-3 flex items-center justify-center gap-3 text-[13.5px] text-ink-2" role="alert">{s.message}<Button variant="outline" size="sm" className="max-desk:h-11" onClick={() => void load(v.next)}>Retry</Button></p>
              ) : null}
            </section>
          </>
        ) : null}
      </main>
    </div>
  );
}
