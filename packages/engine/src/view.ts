import { CREW } from "@trip/protocol";
import type { CrewStatus, MapFeature, TripOption, TripStatus, TripSummary, TripView } from "@trip/protocol";
import { AIRPORTS } from "./airports";
import { mergeDining } from "./algos/meals";
import { planTables, truthful } from "./faults";
import { bookables, bookingPending, bookingProgress, bookingsView } from "./booking";
import { wayOf } from "./journey";
import type { Way } from "@trip/protocol";
import { BUDGET_Q, budgetChipLabel, budgetQuestion } from "./brief";
import { currentBudget } from "./cards";
import { isLockedStatus, lifecycleStatus, statusFor, tripEnd } from "./lifecycle";
import { isMock } from "./mode";
import { PRIMARY, isActive, isLocked, isSettled } from "./ops";
import { chosenOption, likelyOption, orderedSlots, routeDecided, workingRoute } from "./slots";
import { cardToProtocol, optionToProtocol, type TaskRec, type TripState } from "./state";

export { isMock };

const lastNote = (t: TaskRec | undefined): string | null => t?.progress[t.progress.length - 1]?.note ?? null;

function crew(s: TripState, total: number): CrewStatus[] {
  const anyActive = s.tasks.some((t) => isActive(t));
  return CREW.map((c): CrewStatus => {
    if (c.id === "director") {
      const waiting = s.cards.some((x) => x.state === "shown" && PRIMARY.has(x.payload.type));
      return { id: c.id, state: anyActive ? "working" : s.cards.length > 1 ? "done" : "idle", note: anyActive ? (waiting ? "Next card is being prepared" : "Pacing the journey") : null };
    }
    if (c.id === "budget") return { id: c.id, state: total > 0 ? "done" : "idle", note: null };
    // The Concierge also speaks through templates, so it has "done" something as soon as it has said something.
    if (c.id === "concierge" && !s.tasks.some((t) => t.agent === "concierge" && (isActive(t) || t.status === "failed"))) {
      return { id: c.id, state: s.cards.some((x) => x.payload.type === "message") ? "done" : "idle", note: null };
    }
    const mine = s.tasks.filter((t) => t.agent === c.id);
    const active = mine.filter((t) => isActive(t)).sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));
    if (active.length > 0) {
      const withNote = active.find((t) => t.progress.length > 0);
      return { id: c.id, state: "working", note: lastNote(withNote) };
    }
    const finished = mine.filter((t) => t.status === "done" || t.status === "failed").sort((a, b) => (a.finishedAt ?? "").localeCompare(b.finishedAt ?? "")).pop();
    if (c.id === "memory_keeper" && !finished) return { id: c.id, state: s.meta.memoryPrompted ? "done" : "idle", note: null };
    if (!finished) return { id: c.id, state: "idle", note: null };
    return { id: c.id, state: finished.status === "failed" ? "failed" : "done", note: finished.status === "failed" ? finished.error?.slice(0, 140) ?? null : lastNote(finished) };
  });
}

function mapFeatures(s: TripState): MapFeature[] {
  const out: MapFeature[] = [];
  const pin = (f: Omit<Extract<MapFeature, { kind: "pin" }>, "kind" | "dayIndex" | "optionId"> & { dayIndex?: number | null; optionId?: string | null }): void => {
    if (!Number.isFinite(f.lat) || !Number.isFinite(f.lng)) return;
    if (f.lat === 0 && f.lng === 0) return; // an unlocated place, not a point in the Gulf of Guinea
    out.push({ kind: "pin", id: f.id, role: f.role, label: f.label, lat: f.lat, lng: f.lng, dayIndex: f.dayIndex ?? null, optionId: f.optionId ?? null });
  };
  const R = workingRoute(s);
  const decided = routeDecided(s);

  if (decided && R) {
    for (const b of R.data.bases) pin({ id: `base:${b.id}`, role: "base", label: b.name, lat: b.lat, lng: b.lng, optionId: R.id });
  } else {
    // Before a shape is chosen every proposed base is a candidate.
    const seen = new Set<string>();
    for (const o of s.optionsOf("route")) {
      if (o.status !== "proposed" || o.data.kind !== "route") continue;
      for (const b of o.data.bases) {
        if (seen.has(b.id)) continue;
        seen.add(b.id);
        pin({ id: `base:${b.id}`, role: "candidate", label: b.name, lat: b.lat, lng: b.lng, optionId: o.id });
      }
    }
  }

  for (const slot of s.slots) {
    if (slot.kind !== "stay") continue;
    const chosen = chosenOption(s, slot.slotId);
    if (chosen && chosen.data.kind === "stay") {
      pin({ id: `stay:${chosen.id}`, role: "stay", label: chosen.data.name, lat: chosen.data.lat, lng: chosen.data.lng, optionId: chosen.id });
      continue;
    }
    const card = s.cards.find((c) => c.slotId === slot.slotId && c.state === "shown" && c.payload.type === "options");
    if (card && card.payload.type === "options") {
      for (const id of card.payload.optionIds) {
        const o = s.option(id);
        if (o && o.data.kind === "stay") pin({ id: `stay:${o.id}`, role: "candidate", label: o.data.name, lat: o.data.lat, lng: o.data.lng, optionId: o.id });
      }
    }
  }

  if (decided && R) {
    const origin = s.trip.brief.origin?.airport ? AIRPORTS[s.trip.brief.origin.airport] : undefined;
    const entry = AIRPORTS[R.data.entryAirport];
    if (entry) pin({ id: `airport:${R.data.entryAirport}`, role: "airport", label: R.data.entryAirport, lat: entry.lat, lng: entry.lng });
    if (origin && entry) out.push({ kind: "path", id: "flight:outbound", role: "flight", dayIndex: null, points: [{ lat: origin.lat, lng: origin.lng }, { lat: entry.lat, lng: entry.lng }] });
    if (R.data.bases.length > 1) out.push({ kind: "path", id: "transfer:bases", role: "transfer", dayIndex: null, points: R.data.bases.map((b) => ({ lat: b.lat, lng: b.lng })) });
  }

  // Day paths and activity pins from the decided plan, or the one currently on offer.
  const daysSlot = s.slot("days");
  const daysCard = s.cards.find((c) => c.payload.type === "day_plan" && c.state === "shown");
  const daysOpt = chosenOption(s, "days") ?? (daysCard && daysSlot && !daysSlot.speculative ? likelyOption(s, "days") : null);
  if (daysOpt && daysOpt.data.kind === "days") {
    for (const d of daysOpt.data.days) {
      const pts: { lat: number; lng: number }[] = [];
      for (const it of d.items) {
        if (it.lat == null || it.lng == null) continue;
        pts.push({ lat: it.lat, lng: it.lng });
        if (it.type === "activity" || it.type === "anchor") pin({ id: `activity:${d.index}:${it.id}`, role: "activity", label: it.title, lat: it.lat, lng: it.lng, dayIndex: d.index, optionId: daysOpt.id });
      }
      if (pts.length >= 2) out.push({ kind: "path", id: `day:${d.index}`, role: "day", dayIndex: d.index, points: pts });
    }
  }
  const dining = chosenOption(s, "dining");
  if (dining && dining.data.kind === "dining") {
    for (const p of dining.data.picks) if (p.lat != null && p.lng != null) pin({ id: `dining:${p.id}`, role: "dining", label: p.name, lat: p.lat, lng: p.lng, dayIndex: p.dayIndex, optionId: dining.id });
  }
  return out;
}

export function progressOf(s: TripState): { required: number; decided: number } {
  const required = s.slots.filter((x) => x.required);
  return { required: required.length, decided: required.filter((x) => isSettled(x)).length };
}

/** The one read model the Studio renders. Pure function of the loaded state. */
export function buildView(s: TripState): TripView {
  const feed = s.cards
    .filter((c) => c.state === "shown" || c.state === "answered")
    .sort((a, b) => (a.shownAt ?? a.createdAt).localeCompare(b.shownAt ?? b.createdAt) || a.createdAt.localeCompare(b.createdAt))
    .map(cardToProtocol);

  const ids = new Set<string>();
  for (const c of feed) {
    const p = c.payload;
    if (p.type === "options") { p.optionIds.forEach((id) => ids.add(id)); ids.add(p.pickId); if (p.chosenId) ids.add(p.chosenId); }
    else if (p.type === "day_plan" || p.type === "dining" || p.type === "checklist") ids.add(p.optionId);
  }
  for (const slot of s.slots) if (slot.decision?.optionId) ids.add(slot.decision.optionId);
  const options: Record<string, TripOption> = {};
  for (const id of ids) {
    const o = s.option(id);
    if (o) options[id] = optionToProtocol(o);
  }

  // Once dining is decided the day plan reads as one plan: each meal is named after the place chosen for it.
  const diningOpt = chosenOption(s, "dining");
  const daysOpt = chosenOption(s, "days");
  if (diningOpt && diningOpt.data.kind === "dining" && daysOpt && daysOpt.data.kind === "days") {
    // A table the day no longer reaches is not on the day plan, so it is not on the dining list either.
    const kept = planTables(s, daysOpt.data.days);
    const shown = options[diningOpt.id];
    if (shown && shown.data.kind === "dining") options[diningOpt.id] = { ...shown, data: { kind: "dining", picks: kept, ...(shown.data.signatureDishes ? { signatureDishes: shown.data.signatureDishes } : {}) } };
    for (const c of feed) if (c.payload.type === "dining" && c.payload.optionId === diningOpt.id) c.payload = { ...c.payload, picks: kept };
    const merged = truthful(mergeDining(daysOpt.data.days, kept));
    const o = options[daysOpt.id];
    if (o && o.data.kind === "days") options[daysOpt.id] = { ...o, data: { ...o.data, days: merged } };
    for (const c of feed) if (c.payload.type === "day_plan" && c.payload.optionId === daysOpt.id) c.payload = { ...c.payload, days: merged };
  }

  // The budget question's chips are written in the currency the traveler sees, with the rate known at read time.
  for (const c of feed) {
    if (c.payload.type !== "ask" || c.state !== "shown" || !c.payload.questions.some((q) => q.id === BUDGET_Q && q.answer == null)) continue;
    const prompt = budgetQuestion(s.trip.brief, s.meta.fx).prompt;
    c.payload = { ...c.payload, questions: c.payload.questions.map((q) => (q.id === BUDGET_Q && q.answer == null ? { ...q, prompt, chips: q.chips.map((chip) => ({ value: chip.value, label: budgetChipLabel(chip.value, s.trip.brief, s.meta.fx) })) } : q)) };
  }

  const budget = currentBudget(s);
  const progress = progressOf(s);
  const remaining = progress.required - progress.decided;
  // Derived on read: a trip whose start date has come is "traveling" before any tick has written it down.
  const status = lifecycleStatus(s);
  return {
    trip: {
      id: s.trip.id, title: s.trip.title, status, version: s.trip.version, amending: s.meta.flags.amending, brief: s.trip.brief,
      shareToken: s.trip.shareToken, lastSeq: s.trip.lastSeq, createdAt: s.trip.createdAt,
    },
    slots: orderedSlots(s),
    feed,
    options,
    crew: crew(s, budget.total),
    budget,
    taste: s.taste,
    map: mapFeatures(s),
    progress: { ...progress, estSecondsLeft: isLocked(s) ? 0 : remaining * 30 },
    mock: s.meta.mock ?? isMock(),
    ...(wayOf(s) ? { way: wayOf(s) as Way } : {}),
    ...((s.meta.unmet ?? []).some((u) => !u.acknowledged) ? { unmet: (s.meta.unmet ?? []).filter((u) => !u.acknowledged) } : {}),
    ...afterPlan(s, status),
    ...(s.meta.lineage ? { lineage: s.meta.lineage } : {}),
  };
}

/** Bookings, monitor updates and the debrief state: shared by the Studio view and the dossier. */
export function afterPlan(s: TripState, status: TripStatus, o: { redact?: boolean } = {}): Pick<TripView, "bookings" | "bookables" | "bookingProgress" | "bookingPending" | "updates" | "monitor" | "debrief"> {
  const locked = isLockedStatus(status);
  return {
    bookings: bookingsView(s, o),
    bookables: bookables(s),
    bookingProgress: bookingProgress(s),
    bookingPending: bookingPending(s),
    updates: [...(s.meta.updates ?? [])].reverse(),
    monitor: { enabled: s.flags["monitor.enabled"] && locked && status !== "completed", lastCheckedAt: s.meta.monitor?.lastCheckedAt ?? null },
    debrief: { available: locked, done: Boolean(s.meta.debrief?.done) },
  };
}

export function summaryOf(row: { id: string; title: string; status: string; version: number; brief: unknown; progress: unknown; next_action: unknown; updated_at: unknown }): TripSummary {
  const brief = (row.brief ?? {}) as { dates?: { start?: string | null; end?: string | null } };
  const progress = (row.progress ?? {}) as { required?: number; decided?: number };
  const meta = (row.next_action ?? {}) as { nextAction?: string | null; bookingProgress?: { booked?: number; total?: number } | null; returned?: boolean | null };
  const booking = { booked: Number(meta.bookingProgress?.booked ?? 0), total: Number(meta.bookingProgress?.total ?? 0) };
  const nights = (row.brief as { nights?: number | null } | null)?.nights ?? null;
  const status = statusFor({
    status: row.status as TripSummary["status"], start: brief.dates?.start ?? null, end: tripEnd({ dates: { start: brief.dates?.start ?? null, end: brief.dates?.end ?? null }, nights }),
    booked: booking.booked, total: booking.total, returned: Boolean(meta.returned), today: new Date().toISOString().slice(0, 10),
  });
  return {
    id: row.id, title: row.title, status, version: Number(row.version), ...(isLockedStatus(status) ? { booking } : {}),
    dates: { start: brief.dates?.start ?? null, end: brief.dates?.end ?? null },
    progress: { required: Number(progress.required ?? 0), decided: Number(progress.decided ?? 0) },
    nextAction: typeof meta.nextAction === "string" ? meta.nextAction : null,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
  };
}
