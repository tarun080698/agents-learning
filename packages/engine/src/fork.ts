import { randomUUID } from "node:crypto";
import { ForkChanges } from "@trip/protocol";
import type { Brief, SlotDecision } from "@trip/protocol";
import { applyBrief, mergeBrief } from "./brief";
import type { Db } from "./contracts";
import { jsonb } from "./db";
import { fmtRange, todayIso } from "./dates";
import { EngineError } from "./errors";
import { loadFlags } from "./flags";
import { emitCard, say } from "./ops";
import type { Meta } from "./state";
import { plural } from "./text";
import { snapshot, tick } from "./tick";

/** A trip can be copied once it is locked: ready, booked, being taken, or taken. */
const COPYABLE = ["ready", "booked", "traveling", "completed"] as const;

/**
 * The engine's notes for a copy: the plan's own working state is kept (routes, schedules, measured travel times,
 * the research behind each slot), everything that belongs to the first traveler's trip after the plan is dropped
 * (bookings, monitor updates, debrief, lock history), and option ids are moved to the copy's own.
 */
export function forkMeta(src: Meta, ids: ReadonlyMap<string, string>, lineage: { shareToken: string; title: string }): Meta {
  const m = structuredClone(src);
  for (const sm of Object.values(m.slots)) {
    if (sm.prior?.optionId) sm.prior.optionId = ids.get(sm.prior.optionId) ?? null;
    sm.compare = null;
    sm.refines = 0;
    sm.sharpAsked = false;
  }
  return {
    ...m,
    nextAction: "Checking your copy",
    // A copy is not the place for taste questions while it waits: the picks already say what the trip is.
    duels: { ...m.duels, shown: Math.max(m.duels.shown, 999) },
    flags: { express: false, focus: null, amending: false },
    notices: [],
    memoryPrompted: true,
    history: [],
    lockedAt: null,
    versions: [],
    delegatesInRow: 0,
    expressOffered: true,
    acked: [],
    earlyAck: null,
    reviewSpec: null,
    lockRecheck: null,
    overBudgetOk: null,
    findings: { days: m.findings.days, final: [] },
    unmet: [],
    bookings: undefined,
    bookingJobs: undefined,
    bookingProgress: undefined,
    updates: undefined,
    monitor: undefined,
    debrief: undefined,
    archivedFrom: null,
    lineage,
  };
}

/** The brief patch a copy's changes make, and the words for the traveler's first line in the copy. */
export function forkPatch(brief: Brief, changes: ForkChanges | undefined, today: string): { patch: Record<string, unknown>; said: string[] } {
  const patch: Record<string, unknown> = {};
  const said: string[] = [];
  const c = changes ?? {};
  if (c.dates) {
    patch.dates = { start: c.dates.start, end: c.dates.end, hint: null };
    said.push(fmtRange(c.dates.start, c.dates.end));
  } else if (brief.dates.start && brief.dates.start < today) {
    throw new EngineError("past_dates", "That trip has already happened: pick new dates for your copy.");
  }
  if (c.travelers) {
    patch.travelers = c.travelers;
    const kids = c.travelers.children > 0 ? ` and ${plural(c.travelers.children, "child", "children")}` : "";
    said.push(`${plural(c.travelers.adults, "adult")}${kids}`);
  }
  if (c.origin && (c.origin.airport || c.origin.city)) {
    const airport = c.origin.airport?.trim().toUpperCase() || null;
    patch.origin = { city: c.origin.city?.trim() || null, airport };
    said.push(`from ${airport ?? c.origin.city}`);
  }
  if (c.budget && (c.budget.level || c.budget.cap !== undefined)) {
    patch.budget = { ...(c.budget.level ? { level: c.budget.level } : {}), ...(c.budget.cap !== undefined ? { cap: c.budget.cap } : {}) };
    if (c.budget.level) said.push(`${c.budget.level === "low" ? "a tighter" : c.budget.level === "high" ? "a roomier" : "a middle"} budget`);
  }
  return { patch, said };
}

/** The copy's decision for a slot: the same pick under the copy's option id. Null when the pick cannot be carried over. */
export function copiedDecision(d: SlotDecision | null, ids: ReadonlyMap<string, string>, at: string): SlotDecision | null {
  if (!d) return null;
  if (d.optionId == null) return { ...d, at };
  const optionId = ids.get(d.optionId);
  if (!optionId) return null;
  return { optionId, by: "delegated", reason: "Kept from the trip you copied", external: null, at };
}

/**
 * Copies a shared, locked trip for `ownerId`. The copy starts with every decision of the original as a suggestion
 * (status decided), its review reopened, and then `changes` are applied in one tick: the staleness checks re-research
 * only the slots whose inputs changed, and anything that no longer holds comes back as a question.
 */
export async function forkTrip(db: Db, args: { ownerId: string; shareToken: string; changes?: ForkChanges }): Promise<{ tripId: string }> {
  const token = args.shareToken.trim();
  if (!token || token.length > 200) throw new EngineError("not_found", "That trip cannot be copied.");
  const parsed = args.changes == null ? undefined : ForkChanges.safeParse(args.changes);
  if (parsed && !parsed.success) throw new EngineError("invalid_changes", parsed.error.issues[0]?.message ?? "Those changes do not fit a trip.");
  const changes = parsed?.data;

  const found = await db`select id from trips where share_token = ${token} and status in ${db(COPYABLE)}`;
  const sourceId = found[0]?.id as string | undefined;
  if (!sourceId) throw new EngineError("not_found", "That trip cannot be copied.");
  const src = await snapshot(db, sourceId);
  if (!src) throw new EngineError("not_found", "That trip cannot be copied.");

  const today = todayIso();
  const { patch, said } = forkPatch(src.trip.brief, changes, today);
  // Brief changes are checked before anything is written: a patch that does not fit is refused with nothing created.
  mergeBrief(src.trip.brief, patch);

  const optionRows = await db`select id, slot_id, role, title, data, sources, created_at from options where trip_id = ${sourceId} and status = 'chosen' order by created_at, id`;
  const ids = new Map(optionRows.map((r) => [r.id as string, randomUUID()] as const));
  const lineage = { shareToken: token, title: src.trip.title };
  const meta = forkMeta(src.meta, ids, lineage);
  const tripId = randomUUID();
  const flags = await loadFlags(db);
  const now = new Date().toISOString();
  const brief: Brief = { ...src.trip.brief, rawPrompt: `Copy of ${src.trip.title}` };

  await db.begin(async (tx) => {
    await tx`
      insert into trips (id, owner_id, status, title, brief, version, progress, next_action, flags, forked_from)
      values (${tripId}, ${args.ownerId}, 'planning', ${src.trip.title}, ${jsonb(tx, brief)}, 0, ${jsonb(tx, src.trip.progress)}, ${jsonb(tx, meta)}, ${jsonb(tx, flags)}, ${sourceId})`;
    for (const r of optionRows) {
      await tx`
        insert into options (id, trip_id, slot_id, run_id, role, title, data, sources, status, created_at)
        values (${ids.get(r.id as string) ?? randomUUID()}, ${tripId}, ${r.slot_id as string}, null, ${r.role as string | null}, ${r.title as string}, ${jsonb(tx, r.data)}, ${jsonb(tx, r.sources)}, 'chosen', ${r.created_at as Date})`;
    }
    for (const slot of src.slots) {
      const kept = slot.status === "decided" || slot.status === "locked" || slot.status === "waived";
      const external = slot.decision?.by === "external";
      const decision = slot.status === "waived" ? slot.decision : copiedDecision(slot.decision, ids, now);
      // The review is made again for the copy; a booking the first traveler brought themselves is theirs, not the copy's.
      const reset = slot.kind === "review" || external || !kept || (slot.status !== "waived" && !decision);
      await tx`
        insert into slots (trip_id, slot_id, kind, required, depends_on, status, inputs_hash, speculative, decision)
        values (${tripId}, ${slot.slotId}, ${slot.kind}, ${slot.required}, ${slot.dependsOn}, ${reset ? "empty" : slot.status === "waived" ? "waived" : "decided"},
          ${reset ? null : slot.inputsHash}, false, ${reset || !decision ? null : jsonb(tx, decision)})`;
    }
  });

  await tick(db, tripId, { kind: "user", id: args.ownerId }, (s) => {
    s.event("trip.created", { prompt: brief.rawPrompt, forkedFrom: sourceId });
    s.event("trip.forked", { from: sourceId, changes: changes ?? {} });
    emitCard(s, { type: "user_message", text: [`Copy “${src.trip.title}”`, ...said].join(" · ") }, { state: "shown" });
    if (Object.keys(patch).length > 0) applyBrief(s, mergeBrief(s.trip.brief, patch));
    say(s, said.length > 0
      ? "This is your copy, with every pick from the original kept. I'm re-checking only what your changes touch, and I'll ask if something no longer holds."
      : "This is your copy, with every pick from the original kept. Look it over, then lock it when it suits you.");
  });
  return { tripId };
}
