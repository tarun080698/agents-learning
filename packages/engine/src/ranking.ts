import type { OptionData, OptionRole } from "@trip/protocol";
import { algos } from "./algos";
import { buildOptionsCard } from "./cards";
import type { Ranked } from "./contracts";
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
    const ranked = normalizeRoles(rankSlot(s, slot.slotId, open.map((o) => ({ id: o.id, title: o.title, data: o.data }))));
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
