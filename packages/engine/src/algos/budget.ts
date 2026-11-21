import type { Brief, BudgetSummary, Price, RouteData } from "@trip/protocol";
import type { Algos } from "../contracts";
import { dataOfKind, resolveOption } from "./select";
import { diffDays } from "./time";

type Freshness = Price["freshness"];
type Line = BudgetSummary["lines"][number];

/** USD per adult for a trip of up to 7 nights; longer trips scale linearly with nights. */
export const DEFAULT_CAP_PER_ADULT = { low: 1200, mid: 2000, high: 4000 } as const;

const money = (n: number): number => Math.round(n * 100) / 100;

/** Nights from the brief: explicit `nights`, else the date span, else null. */
export function tripNights(brief: Brief): number | null {
  if (brief.nights !== null && brief.nights > 0) return brief.nights;
  const { start, end } = brief.dates;
  if (start && end) {
    const d = diffDays(start, end);
    if (d > 0) return d;
  }
  return null;
}

/** One room per two adults. */
export function roomsFor(brief: Brief): number {
  return Math.max(1, Math.ceil(brief.travelers.adults / 2));
}

/** Whole-trip cap used when the traveller gave none. */
export function defaultBudgetCap(brief: Brief): number {
  const nights = tripNights(brief) ?? 7;
  const scale = nights <= 7 ? 1 : nights / 7;
  return Math.round(DEFAULT_CAP_PER_ADULT[brief.budget.level] * Math.max(1, brief.travelers.adults) * scale);
}

/** The cap every other algorithm should compare against. */
export function effectiveCap(brief: Brief): number {
  return brief.budget.cap !== null && brief.budget.cap > 0 ? brief.budget.cap : defaultBudgetCap(brief);
}

const FRESHNESS_RANK: Record<Freshness, number> = { live: 0, recent: 1, estimate: 2 };
const worse = (a: Freshness, b: Freshness): Freshness => (FRESHNESS_RANK[a] >= FRESHNESS_RANK[b] ? a : b);

export function flightTotal(price: Price, brief: Brief): number {
  const people = Math.max(1, brief.travelers.adults + brief.travelers.children);
  return price.basis === "per_person" ? price.amount * people : price.amount;
}

export function stayTotal(price: Price, nights: number, brief: Brief): number {
  const n = Math.max(1, nights);
  if (price.basis === "total") return price.amount;
  if (price.basis === "per_person") return price.amount * Math.max(1, brief.travelers.adults) * n;
  return price.amount * n * roomsFor(brief);
}

function externalAmount(external: Record<string, unknown> | null): number | null {
  if (!external) return null;
  for (const key of ["price", "amount", "cost", "total"]) {
    const v = external[key];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (v !== null && typeof v === "object") {
      const amount = (v as Record<string, unknown>).amount;
      if (typeof amount === "number" && Number.isFinite(amount)) return amount;
    }
  }
  return null;
}

/**
 * Sums what the trip costs right now. Per slot: the decided option, else the proposed best_fit as a placeholder.
 * Lines are in slot order; zero-amount lines are omitted (flights and stays always get a line).
 */
export const computeBudget: Algos["computeBudget"] = ({ brief, slots, options }) => {
  const routeSlot = slots.find((s) => s.kind === "route");
  const route: RouteData | null = routeSlot ? dataOfKind(resolveOption(routeSlot, options, true), "route") : null;
  const fallbackNights = tripNights(brief) ?? 1;
  const lines: Line[] = [];

  for (const slot of slots) {
    if (slot.status === "waived") continue;
    const r = resolveOption(slot, options, true);
    if (!r) {
      const ext = slot.decision && slot.decision.optionId === null ? externalAmount(slot.decision.external) : null;
      if (ext !== null && ext !== 0) lines.push({ slotId: slot.slotId, label: slot.label, amount: money(ext), freshness: "recent" });
      continue;
    }
    const data = r.option.data;
    switch (data.kind) {
      case "flights":
        lines.push({ slotId: slot.slotId, label: slot.label, amount: money(flightTotal(data.price, brief)), freshness: data.price.freshness });
        break;
      case "stay": {
        const nights = route?.bases.find((b) => b.id === data.baseId)?.nights ?? fallbackNights;
        lines.push({ slotId: slot.slotId, label: slot.label, amount: money(stayTotal(data.price, nights, brief)), freshness: data.price.freshness });
        break;
      }
      case "days": {
        let sum = 0;
        for (const day of data.days) for (const item of day.items) sum += item.cost ?? 0;
        if (sum !== 0) lines.push({ slotId: slot.slotId, label: slot.label, amount: money(sum), freshness: "estimate" });
        break;
      }
      case "dining": {
        let sum = 0;
        for (const pick of data.picks) sum += pick.estCost ?? 0;
        if (sum !== 0) lines.push({ slotId: slot.slotId, label: slot.label, amount: money(sum), freshness: "estimate" });
        break;
      }
      case "logistics": {
        let sum = 0;
        let freshness: Freshness = "recent";
        for (const item of data.items) {
          // What the traveler added, plus entry paperwork they cannot travel without (unless they said to leave it out).
          const counted = item.choice === "add" || (item.category === "entry" && item.choice !== "skip");
          if (!counted || item.cost === null) continue;
          sum += item.cost;
          if (item.sources.length === 0) freshness = worse(freshness, "estimate");
        }
        if (sum !== 0) lines.push({ slotId: slot.slotId, label: slot.label, amount: money(sum), freshness });
        break;
      }
      case "route":
        break;
    }
  }

  const total = money(lines.reduce((s, l) => s + l.amount, 0));
  return { currency: brief.budget.currency, cap: effectiveCap(brief), total, lines };
};
