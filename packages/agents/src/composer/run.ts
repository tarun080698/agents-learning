import type { AgentInput, AgentOutput } from "@trip/protocol";
import { z } from "zod";
import { structuredCall, userContent, type RunCtx } from "../claude";
import { isIsoDate, weekdayName } from "../shared/dates";
import { SYSTEM } from "./prompt";

const Wire = z.object({
  days: z.array(z.object({ index: z.number(), title: z.string(), summary: z.string(), itemNotes: z.array(z.object({ itemId: z.string(), note: z.string() })) })),
  solverHints: z.object({
    energyBudgetByDay: z.array(z.object({ dayIndex: z.number(), budget: z.number() })),
    drop: z.array(z.string()),
    pin: z.array(z.object({ activityId: z.string(), dayIndex: z.number() })),
  }),
  ops: z.array(z.object({
    op: z.enum(["swap", "add", "start_later", "earlier_nights", "less_walking", "more_walking", "more_food", "more_time"]),
    target: z.string().describe("The activity id (or name) the request is about; \"\" when it names none."),
    with: z.string().describe("For swap and add: the activity id, or the name as the traveler said it, of what comes in; \"\" otherwise."),
    dayIndex: z.number().describe("0-based day the request names, or -1 for the whole trip."),
  })).describe("Only with a refine request: what it asks for beyond drop / pin / lighter / fuller. [] when it asks for none of these."),
});

export async function run(input: AgentInput<"composer">, ctx: RunCtx): Promise<AgentOutput<"composer">> {
  const { schedule, activities, refine, brief, route } = input;
  const activityIds = new Set(activities.map((a) => a.id));
  const dayIndexes = new Set(schedule.map((d) => d.index));
  const scheduled = new Set(schedule.flatMap((d) => d.items.map((i) => i.activityId).filter((id): id is string => !!id)));
  ctx.note(refine ? (refine.dayIndex === null ? "re-reading the whole plan" : `re-planning day ${refine.dayIndex + 1}`) : "writing each day's story");

  return structuredCall({
    agent: "composer", run: ctx, system: SYSTEM, wire: Wire,
    content: userContent({
      traveler: { travelers: brief.travelers, pace: brief.pace, interests: brief.interests, mustDo: brief.hard.mustDo },
      route: { name: route.name, bases: route.bases.map((b) => ({ id: b.id, name: b.name, nights: b.nights })) },
      flights: input.flights ? { arrive: input.flights.outbound.arriveLocal, outboundHours: input.flights.outbound.durationHours, depart: input.flights.inbound.departLocal } : null,
      stays: input.stays.map((s) => ({ baseId: s.baseId, name: s.name, area: s.area })),
      refine,
      schedule: schedule.map((d) => ({
        index: d.index, date: d.date, weekday: isIsoDate(d.date) ? weekdayName(d.date) : null, baseId: d.baseId,
        items: d.items.map((i) => ({ id: i.id, type: i.type, title: i.title, start: i.start, end: i.end, activityId: i.activityId, travelMinFromPrev: i.travelMinFromPrev })),
      })),
      unscheduledActivities: activities.filter((a) => !scheduled.has(a.id)).map((a) => ({ id: a.id, name: a.name, baseId: a.baseId, priority: a.priority, energy: a.energy, bestTime: a.bestTime, openDays: a.openDays })),
      scheduledActivities: activities.filter((a) => scheduled.has(a.id)).map((a) => ({ id: a.id, name: a.name, blurb: a.blurb, energy: a.energy, needsBooking: a.needsBooking, openHours: a.openHours })),
    }),
    toOutput: (w) => {
      const missing = schedule.filter((d) => !w.days.some((x) => Math.round(x.index) === d.index)).map((d) => d.index);
      if (missing.length) throw new Error(`Missing days: ${missing.join(", ")}. Return one entry for every day index in the schedule.`);
      const days = schedule.map((d) => {
        const x = w.days.find((y) => Math.round(y.index) === d.index)!;
        const itemIds = new Set(d.items.map((i) => i.id));
        return { index: d.index, title: x.title.trim(), summary: x.summary.trim(), itemNotes: Object.fromEntries(x.itemNotes.filter((n) => itemIds.has(n.itemId) && n.note.trim()).map((n) => [n.itemId, n.note.trim()])) };
      });
      const energy = Object.fromEntries(w.solverHints.energyBudgetByDay.filter((e) => dayIndexes.has(Math.round(e.dayIndex))).map((e) => [String(Math.round(e.dayIndex)), Math.min(1, Math.max(0.1, e.budget))]));
      const drop = [...new Set(w.solverHints.drop.filter((id) => activityIds.has(id)))];
      const pin = w.solverHints.pin.filter((p) => activityIds.has(p.activityId) && dayIndexes.has(Math.round(p.dayIndex))).map((p) => ({ activityId: p.activityId, dayIndex: Math.round(p.dayIndex) }));
      const hasHints = Object.keys(energy).length > 0 || drop.length > 0 || pin.length > 0;
      const ops = refine ? w.ops.slice(0, 6).map((o) => ({ op: o.op, target: o.target.trim() || null, with: o.with.trim() || null, dayIndex: dayIndexes.has(Math.round(o.dayIndex)) ? Math.round(o.dayIndex) : null })) : [];
      return { days, solverHints: hasHints ? { energyBudgetByDay: energy, drop, pin } : null, ...(ops.length > 0 ? { ops } : {}) };
    },
  });
}
