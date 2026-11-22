import type { AgentInput, AgentOutput, Finding } from "@trip/protocol";
import { fitToWay } from "@trip/knowledge";
import { z } from "zod";
import { structuredCall, userContent, type RunCtx } from "../claude";
import { isIsoDate, weekdayName } from "../shared/dates";
import { resolvePack } from "../shared/pack";
import { slug } from "../shared/text";
import { SourceLedger, WireSource } from "../shared/wire";
import { deterministicFindings, wayFacts } from "./checks";
import { capSeverity, dayBase, fixFromOps, opsFromProse, shiftDayNumbers, type RawOp } from "./fixes";
import { SYSTEM } from "./prompt";

const WireOpBase = z.object({
  op: z.enum(["remove", "move", "lighten", "fuller", "swap", "add"]),
  target: z.string().describe("The stop it acts on: its activityId, or its title exactly as in the input. \"\" for lighten, fuller and add."),
  with: z.string().describe("swap: the stop coming in. add: the thing to add. Otherwise \"\"."),
  date: z.string().describe("ISO date (YYYY-MM-DD) of the day it applies to, copied from the calendar. Never a day number."),
  toDate: z.string().describe("move only: ISO date of the day the stop goes to. Otherwise \"\"."),
});
const WireOp = WireOpBase.extend({ or: z.array(WireOpBase).describe("Alternatives when this cannot be done, best first. Usually [].") });
export const Wire = z.object({
  findings: z.array(z.object({
    id: z.string(), severity: z.enum(["blocker", "warning", "info"]), slotId: z.string(), title: z.string(), detail: z.string(), fixLabel: z.string(), fixInstruction: z.string(),
    fixOps: z.array(WireOp).describe("slotId \"days\" only: the fix as operations. [] when there is no fix or the slot is not \"days\"."),
    sources: z.array(WireSource),
  })),
});
export type CriticWire = z.infer<typeof Wire>;
type WireFinding = Omit<CriticWire["findings"][number], "fixOps"> & { fixOps?: CriticWire["findings"][number]["fixOps"] };

/**
 * Turns what the model wrote into findings, in code: day numbers are made 1-based, a days fix becomes operations
 * checked against the plan and is worded from them, a to-do with a future deadline is never a blocker, and nothing
 * speaks of flying on a journey with no flight.
 */
export function toFindings(wire: { findings: WireFinding[] }, input: AgentInput<"critic">, precomputed: Finding[], ledger: SourceLedger, now: string): Finding[] {
  const { route, days, scope } = input;
  const slotIds = new Set(["brief", "route", "flights", "days", "dining", "logistics", "review", ...route.bases.map((b) => `stay:${b.id}`)]);
  const dateIndex = (d: string): number | null => days.find((x) => x.date.slice(0, 10) === d.trim().slice(0, 10))?.index ?? null;
  const facts = wayFacts(input);
  const picked = wire.findings.slice(0, 8);
  // How each finding counted its days; one that cannot tell follows the rest of the answer when they all agree.
  const bases = picked.map((f) => dayBase(`${f.title}. ${f.detail}. ${f.fixLabel}. ${f.fixInstruction}`, days));
  const consensus = bases.includes("zero") && !bases.includes("one") ? "zero" : null;
  const findings: Finding[] = [];
  const ids = new Set<string>();
  picked.forEach((f, n) => {
    const known = precomputed.find((p) => p.id === f.id);
    const id = known?.id ?? (slug(f.id) || slug(f.title));
    if (!id || ids.has(id)) return;
    const zeroBased = (bases[n] ?? consensus) === "zero";
    const say = (t: string) => (zeroBased ? shiftDayNumbers(t.trim()) : t.trim());
    let title = say(f.title), detail = say(f.detail);
    const slotId = slotIds.has(f.slotId) ? f.slotId : known?.slotId ?? (scope === "days" ? "days" : "review");
    if (facts && !facts.modes.includes("flight") && !known) {
      const fitted = fitToWay([{ title, detail }], facts).items[0];
      if (!fitted) return;
      ({ title, detail } = fitted);
    }
    ids.add(id);
    let fix: Finding["fix"] = null;
    if (slotId === "days") {
      // A days fix is operations: the model's own (days by date), else what its sentence plainly asks for.
      const raws: RawOp[] = (f.fixOps ?? []).map((o) => {
        const one = (x: z.infer<typeof WireOpBase>): RawOp => ({ op: x.op, target: x.target, with: x.with, day: isIsoDate(x.date) ? dateIndex(x.date) : null, toDay: isIsoDate(x.toDate) ? dateIndex(x.toDate) : null });
        return { ...one(o), or: o.or.map(one) };
      });
      fix = fixFromOps(raws, days) ?? fixFromOps(opsFromProse(f.fixInstruction, days, zeroBased), days);
    } else if (f.fixLabel.trim() && f.fixInstruction.trim() && slotId !== "review" && slotId !== "brief") {
      fix = { label: f.fixLabel.trim(), instruction: f.fixInstruction.trim() };
    }
    // A clash on the day plan that the planner can undo with one tap does not make the trip impossible.
    const raw = known ? known.severity : f.severity;
    const severity = capSeverity({ severity: raw === "blocker" && slotId === "days" && fix ? "warning" : raw, slotId, title, detail }, { today: now, logistics: input.logistics });
    findings.push({
      id, severity, slotId, title, detail, fix: fix ?? known?.fix ?? null,
      sources: [...ledger.stamp(f.sources, { strict: true }), ...(known?.sources ?? [])].filter((s, i, all) => all.findIndex((x) => x.url === s.url) === i).slice(0, 3),
    });
  });
  // Anything verified in code is reported even if the model left it out.
  for (const p of precomputed) if (!ids.has(p.id)) findings.push(p);
  const order = { blocker: 0, warning: 1, info: 2 } as const;
  return findings.sort((a, b) => order[a.severity] - order[b.severity]);
}

export async function run(input: AgentInput<"critic">, ctx: RunCtx): Promise<AgentOutput<"critic">> {
  const { brief, route, days, scope } = input;
  const pack = resolvePack(null, brief, route);
  const precomputed = deterministicFindings(input);
  const way = input.way ?? null;
  const ground = !!way && way.source !== "none" && way.in.mode !== "flight" && way.out.mode !== "flight";
  const ledger = new SourceLedger(ctx.now);
  ledger.allow([...input.dining.flatMap((d) => d.sources), ...input.logistics.flatMap((l) => l.sources), ...precomputed.flatMap((f) => f.sources), ...(pack?.sources ?? [])].map((s) => s.url));
  const scheduledIds = new Set(days.flatMap((d) => d.items.map((i) => i.activityId).filter((x): x is string => !!x)));
  ctx.note(scope === "days" ? "checking weekdays and opening hours" : "re-checking every decision");

  return structuredCall({
    agent: "critic", run: ctx, system: SYSTEM, wire: Wire,
    content: userContent({
      scope,
      brief: { destination: brief.destination, dates: brief.dates, nights: brief.nights, travelers: brief.travelers, budget: brief.budget, pace: brief.pace, interests: brief.interests, hard: brief.hard, origin: brief.origin },
      route: { name: route.name, bases: route.bases.map((b) => ({ id: b.id, name: b.name, nights: b.nights })), ...(ground ? {} : { entryAirport: route.entryAirport, exitAirport: route.exitAirport }), seasonNote: route.seasonNote },
      // The way in and out that was chosen: the plan is checked against this, not against an assumed flight.
      way: way && way.source !== "none" ? { decided: way.decided, label: way.label, noFly: way.noFly, arrive: { mode: way.in.mode, at: way.in.name, timeLocal: way.in.timeLocal, minutesToStay: way.in.transferMin, transferConfirmed: way.in.transferConfirmed }, leave: { mode: way.out.mode, from: way.out.name, timeLocal: way.out.timeLocal, minutesFromStay: way.out.transferMin, transferConfirmed: way.out.transferConfirmed } } : null,
      flights: input.flights, stays: input.stays.map((s) => ({ baseId: s.baseId, name: s.name, area: s.area, pricePerNight: s.price.amount, priceFreshness: s.price.freshness, walkMinToCenter: s.walkMinToCenter })),
      calendar: days.map((d) => ({ dayNumber: d.index + 1, date: d.date, weekday: isIsoDate(d.date) ? weekdayName(d.date) : null, baseId: d.baseId })),
      days: days.map((d) => ({ dayNumber: d.index + 1, date: d.date, title: d.title, items: d.items.map((i) => ({ type: i.type, title: i.title, start: i.start, end: i.end, activityId: i.activityId, travelMinFromPrev: i.travelMinFromPrev })) })),
      openingFacts: (pack?.experiences ?? []).filter((e) => scheduledIds.has(e.id) && (e.openDays || e.openHours)).map((e) => ({ activityId: e.id, name: e.name, openDays: e.openDays, openHours: e.openHours })),
      dining: input.dining.map((p) => ({ dayNumber: p.dayIndex + 1, meal: p.meal, name: p.name, needsBooking: p.needsBooking })),
      logistics: input.logistics.map((l) => ({ id: l.id, category: l.category, title: l.title, deadline: l.deadline, choice: l.choice })),
      budget: input.budget, precomputedChecks: precomputed,
    }),
    toOutput: (w) => ({ findings: toFindings(w, input, precomputed, ledger, ctx.now) }),
  });
}
