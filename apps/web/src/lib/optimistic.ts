import type { Action, Card, TripOption, TripView } from "@trip/protocol";
import { previewBrief } from "./brief";

export interface ActionMeta {
  /** For edit_brief coming from an assumption chip: what the chip should read while the engine catches up. */
  assumption?: { field: string; label: string };
  /** The same, for an edit that changes several fields at once (the "Trip details" form). */
  assumptions?: { field: string; label: string }[];
}

export interface PendingAction {
  id: number;
  action: Action;
  at: string;
  meta?: ActionMeta;
}

function findCard(view: TripView, cardId: string): Card | undefined {
  return view.feed.find((c) => c.id === cardId);
}

function estimateCost(view: TripView, option: TripOption): { amount: number; freshness: "live" | "recent" | "estimate" } | null {
  const d = option.data;
  if (d.kind === "flights") return { amount: d.price.amount, freshness: d.price.freshness };
  if (d.kind === "stay") {
    let nights = 1;
    for (const o of Object.values(view.options)) {
      if (o.data.kind !== "route") continue;
      const base = o.data.bases.find((b) => b.id === d.baseId);
      if (base && (o.status === "chosen" || nights === 1)) nights = base.nights;
    }
    return { amount: d.price.amount * (d.price.basis === "per_night" ? nights : 1), freshness: d.price.freshness };
  }
  return null;
}

function decideSlot(view: TripView, slotId: string, optionId: string | null, by: "user" | "delegated", at: string): void {
  const slot = view.slots.find((s) => s.slotId === slotId);
  if (slot) {
    const wasDecided = slot.status === "decided" || slot.status === "locked";
    slot.status = "decided";
    slot.decision = { optionId, by, reason: null, external: null, at };
    if (!wasDecided && slot.required) view.progress.decided = Math.min(view.progress.required, view.progress.decided + 1);
  }
  if (!optionId) return;
  const option = view.options[optionId];
  if (!option) return;
  for (const o of Object.values(view.options)) {
    if (o.slotId === slotId && o.status === "chosen") o.status = "proposed";
  }
  option.status = "chosen";

  const cost = estimateCost(view, option);
  if (cost && !view.budget.lines.some((l) => l.slotId === slotId)) {
    view.budget.lines.push({ slotId, label: slot?.label ?? option.title, amount: cost.amount, freshness: cost.freshness });
    view.budget.total += cost.amount;
  }

  // Map: the chosen candidate becomes a real pin, the other candidates of that slot go away.
  const siblings = new Set(Object.values(view.options).filter((o) => o.slotId === slotId).map((o) => o.id));
  view.map = view.map.filter((f) => !(f.kind === "pin" && f.role === "candidate" && f.optionId && siblings.has(f.optionId) && f.optionId !== optionId));
  for (const f of view.map) {
    if (f.kind === "pin" && f.role === "candidate" && f.optionId === optionId) f.role = option.data.kind === "stay" ? "stay" : "base";
  }
}

function mutate(view: TripView, p: PendingAction): void {
  const a = p.action;
  switch (a.type) {
    case "say": {
      view.feed.push({
        id: `optimistic-${p.id}`, tripId: view.trip.id, slotId: null, state: "shown",
        payload: { type: "user_message", text: a.text }, score: {}, shownAt: p.at, createdAt: p.at,
      });
      return;
    }
    case "answer": {
      const card = findCard(view, a.cardId);
      if (!card || card.payload.type !== "ask") return;
      for (const q of card.payload.questions) {
        const v = a.answers[q.id];
        if (v != null) q.answer = v;
      }
      if (card.payload.questions.every((q) => q.answer != null)) card.state = "answered";
      return;
    }
    case "edit_brief": {
      // Reflect the edit at once (trip bar, assumption chips); the engine reconciles the real brief, and may
      // ask for confirmation first when the change touches decisions already made.
      try { view.trip.brief = previewBrief(view.trip.brief, a.patch); } catch { /* keep the server's brief */ }
      const edits = [...(p.meta?.assumption ? [p.meta.assumption] : []), ...(p.meta?.assumptions ?? [])];
      for (const { field, label } of edits) {
        for (const card of view.feed) {
          if (card.payload.type !== "ask") continue;
          for (const as of card.payload.assumptions) if (as.field === field) { as.label = label; as.source = "stated"; as.confidence = 1; }
        }
      }
      return;
    }
    case "duel_pick": {
      const card = findCard(view, a.cardId);
      if (!card || card.payload.type !== "duel") return;
      card.payload.picked = a.choice;
      card.state = "answered";
      return;
    }
    case "choose":
    case "delegate": {
      const card = [...view.feed].reverse().find((c) => c.payload.type === "options" && c.payload.slotId === a.slotId && c.state === "shown");
      const optionId = a.type === "choose" ? a.optionId : card && card.payload.type === "options" ? card.payload.pickId : null;
      if (card && card.payload.type === "options" && optionId) {
        card.payload.chosenId = optionId;
        card.payload.delegated = a.type === "delegate";
        card.state = "answered";
      }
      if (optionId) decideSlot(view, a.slotId, optionId, a.type === "delegate" ? "delegated" : "user", p.at);
      return;
    }
    case "reject": {
      const option = view.options[a.optionId];
      if (option) { option.status = "rejected"; option.rejection = a.reason ?? null; }
      view.map = view.map.filter((f) => !(f.kind === "pin" && f.role === "candidate" && f.optionId === a.optionId));
      return;
    }
    case "accept": {
      const card = findCard(view, a.cardId);
      if (!card) return;
      const pl = card.payload;
      if (pl.type === "day_plan" || pl.type === "dining" || pl.type === "checklist") {
        pl.accepted = true;
        card.state = "answered";
        decideSlot(view, pl.slotId, pl.optionId, "user", p.at);
      }
      return;
    }
    case "discovery": {
      const card = findCard(view, a.cardId);
      if (!card || card.payload.type !== "discovery") return;
      card.payload.accepted = a.accept;
      card.state = "answered";
      return;
    }
    case "notice_choice": {
      const card = findCard(view, a.cardId);
      if (!card || card.payload.type !== "notice") return;
      card.payload.choice = a.choice;
      card.state = "answered";
      return;
    }
    case "checklist_set": {
      const card = findCard(view, a.cardId);
      if (!card || card.payload.type !== "checklist") return;
      const item = card.payload.items.find((i) => i.id === a.itemId);
      if (item) item.choice = a.choice;
      return;
    }
    case "memory_answer": {
      const card = findCard(view, a.cardId);
      if (!card || card.payload.type !== "memory_prompt") return;
      card.payload.choice = a.choice;
      card.state = "answered";
      return;
    }
    case "gate": {
      const card = findCard(view, a.cardId);
      if (!card || card.payload.type !== "gate") return;
      card.payload.accepted = a.accept;
      card.state = "answered";
      return;
    }
    case "lock": {
      const card = [...view.feed].reverse().find((c) => c.payload.type === "review");
      if (card && card.payload.type === "review") { card.payload.locked = true; card.state = "answered"; }
      return;
    }
    case "reopen": {
      const slot = view.slots.find((s) => s.slotId === a.slotId);
      if (slot && (slot.status === "decided" || slot.status === "locked")) {
        slot.status = "options_ready";
        if (slot.required) view.progress.decided = Math.max(0, view.progress.decided - 1);
      }
      return;
    }
    case "waive": {
      const slot = view.slots.find((s) => s.slotId === a.slotId);
      if (slot) slot.status = "waived";
      return;
    }
    case "vibe_pick": {
      const card = findCard(view, a.cardId);
      if (!card || card.payload.type !== "vibe_board") return;
      const tiles = card.payload.tiles;
      card.payload.picked = [...new Set(a.picks)].filter((id) => tiles.some((t) => t.id === id));
      card.state = "answered";
      return;
    }
    case "debrief_answer": {
      const card = findCard(view, a.cardId);
      if (!card || card.payload.type !== "debrief") return;
      const pl = card.payload;
      pl.bestId = a.bestId && pl.activities.some((x) => x.id === a.bestId) ? a.bestId : null;
      pl.issues = a.issues.filter((v) => pl.issueChips.some((c) => c.value === v));
      pl.note = a.note?.trim() || null;
      pl.pace = a.pace;
      pl.answered = true;
      card.state = "answered";
      if (view.debrief) view.debrief.done = true;
      return;
    }
    case "booking_mark": {
      // "Mark as booked" needs no agent: the row can say Booked at once.
      const itemId = a.itemId ?? null;
      const target = view.bookables?.find((b) => b.slotId === a.slotId && (b.itemId ?? null) === itemId);
      if (!target || !view.bookables) return;
      const was = target.booked;
      target.booked = true;
      const rest = (view.bookings ?? []).filter((r) => !(r.status === "attached" && r.slotId === a.slotId && (r.itemId ?? null) === itemId));
      view.bookings = [...rest, {
        id: `optimistic-${p.id}`, slotId: a.slotId, itemId, label: target.label, source: "manual", status: "attached", mismatches: [], fileId: null, fileName: null, attachedAt: p.at,
        booking: {
          kind: target.kind, provider: a.provider?.trim() || null, confirmationCode: a.code?.trim() || null, travelerNames: [], startDate: null, endDate: null, startTime: null, endTime: null,
          flightNumbers: [], fromAirport: null, toAirport: null, propertyName: null, address: null, pricePaid: null, currency: null, cancellation: null,
        },
      }];
      if (!was && target.required && view.bookingProgress) view.bookingProgress = { ...view.bookingProgress, booked: Math.min(view.bookingProgress.total, view.bookingProgress.booked + 1) };
      return;
    }
    case "booking_remove": {
      const rec = view.bookings?.find((r) => r.id === a.bookingId);
      if (!rec || !view.bookings) return;
      view.bookings = view.bookings.filter((r) => r.id !== rec.id);
      const target = rec.status === "attached" ? view.bookables?.find((b) => b.slotId === rec.slotId && (b.itemId ?? null) === (rec.itemId ?? null)) : undefined;
      if (target?.booked) {
        target.booked = false;
        if (target.required && view.bookingProgress) view.bookingProgress = { ...view.bookingProgress, booked: Math.max(0, view.bookingProgress.booked - 1) };
      }
      return;
    }
    default:
      return; // refine, express, undo, focus, explain, amend, bring_own, booking_submit, booking_resolve, archive, debrief_start, hesitate: the engine answers
  }
}

/** Server view + every in-flight action replayed on top. Pure: never mutates its input. */
export function applyOptimistic(server: TripView, pending: PendingAction[]): TripView {
  if (pending.length === 0) return server;
  const view = structuredClone(server);
  for (const p of pending) {
    try {
      mutate(view, p);
    } catch {
      /* an optimistic patch must never break rendering; the next server view corrects it */
    }
  }
  // The clone gave everything a new identity; hand back the server's own objects for whatever the patches left alone,
  // so a tap re-renders the card it touched and not the whole lane.
  return shareStructure(server, view);
}

/**
 * Carries object identity over from the previous view wherever content is unchanged: a card, an option, a slot
 * or a whole section that serializes the same keeps its old reference. Memoized components and effect
 * dependencies then see "nothing changed" for everything a refetch did not touch.
 */
export function shareStructure(prev: TripView | null, next: TripView): TripView {
  if (!prev) return next;
  const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);
  const keepList = <T extends object>(before: T[], after: T[], key: (x: T) => string): T[] => {
    const byKey = new Map(before.map((x) => [key(x), x]));
    let changed = before.length !== after.length;
    const out = after.map((x, i) => {
      const old = byKey.get(key(x));
      const kept = old && same(old, x) ? old : x;
      if (kept !== before[i]) changed = true;
      return kept;
    });
    return changed ? out : before;
  };
  const options: TripView["options"] = {};
  let optionsChanged = Object.keys(prev.options).length !== Object.keys(next.options).length;
  for (const [id, o] of Object.entries(next.options)) {
    const old = prev.options[id];
    const kept = old && same(old, o) ? old : o;
    if (kept !== old) optionsChanged = true;
    options[id] = kept;
  }
  return {
    ...next,
    trip: same(prev.trip, next.trip) ? prev.trip : next.trip,
    slots: keepList(prev.slots, next.slots, (s) => s.slotId),
    feed: keepList(prev.feed, next.feed, (c) => c.id),
    options: optionsChanged ? options : prev.options,
    crew: same(prev.crew, next.crew) ? prev.crew : next.crew,
    budget: same(prev.budget, next.budget) ? prev.budget : next.budget,
    taste: same(prev.taste, next.taste) ? prev.taste : next.taste,
    map: same(prev.map, next.map) ? prev.map : next.map,
    progress: same(prev.progress, next.progress) ? prev.progress : next.progress,
  };
}
