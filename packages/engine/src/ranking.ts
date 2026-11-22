import { doorToDoorOverheadHours, modeOf } from "@trip/knowledge";
import type { Brief, OptionData, OptionRole } from "@trip/protocol";
import { algos } from "./algos";
import { buildOptionsCard } from "./cards";
import type { Ranked } from "./contracts";
import { tripModes } from "./journey";
import { cardForSlot } from "./ops";
import { kindOf, workingRoute, STAY } from "./slots";
import type { TripState } from "./state";
import { becauseFor } from "./text";

const ROLES: OptionRole[] = ["best_fit", "best_value", "wildcard"];

/** Keeps the ranker's order, makes roles unique, and guarantees a best fit. */
export function normalizeRoles(ranked: Ranked[], preferredId?: string): Ranked[] {
  const seen = new Set<OptionRole>();
  let out = ranked.map((r) => {
    if (r.role && !seen.has(r.role)) { seen.add(r.role); return { ...r }; }
    return { ...r, role: null };
  });
  const preferred = preferredId ? out.find((r) => r.id === preferredId) : undefined;
  if (preferred && preferred.role !== "best_fit") {
    // The strategist's recommendation leads; the rest keep their relative order.
    const rest = out.filter((r) => r.id !== preferred.id);
    out = [{ ...preferred, role: "best_fit" }, ...rest.map((r, i) => ({ ...r, role: ROLES[i + 1] ?? null }))];
  } else if (!out.some((r) => r.role === "best_fit") && out[0]) {
    out = out.map((r, i) => ({ ...r, role: ROLES[i] ?? null }));
  }
  return out;
}

const priceOf = (d: OptionData): number | null => (d.kind === "stay" || d.kind === "flights" ? d.price.amount : null);
const hourOf = (local: string | null): number | null => (local && /T\d{2}:\d{2}/.test(local) ? Number(local.slice(11, 13)) + Number(local.slice(14, 16)) / 60 : null);

/** True when two options would read as the same choice to a traveler. */
function muchAlike(a: OptionData, b: OptionData): boolean {
  if (a.kind === "flights" && b.kind === "flights") {
    const ha = hourOf(a.outbound.arriveLocal), hb = hourOf(b.outbound.arriveLocal);
    const da = hourOf(a.inbound.departLocal), db = hourOf(b.inbound.departLocal);
    const sameTimes = ha !== null && hb !== null && Math.abs(ha - hb) < 2 && da !== null && db !== null && Math.abs(da - db) < 2;
    const sameShape = a.outbound.stops === b.outbound.stops && a.inbound.stops === b.inbound.stops && a.outbound.via.join() === b.outbound.via.join() && (a.outbound.airline ?? "") === (b.outbound.airline ?? "");
    const samePrice = Math.abs(a.price.amount - b.price.amount) <= Math.max(a.price.amount, b.price.amount) * 0.05;
    return sameShape && samePrice && (sameTimes || ha === null || hb === null);
  }
  return false;
}

/**
 * Roles have to mean what they say on the card: "best value" is strictly cheaper than the best fit (otherwise the
 * role goes to the best-scoring cheaper candidate, or to nobody), and the wildcard is not a near-copy of either.
 */
export function honestRoles(ranked: Ranked[], cands: { id: string; data: OptionData }[]): Ranked[] {
  const data = new Map(cands.map((c) => [c.id, c.data] as const));
  const out = ranked.map((r) => ({ ...r }));
  const fit = out.find((r) => r.role === "best_fit");
  const fitData = fit ? data.get(fit.id) : undefined;
  const fitPrice = fitData ? priceOf(fitData) : null;
  if (!fit || !fitData || fitPrice === null) return out;
  const cheaper = (r: Ranked): boolean => {
    const d = data.get(r.id);
    const p = d ? priceOf(d) : null;
    return p !== null && p < fitPrice * 0.97;
  };
  const value = out.find((r) => r.role === "best_value");
  if (value && !cheaper(value)) {
    value.role = null;
    const next = out.filter((r) => r.role === null && r.id !== value.id && cheaper(r)).sort((a, b) => b.scores.value - a.scores.value || b.scores.total - a.scores.total)[0];
    if (next) next.role = "best_value";
  }
  const valueData = data.get(out.find((r) => r.role === "best_value")?.id ?? "");
  const wild = out.find((r) => r.role === "wildcard");
  const alike = (r: Ranked): boolean => {
    const d = data.get(r.id);
    return !!d && (muchAlike(d, fitData) || (!!valueData && muchAlike(d, valueData)));
  };
  if (wild && alike(wild)) {
    wild.role = null;
    const next = out.find((r) => r.role === null && r.id !== wild.id && !alike(r));
    if (next) next.role = "wildcard";
  }
  return out;
}

/** Ranks flight or stay candidates of a slot against the traveler's current taste and brief. */
export function rankSlot(s: TripState, slotId: string, cands: { id: string; title: string; data: OptionData }[]): Ranked[] {
  if (kindOf(slotId) === "stay") {
    const baseId = slotId.slice(STAY.length);
    const base = workingRoute(s)?.data.bases.find((b) => b.id === baseId);
    const first = cands[0]?.data;
    const center = base ? { lat: base.lat, lng: base.lng } : first && first.kind === "stay" ? { lat: first.lat, lng: first.lng } : { lat: 0, lng: 0 };
    const stays = cands.flatMap((c) => (c.data.kind === "stay" ? [{ id: c.id, title: c.title, data: c.data }] : []));
    return algos.rankStays(stays, { taste: s.taste, brief: s.trip.brief, center });
  }
  const flights = cands.flatMap((c) => (c.data.kind === "flights" ? [{ id: c.id, title: c.title, data: c.data }] : []));
  return algos.rankFlights(flights, { taste: s.taste, brief: s.trip.brief });
}

/**
 * Taste moved (a duel, a choice): flight and stay options that are stored but not yet in front of the traveler
 * are ranked again, so the card they will see reflects what was just learned. Cards already on screen and
 * decided slots are left alone.
 */
export function rerankPending(s: TripState): string[] {
  const changed: string[] = [];
  for (const slot of s.slots) {
    if ((slot.kind !== "flights" && slot.kind !== "stay") || slot.status !== "options_ready" || slot.decision) continue;
    const card = cardForSlot(s, slot.slotId);
    if (card && card.state !== "candidate") continue;
    const open = s.optionsOf(slot.slotId).filter((o) => o.status === "proposed");
    if (open.length < 2) continue;
    const scored = honestRoles(normalizeRoles(rankSlot(s, slot.slotId, open.map((o) => ({ id: o.id, title: o.title, data: o.data })))), open);
    // Getting there keeps its order of ways (the train before the plane where that is the sensible way, and never what
    // the traveler ruled out) however the taste moved: the same rule as when the options first came in.
    const R = slot.kind === "flights" ? workingRoute(s) : null;
    const ranked = R ? modeRoles(scored, open, tripModes(s, R.data), s.trip.brief) : scored;
    if (ranked.length === 0) continue;
    const before = open.map((o) => `${o.id}:${o.role ?? ""}`).join("|");
    for (const o of open) {
      const r = ranked.find((x) => x.id === o.id);
      o.role = r?.role ?? null;
      o.scores = r?.scores ?? o.scores;
      o.because = becauseFor(o.data, s.taste) || o.because;
    }
    // Stored order follows the new ranking, so "first proposed" fallbacks agree with the roles.
    const ords = open.map((o) => o.ord).sort((a, b) => a - b);
    ranked.forEach((r, i) => {
      const o = open.find((x) => x.id === r.id);
      const ord = ords[i];
      if (o && ord !== undefined) o.ord = ord;
    });
    if (before === open.map((o) => `${o.id}:${o.role ?? ""}`).join("|")) continue;
    changed.push(slot.slotId);
    if (card) buildOptionsCard(s, slot.slotId, card.meta.pre ? { pre: card.meta.pre } : {});
  }
  if (changed.length > 0) s.event("options.reranked", { slotIds: changed, reason: "taste" });
  return changed;
}

/**
 * Roles when getting there is not only by air. The best fit is the best-scored option of the most sensible way for
 * this pair (the train before the plane from New York to Boston); the best value is the cheapest for the whole party
 * among the rest, when it really is cheaper (one car for four, the coach for one); the wildcard is the fastest door
 * to door of what is left, by a different way. With only flights on the table the ranking stands as it is.
 */
export function modeRoles(ranked: Ranked[], cands: { id: string; data: OptionData }[], modes: string[], brief: Brief): Ranked[] {
  const data = new Map(cands.flatMap((c) => (c.data.kind === "flights" ? [[c.id, c.data] as const] : [])));
  const modeOfId = (id: string): string => modeOf(data.get(id)?.outbound);
  if (!ranked.some((r) => modeOfId(r.id) !== "flight")) return ranked;
  const people = Math.max(1, brief.travelers.adults + brief.travelers.children);
  const total = (id: string): number => { const d = data.get(id); return d ? (d.price.basis === "per_person" ? d.price.amount * people : d.price.amount) : Number.POSITIVE_INFINITY; };
  const door = (id: string): number => { const d = data.get(id); return d && d.outbound.durationHours != null ? d.outbound.durationHours + doorToDoorOverheadHours(modeOf(d.outbound)) : Number.POSITIVE_INFINITY; };
  const first = modes.find((m) => ranked.some((r) => modeOfId(r.id) === m));
  const fit = ranked.find((r) => modeOfId(r.id) === first) ?? ranked[0];
  if (!fit) return ranked;
  const rest = ranked.filter((r) => r.id !== fit.id);
  const value = [...rest].filter((r) => total(r.id) < total(fit.id) * 0.97).sort((a, b) => total(a.id) - total(b.id) || b.scores.total - a.scores.total)[0];
  const left = rest.filter((r) => r.id !== value?.id);
  const other = left.filter((r) => modeOfId(r.id) !== modeOfId(fit.id) && modeOfId(r.id) !== (value ? modeOfId(value.id) : ""));
  const wild = [...(other.length > 0 ? other : left)].sort((a, b) => door(a.id) - door(b.id) || b.scores.total - a.scores.total)[0];
  const role = (r: Ranked): Ranked["role"] => (r.id === fit.id ? "best_fit" : r.id === value?.id ? "best_value" : r.id === wild?.id ? "wildcard" : null);
  return [fit, ...(value ? [value] : []), ...(wild ? [wild] : []), ...ranked.filter((r) => r.id !== fit.id && r.id !== value?.id && r.id !== wild?.id)].map((r) => ({ ...r, role: role(r) }));
}

