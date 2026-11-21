import { randomBytes } from "node:crypto";
import type { Dossier } from "@trip/protocol";
import { algos, inputsHash } from "./algos";
import { currentBudget } from "./cards";
import { conciergeIn } from "./context";
import { fmtRange } from "./dates";
import { EngineError } from "./errors";
import { cancelTasks, decide, emitCard, resetSlot, say } from "./ops";
import { daysOf, chosenOption, orderedSlots, workingRoute } from "./slots";
import { optionToProtocol, type TripState } from "./state";
import { ensureTask } from "./tasks";
import { money, plural } from "./text";

/** Everything the locked-trip page renders, built in code from the current decisions. */
export function buildDossierFor(s: TripState, lockedAt: string | null = s.meta.lockedAt): Dossier {
  const budget = currentBudget(s);
  return algos.buildDossier({
    tripId: s.trip.id, title: s.trip.title, version: s.trip.version, lockedAt, brief: s.trip.brief, slots: orderedSlots(s),
    options: s.options.filter((o) => o.status === "chosen" || o.status === "proposed").map(optionToProtocol), budget,
  });
}

/** `lock`: zero blockers required. Status ready, version + 1, slots locked, share token, reveal card. */
export function lockTrip(s: TripState): void {
  const review = s.slot("review");
  const card = s.cards.find((c) => c.payload.type === "review" && c.state === "shown");
  if (!review || review.status !== "options_ready" || !card || card.payload.type !== "review") throw new EngineError("not_ready", "The plan is not ready to lock yet.");
  if (!card.payload.canLock) throw new EngineError("blocked", "Resolve the blockers in the review before locking.");

  const now = s.clock();
  const budget = currentBudget(s);
  s.trip.version += 1;
  s.trip.status = "ready";
  s.meta.flags = { express: false, focus: null, amending: false };
  if (!s.trip.shareToken) s.trip.shareToken = randomBytes(16).toString("base64url");
  s.meta.lockedAt = now;
  s.meta.versions.push({ version: s.trip.version, lockedAt: now, total: budget.total });

  card.payload.locked = true;
  card.payload.budget = budget;
  card.state = "answered";
  decide(s, review, { optionId: null, by: "user", quiet: true });
  for (const slot of s.slots) if (slot.status === "decided") slot.status = "locked";
  for (const c of s.cards) if ((c.payload.type === "duel" || c.payload.type === "discovery") && (c.state === "shown" || c.state === "candidate")) c.state = "retired";
  cancelTasks(s, (t) => t.agent !== "concierge");
  for (const r of s.runs) if (r.status === "running" || r.status === "queued") r.status = "done";

  const R = workingRoute(s);
  const b = s.trip.brief;
  const nDays = daysOf(chosenOption(s, "days")).length || (b.nights != null ? b.nights + 1 : 0);
  const parts = [b.dates.start ? fmtRange(b.dates.start, b.dates.end) : null, R ? plural(R.data.bases.length, "base") : null, nDays > 0 ? plural(nDays, "day") : null].filter((x): x is string => !!x);
  const dossier = buildDossierFor(s, now);
  s.event("trip.locked", { version: s.trip.version, lockedAt: now, total: budget.total, currency: budget.currency, dossier });
  emitCard(s, { type: "reveal", title: s.trip.title, subtitle: parts.join(" · "), version: s.trip.version, total: budget.total, currency: budget.currency, shareToken: s.trip.shareToken }, { state: "shown" });
  say(s, `Locked as v${s.trip.version}: ${money(budget.total, budget.currency)} all in. Your itinerary, checklist and share link are ready.`);
}

/** `amend`: a locked trip becomes editable again; the review must pass again and re-locking bumps the version. */
export function amendTrip(s: TripState, text: string): void {
  const lockedStatus = s.trip.status !== "draft" && s.trip.status !== "planning";
  if (!lockedStatus) throw new EngineError("not_locked", "Only a locked trip can be amended.");
  if (!s.meta.flags.amending) {
    s.meta.flags.amending = true;
    for (const slot of s.slots) if (slot.status === "locked" && slot.kind !== "review") slot.status = "decided";
    const review = s.slot("review");
    if (review) resetSlot(s, review, { remove: false });
    s.event("trip.amending", { version: s.trip.version, text });
  }
  emitCard(s, { type: "user_message", text }, { state: "shown" });
  ensureTask(s, { agent: "concierge", slotId: null, hash: inputsHash({ text, seq: s.trip.lastSeq + s.events.length }), input: conciergeIn(s, text) });
}
