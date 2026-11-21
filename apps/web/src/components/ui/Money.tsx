"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { activeDisplay, dualMoney, formatMoney, rateNote, type DisplayRate, type DualMoney } from "@/lib/money";

interface MoneyContext { base: string; display: DisplayRate | null }
const Ctx = createContext<MoneyContext>({ base: "USD", display: null });

/** Carries a trip's base currency and (when it has one) its home-currency rate to everything that shows a price. */
export function MoneyProvider({ base, display, children }: { base: string | null | undefined; display: DisplayRate | null | undefined; children: ReactNode }) {
  const b = (base || "USD").toUpperCase();
  const active = activeDisplay(b, display);
  const value = useMemo<MoneyContext>(() => ({ base: b, display: active }), [b, active?.currency, active?.rate, active?.asOf]); // eslint-disable-line react-hooks/exhaustive-deps
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export interface MoneyApi {
  /** The rate in use, or null when prices show in the base currency. */
  display: DisplayRate | null;
  base: string;
  dual: (amount: number, currency?: string | null, opts?: { cents?: boolean }) => DualMoney;
  /** Just the leading amount, as text (for labels, animated numbers, summaries). */
  primary: (amount: number, currency?: string | null) => string;
  /** Hover text for a converted amount: "≈ $1,800 · 1 USD = 1.50 AUD · rate of Nov 21", or undefined. */
  title: (amount: number, currency?: string | null) => string | undefined;
}

export function useMoney(): MoneyApi {
  const { base, display } = useContext(Ctx);
  return useMemo<MoneyApi>(() => {
    const dual = (amount: number, currency?: string | null, opts?: { cents?: boolean }) => dualMoney(amount, currency ?? base, display, { ...opts, tripBase: base });
    return {
      display, base, dual,
      primary: (amount, currency) => dual(amount, currency).primary,
      title: (amount, currency) => { const d = dual(amount, currency); return d.secondary && display ? `${d.secondary} · ${rateNote(base, display)}` : undefined; },
    };
  }, [base, display]);
}

/**
 * One amount. In the trip's home currency when there is one, with the base amount either beside it in small
 * text (`secondary="inline"`), on hover and for screen readers (`"title"`, the default), or not at all (`"none"`).
 */
export function Money({ amount, currency, secondary = "title", cents, className, secondaryClassName }: {
  amount: number; currency?: string | null; secondary?: "inline" | "title" | "none"; cents?: boolean; className?: string; secondaryClassName?: string;
}) {
  const m = useMoney();
  const d = m.dual(amount, currency, { cents });
  if (!d.secondary || secondary === "none") return <span className={className} data-money={d.currency}>{d.primary}</span>;
  return (
    <span className={className} title={m.title(amount, currency)} data-money={d.currency}>
      {d.primary}
      {secondary === "inline"
        ? <span className={cn("whitespace-nowrap font-sans text-[12px] font-normal tracking-normal text-ink-3", secondaryClassName)} data-money-base> · {d.secondary}</span>
        : <span className="sr-only"> ({d.secondary.replace("≈", "about")})</span>}
    </span>
  );
}

export { formatMoney };
