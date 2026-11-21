import { Booking } from "@trip/protocol";
import type { Action, AgentInput, AgentOutput, Bookable, BookingRecord } from "@trip/protocol";
import { inputsHash } from "./algos";
import { fmtDay, fmtRange, todayIso } from "./dates";
import { EngineError } from "./errors";
import { beginAmend } from "./lock";
import { decide, emitCard, isActive, isDecided, isExternal, resetSlot, say } from "./ops";
import { asFlights, asStay, chosenOption, daysOf, stayWindow, workingRoute, STAY } from "./slots";
import type { TaskRec, TripState } from "./state";
import { ensureTask } from "./tasks";

type Of<T extends Action["type"]> = Extract<Action, { type: T }>;

/* ------------------------------------------------------------------ */
/* What can be booked                                                    */
/* ------------------------------------------------------------------ */

const ymd = (local: string | null | undefined): string | null => (local && /^\d{4}-\d{2}-\d{2}/.test(local) ? local.slice(0, 10) : null);

export const bookingsOf = (s: TripState): BookingRecord[] => s.meta.bookings ?? [];
const attachedFor = (s: TripState, slotId: string, itemId: string | null): BookingRecord | undefined =>
  bookingsOf(s).find((b) => b.status === "attached" && b.slotId === slotId && (b.itemId ?? null) === itemId);

interface Target extends Bookable {
  /** What the plan says, for checking a confirmation against it. */
  plan: { start: string | null; end: string | null; from: string | null; to: string | null; name: string | null };
}

/**
 * Everything in the plan that can carry a booking: the flights (unless skipped or booked outside), every stay, and
 * the activities that need booking ahead. Flights and stays are required; activities are not.
 */
export function bookableTargets(s: TripState): Target[] {
  const out: Target[] = [];
  const R = workingRoute(s);
  const flightsSlot = s.slot("flights");
  const flights = asFlights(chosenOption(s, "flights"));
  if (flightsSlot && isDecided(flightsSlot) && !isExternal(flightsSlot) && flights) {
    const start = ymd(flights.outbound.departLocal);
    const end = ymd(flights.inbound.departLocal);
    out.push({
      slotId: "flights", itemId: null, kind: "flight", label: ({ flight: "Flights", train: "Train tickets", coach: "Coach tickets", ferry: "Ferry tickets", drive: "The drive" } as const)[flights.outbound.mode ?? "flight"], required: (flights.outbound.mode ?? "flight") !== "drive", booked: !!attachedFor(s, "flights", null),
      detail: `${flights.outbound.from} ⇄ ${flights.outbound.to}${start ? ` · ${fmtDay(start)}${end ? ` – ${fmtDay(end)}` : ""}` : ""}`,
      plan: { start, end, from: flights.outbound.from, to: flights.outbound.to, name: flights.outbound.airline },
    });
  }
  for (const base of R?.data.bases ?? []) {
    const slotId = `${STAY}${base.id}`;
    const slot = s.slot(slotId);
    const stay = asStay(chosenOption(s, slotId));
    if (!slot || !isDecided(slot) || isExternal(slot) || !stay || !R) continue;
    const w = stayWindow(s.trip.brief, R.data, base.id);
    out.push({
      slotId, itemId: null, kind: "stay", label: s.slotMeta(slotId).label, required: true, booked: !!attachedFor(s, slotId, null),
      detail: `${stay.name}${w ? ` · ${fmtRange(w.checkIn, w.checkOut)}` : ""}`,
      plan: { start: w?.checkIn ?? null, end: w?.checkOut ?? null, from: null, to: null, name: stay.name },
    });
  }
  const daysSlot = s.slot("days");
  if (daysSlot && isDecided(daysSlot)) {
    const pool = new Map((s.meta.activities?.items ?? []).map((a) => [a.id, a] as const));
    const seen = new Set<string>();
    for (const day of daysOf(chosenOption(s, "days"))) {
      for (const it of day.items) {
        const act = it.activityId ? pool.get(it.activityId) : undefined;
        if (!act || !act.needsBooking || seen.has(act.id)) continue;
        seen.add(act.id);
        out.push({
          slotId: "days", itemId: act.id, kind: "activity", label: act.name, required: false, booked: !!attachedFor(s, "days", act.id),
          detail: `Day ${day.index + 1} · ${fmtDay(day.date)} · ${it.start}`,
          plan: { start: day.date, end: null, from: null, to: null, name: act.name },
        });
      }
    }
  }
  return out;
}

const publicBookable = ({ plan: _plan, ...b }: Target): Bookable => b;
export const bookables = (s: TripState): Bookable[] => bookableTargets(s).map(publicBookable);

/** Required items and how many of them carry a booking. */
export function bookingProgress(s: TripState): { booked: number; total: number } {
  const required = bookableTargets(s).filter((b) => b.required);
  return { booked: required.filter((b) => b.booked).length, total: required.length };
}

/* ------------------------------------------------------------------ */
/* Checking a confirmation against the plan                              */
/* ------------------------------------------------------------------ */

const NAME_NOISE = new Set(["the", "a", "an", "and", "of", "at", "by", "in", "hotel", "hotels", "resort", "resorts", "spa", "inn", "suites", "suite", "boutique", "villa", "villas", "homestay", "hostel", "lodge", "residence", "residences", "apartments", "apartment", "tour", "tours", "ticket", "tickets", "experience"]);
const nameTokens = (name: string): string[] =>
  name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter((w) => w.length > 1 && !NAME_NOISE.has(w));

/** 0..1: how much of the shorter name's distinctive words appear in the other. Two names with no distinctive words compare as text. */
export function nameSimilarity(a: string, b: string): number {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  if (ta.length === 0 || tb.length === 0) return a.trim().toLowerCase() === b.trim().toLowerCase() ? 1 : 0;
  const [small, big] = ta.length <= tb.length ? [ta, new Set(tb)] : [tb, new Set(ta)];
  return small.filter((w) => big.has(w)).length / small.length;
}

const range = (start: string | null, end: string | null): string => (start ? fmtRange(start, end && end !== start ? end : null) : "no dates");

/**
 * What a confirmation says that the plan does not, in plain sentences. Empty = it matches. Only facts the
 * confirmation actually states are compared: a missing date or name is never a mismatch.
 */
export function verifyBooking(b: Booking, t: Pick<Target, "kind" | "plan">): string[] {
  const out: string[] = [];
  const p = t.plan;
  const kindOk = b.kind === t.kind || b.kind === "other";
  if (!kindOk) out.push(`Confirmation is for ${b.kind === "flight" ? "a flight" : b.kind === "stay" ? "a stay" : "an activity"}, this item is ${t.kind === "flight" ? "the flights" : t.kind === "stay" ? "a stay" : "an activity"}.`);
  if (t.kind === "flight") {
    const from = b.fromAirport?.trim().toUpperCase() || null;
    const to = b.toAirport?.trim().toUpperCase() || null;
    if ((from && p.from && from !== p.from.toUpperCase()) || (to && p.to && to !== p.to.toUpperCase())) {
      out.push(`Confirmation is for ${from ?? "?"} → ${to ?? "?"}, the plan has ${p.from ?? "?"} → ${p.to ?? "?"}.`);
    }
    const startOff = b.startDate && p.start && b.startDate !== p.start;
    const endOff = b.endDate && p.end && b.endDate !== p.end;
    if (startOff && endOff) out.push(`Confirmation is for ${range(b.startDate, b.endDate)}, the plan has ${range(p.start, p.end)}.`);
    else if (startOff) out.push(`Confirmation departs ${fmtDay(b.startDate as string)}, the plan has ${fmtDay(p.start as string)}.`);
    else if (endOff) out.push(`Confirmation returns ${fmtDay(b.endDate as string)}, the plan has ${fmtDay(p.end as string)}.`);
    return out;
  }
  if (t.kind === "stay") {
    if ((b.startDate && p.start && b.startDate !== p.start) || (b.endDate && p.end && b.endDate !== p.end)) {
      out.push(`Confirmation is for ${range(b.startDate ?? p.start, b.endDate ?? p.end)}, the plan has ${range(p.start, p.end)}.`);
    }
  } else if (b.startDate && p.start && b.startDate !== p.start) {
    out.push(`Confirmation is for ${fmtDay(b.startDate)}, the plan has it on ${fmtDay(p.start)}.`);
  }
  if (b.propertyName && p.name && nameSimilarity(b.propertyName, p.name) < 0.5) out.push(`Confirmation is for "${b.propertyName}", the plan has "${p.name}".`);
  return out;
}

/** Attached bookings re-read against the plan as it is now (an amended slot shows what no longer lines up). */
export function bookingsView(s: TripState, o: { redact?: boolean } = {}): BookingRecord[] {
  const targets = bookableTargets(s);
  return bookingsOf(s).map((r) => {
    const t = targets.find((x) => x.slotId === r.slotId && (x.itemId ?? null) === (r.itemId ?? null));
    const mismatches = r.source === "confirmation" && t ? verifyBooking(r.booking, t) : r.status === "needs_review" ? r.mismatches : [];
    const booking = o.redact ? { ...r.booking, confirmationCode: null, travelerNames: [], pricePaid: null, address: null } : r.booking;
    return { ...r, booking, mismatches, fileId: o.redact ? null : r.fileId, fileName: o.redact ? null : r.fileName };
  });
}

/* ------------------------------------------------------------------ */
/* Actions                                                               */
/* ------------------------------------------------------------------ */

function needTarget(s: TripState, slotId: string, itemId: string | null): Target {
  const t = bookableTargets(s).find((x) => x.slotId === slotId && (x.itemId ?? null) === itemId);
  if (!t) throw new EngineError("not_bookable", "That part of the plan is not something to book yet.");
  return t;
}

function candidatesFor(targets: Target[]): AgentInput<"booking_assistant">["candidates"] {
  return targets.map((t) => ({ slotId: t.slotId, itemId: t.itemId ?? null, kind: t.kind, label: t.label, summary: t.detail }));
}

/** `booking_submit`: a pasted or uploaded confirmation goes to the Booking Assistant; the engine checks what comes back. */
export function submitBooking(s: TripState, a: Of<"booking_submit">): void {
  const text = a.text?.trim() || null;
  if (!text && !a.fileId) throw new EngineError("empty_booking", "Paste the confirmation text or attach the file.");
  const targets = bookableTargets(s);
  if (targets.length === 0) throw new EngineError("not_bookable", "There is nothing to book in this plan yet. Decide flights or a stay first.");
  const hint = a.slotId ? needTarget(s, a.slotId, a.itemId ?? null) : null;
  const seq = s.trip.lastSeq + s.events.length;
  const hash = inputsHash({ text, fileId: a.fileId ?? null, seq });
  const file = a.fileId && s.fileInfo?.id === a.fileId ? s.fileInfo : null;
  if (a.fileId && !file) throw new EngineError("unknown_file", "That file is not attached to this trip. Upload it again.");
  const input: AgentInput<"booking_assistant"> = {
    // What could be read from the file without a model (an email body, a text file) rides along as text.
    text: [text, file?.text].filter(Boolean).join("\n\n") || null,
    file: file ? { id: file.id, name: file.name, mime: file.mime, dataBase64: null } : null,
    today: todayIso(), hintSlotId: hint?.slotId ?? null, candidates: candidatesFor(targets),
  };
  ensureTask(s, { agent: "booking_assistant", slotId: null, hash, input });
  const task = s.tasks.find((t) => t.agent === "booking_assistant" && t.key.endsWith(hash));
  if (task) s.meta.bookingJobs = { ...(s.meta.bookingJobs ?? {}), [task.id]: { hintSlotId: hint?.slotId ?? null, hintItemId: hint?.itemId ?? null, fileId: a.fileId ?? null, fileName: file?.name ?? a.fileName ?? null } };
  s.event("booking.submitted", { slotId: hint?.slotId ?? null, file: Boolean(a.fileId), chars: text?.length ?? 0 });
}

function store(s: TripState, rec: BookingRecord): void {
  // One attached booking per item: a newer one replaces it.
  const rest = bookingsOf(s).filter((b) => b.id !== rec.id && !(rec.status === "attached" && b.status === "attached" && b.slotId === rec.slotId && (b.itemId ?? null) === (rec.itemId ?? null)));
  s.meta.bookings = [...rest, rec];
}

const describe = (b: Booking): string => [b.provider, b.confirmationCode ? `confirmation ${b.confirmationCode}` : null].filter(Boolean).join(", ") || "Your booking";

/** `booking_mark`: the traveler says it is booked, with or without a code. No model, no checks. */
export function markBooked(s: TripState, a: Of<"booking_mark">): void {
  const t = needTarget(s, a.slotId, a.itemId ?? null);
  const booking = Booking.parse({ kind: t.kind, provider: a.provider?.trim() || null, confirmationCode: a.code?.trim() || null });
  store(s, { id: s.uuid(), slotId: t.slotId, itemId: t.itemId ?? null, label: t.label, source: "manual", status: "attached", booking, mismatches: [], fileId: null, fileName: null, attachedAt: s.clock() });
  s.event("booking.attached", { slotId: t.slotId, itemId: t.itemId ?? null, source: "manual" });
}

export function removeBooking(s: TripState, a: Of<"booking_remove">): void {
  const rec = bookingsOf(s).find((b) => b.id === a.bookingId);
  if (!rec) throw new EngineError("unknown_booking", "That booking is not on this trip.");
  s.meta.bookings = bookingsOf(s).filter((b) => b.id !== rec.id);
  for (const c of s.cards) if (c.payload.type === "notice" && c.meta.key === `booking:${rec.id}` && (c.state === "shown" || c.state === "candidate")) c.state = "retired";
  s.event("booking.removed", { slotId: rec.slotId, itemId: rec.itemId ?? null });
}

/** `booking_resolve`: the traveler's answer to "this confirmation does not match the plan". */
export function resolveBooking(s: TripState, a: Of<"booking_resolve">): void {
  const rec = bookingsOf(s).find((b) => b.id === a.bookingId);
  if (!rec) throw new EngineError("unknown_booking", "That booking is not on this trip.");
  if (rec.status !== "needs_review") return;
  // Answered from the Booking tab rather than from the notice: the notice is closed with the same answer.
  for (const c of s.cards) {
    if (c.payload.type !== "notice" || c.meta.key !== `booking:${rec.id}` || c.payload.choice != null) continue;
    if (c.state === "candidate") c.shownAt = s.clock();
    c.payload.choice = a.choice;
    c.state = "answered";
  }
  if (a.choice === "discard") {
    s.meta.bookings = bookingsOf(s).filter((b) => b.id !== rec.id);
    s.event("booking.discarded", { slotId: rec.slotId });
    return;
  }
  if (a.choice === "attach") {
    store(s, { ...rec, status: "attached", attachedAt: s.clock() });
    s.event("booking.attached", { slotId: rec.slotId, itemId: rec.itemId ?? null, source: "confirmation", mismatches: rec.mismatches.length });
    say(s, `Attached to ${rec.label} as it is. The plan itself has not changed.`);
    return;
  }
  // "Update the plan to match": the booking is the truth now. The slot is amended to what was actually booked.
  const slot = s.slot(rec.slotId);
  if (!slot || rec.itemId || (slot.kind !== "flights" && slot.kind !== "stay")) throw new EngineError("bad_slot", "Only flights and stays can be updated from a confirmation. Attach it anyway, or change the day plan in words.");
  const b = rec.booking;
  if (s.trip.status !== "draft" && s.trip.status !== "planning") beginAmend(s, `Plan updated to match a booking for ${rec.label}`);
  const details: Record<string, unknown> = {
    note: "Updated from your booking confirmation", provider: b.provider, confirmationCode: b.confirmationCode, name: b.propertyName, address: b.address,
    startDate: b.startDate, endDate: b.endDate, startTime: b.startTime, endTime: b.endTime, from: b.fromAirport, to: b.toAirport, flightNumbers: b.flightNumbers,
    pricePaid: b.pricePaid, currency: b.currency,
  };
  resetSlot(s, slot, { remove: false });
  decide(s, slot, { optionId: null, by: "external", reason: "Booked by the traveler", external: details, quiet: true });
  store(s, { ...rec, status: "attached", mismatches: [], attachedAt: s.clock() });
  s.event("booking.attached", { slotId: rec.slotId, itemId: null, source: "confirmation", updatedPlan: true });
  say(s, `${rec.label} now follows your booking. I'm re-checking the rest of the plan around it; lock again when the review is back.`);
}

/* ------------------------------------------------------------------ */
/* The Booking Assistant's answer                                        */
/* ------------------------------------------------------------------ */

function takeJob(s: TripState, task: TaskRec): NonNullable<TripState["meta"]["bookingJobs"]>[string] {
  const jobs = { ...(s.meta.bookingJobs ?? {}) };
  const job = jobs[task.id] ?? { hintSlotId: null, hintItemId: null, fileId: null, fileName: null };
  delete jobs[task.id];
  s.meta.bookingJobs = jobs;
  return job;
}

function unreadable(s: TripState, why: string): void {
  emitCard(s, { type: "notice", severity: "warning", title: "I couldn't place that confirmation", detail: `${why} Paste the confirmation text instead, or use "Mark as booked" on the item it belongs to.` }, { meta: { key: `booking:unread:${s.trip.lastSeq + s.events.length}` } });
  s.event("booking.unreadable", {});
}

export function onBookingAssistant(s: TripState, task: TaskRec, out: AgentOutput<"booking_assistant">): void {
  const job = takeJob(s, task);
  const targets = bookableTargets(s);
  const find = (slotId: string | null, itemId: string | null): Target | undefined => (slotId ? targets.find((t) => t.slotId === slotId && (t.itemId ?? null) === itemId) : undefined);
  const b = out.booking;
  // Where the traveler dropped it wins; otherwise the assistant's proposal, when it is confident enough to act on.
  const proposed = out.confidence >= 0.4 ? find(out.slotId, out.itemId ?? null) : undefined;
  const hinted = find(job.hintSlotId, job.hintItemId);
  const unreadableBooking = b.kind === "other" && !b.confirmationCode && !b.startDate && !b.propertyName && b.flightNumbers.length === 0;
  if (unreadableBooking) return unreadable(s, "I could not read a booking in it.");
  const target = hinted ?? proposed;
  if (!target) return unreadable(s, "It does not look like any of the flights, stays or activities in this plan.");

  const mismatches = verifyBooking(b, target);
  if (hinted && proposed && proposed !== hinted && out.confidence >= 0.7) mismatches.unshift(`This reads like a confirmation for ${proposed.label}, not ${hinted.label}.`);
  const rec: BookingRecord = {
    id: s.uuid(), slotId: target.slotId, itemId: target.itemId ?? null, label: target.label, source: "confirmation",
    status: mismatches.length === 0 ? "attached" : "needs_review", booking: b, mismatches, fileId: job.fileId, fileName: job.fileName, attachedAt: s.clock(),
  };
  store(s, rec);
  if (mismatches.length === 0) {
    s.event("booking.attached", { slotId: rec.slotId, itemId: rec.itemId, source: "confirmation", confidence: out.confidence });
    say(s, `${describe(b)}: attached to ${target.label}. It matches the plan.`);
    return;
  }
  const canUpdate = !rec.itemId && (target.kind === "flight" || target.kind === "stay");
  const choices = [{ value: "attach", label: "Attach anyway" }, ...(canUpdate ? [{ value: "update_plan", label: "Update the plan to match" }] : []), { value: "discard", label: "Discard" }];
  const actions: Record<string, unknown> = Object.fromEntries(choices.map((c) => [c.value, { type: "booking_resolve", bookingId: rec.id, choice: c.value }]));
  emitCard(
    s,
    { type: "notice", severity: "warning", title: `This confirmation does not match ${target.kind === "flight" ? "the flights" : target.label}`, detail: mismatches.join(" "), choices },
    { slotId: null, meta: { key: `booking:${rec.id}`, actions }, score: { urgency: 0.8 } },
  );
  s.event("booking.mismatch", { slotId: rec.slotId, itemId: rec.itemId, mismatches });
}

export function onBookingFailed(s: TripState, task: TaskRec): void {
  takeJob(s, task);
  unreadable(s, "Reading it failed.");
}

/** True while a confirmation is being read. */
export const bookingPending = (s: TripState): boolean => s.tasks.some((t) => t.agent === "booking_assistant" && isActive(t));
