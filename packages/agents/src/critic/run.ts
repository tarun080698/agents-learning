import type { AgentInput, AgentOutput, Finding } from "@trip/protocol";
import { z } from "zod";
import { structuredCall, userContent, type RunCtx } from "../claude";
import { isIsoDate, weekdayName } from "../shared/dates";
import { resolvePack } from "../shared/pack";
import { slug } from "../shared/text";
import { SourceLedger, WireSource } from "../shared/wire";
import { deterministicFindings } from "./checks";
import { SYSTEM } from "./prompt";

const Wire = z.object({
  findings: z.array(z.object({
    id: z.string(), severity: z.enum(["blocker", "warning", "info"]), slotId: z.string(), title: z.string(), detail: z.string(), fixLabel: z.string(), fixInstruction: z.string(), sources: z.array(WireSource),
  })),
});

export async function run(input: AgentInput<"critic">, ctx: RunCtx): Promise<AgentOutput<"critic">> {
  const { brief, route, days, scope } = input;
  const pack = resolvePack(null, brief, route);
  const precomputed = deterministicFindings(input);
  const ledger = new SourceLedger(ctx.now);
  ledger.allow([...input.dining.flatMap((d) => d.sources), ...input.logistics.flatMap((l) => l.sources), ...precomputed.flatMap((f) => f.sources), ...(pack?.sources ?? [])].map((s) => s.url));
  const slotIds = new Set(["brief", "route", "flights", "days", "dining", "logistics", "review", ...route.bases.map((b) => `stay:${b.id}`)]);
  const scheduledIds = new Set(days.flatMap((d) => d.items.map((i) => i.activityId).filter((x): x is string => !!x)));
  ctx.note(scope === "days" ? "checking weekdays and opening hours" : "re-checking every decision");

  return structuredCall({
    agent: "critic", run: ctx, system: SYSTEM, wire: Wire,
    content: userContent({
      scope,
      brief: { destination: brief.destination, dates: brief.dates, nights: brief.nights, travelers: brief.travelers, budget: brief.budget, pace: brief.pace, interests: brief.interests, hard: brief.hard, origin: brief.origin },
      route: { name: route.name, bases: route.bases.map((b) => ({ id: b.id, name: b.name, nights: b.nights })), entryAirport: route.entryAirport, exitAirport: route.exitAirport, seasonNote: route.seasonNote },
      flights: input.flights, stays: input.stays.map((s) => ({ baseId: s.baseId, name: s.name, area: s.area, pricePerNight: s.price.amount, priceFreshness: s.price.freshness, walkMinToCenter: s.walkMinToCenter })),
      calendar: days.map((d) => ({ dayIndex: d.index, date: d.date, weekday: isIsoDate(d.date) ? weekdayName(d.date) : null, baseId: d.baseId })),
      days: days.map((d) => ({ index: d.index, title: d.title, items: d.items.map((i) => ({ type: i.type, title: i.title, start: i.start, end: i.end, activityId: i.activityId, travelMinFromPrev: i.travelMinFromPrev })) })),
      openingFacts: (pack?.experiences ?? []).filter((e) => scheduledIds.has(e.id) && (e.openDays || e.openHours)).map((e) => ({ activityId: e.id, name: e.name, openDays: e.openDays, openHours: e.openHours })),
      dining: input.dining.map((p) => ({ dayIndex: p.dayIndex, meal: p.meal, name: p.name, needsBooking: p.needsBooking })),
      logistics: input.logistics.map((l) => ({ id: l.id, category: l.category, title: l.title, deadline: l.deadline, choice: l.choice })),
      budget: input.budget, precomputedChecks: precomputed,
    }),
    toOutput: (w) => {
      const findings: Finding[] = [];
      const ids = new Set<string>();
      for (const f of w.findings.slice(0, 8)) {
        const known = precomputed.find((p) => p.id === f.id);
        const id = known?.id ?? (slug(f.id) || slug(f.title));
        if (!id || ids.has(id)) continue;
        ids.add(id);
        // A days fix the planner cannot carry out (clock times, transfer lengths) is advice, not a button.
        const slotForFix = slotIds.has(f.slotId) ? f.slotId : scope === "days" ? "days" : "review";
        const undoable = slotForFix === "days" && /\b\d{1,2}[:.]\d{2}\b|\b\d{1,2}\s?(am|pm)\b|\btransfer\b/i.test(f.fixInstruction);
        const fix = f.fixLabel.trim() && f.fixInstruction.trim() && !undoable && slotForFix !== "review" && slotForFix !== "brief" ? { label: f.fixLabel.trim(), instruction: f.fixInstruction.trim() } : null;
        findings.push({
          id, severity: known ? known.severity : f.severity, slotId: slotIds.has(f.slotId) ? f.slotId : known?.slotId ?? (scope === "days" ? "days" : "review"),
          title: f.title.trim(), detail: f.detail.trim(), fix: fix ?? known?.fix ?? null,
          sources: [...ledger.stamp(f.sources, { strict: true }), ...(known?.sources ?? [])].filter((s, i, all) => all.findIndex((x) => x.url === s.url) === i).slice(0, 3),
        });
      }
      // Anything verified in code is reported even if the model left it out.
      for (const p of precomputed) if (!ids.has(p.id)) findings.push(p);
      const order = { blocker: 0, warning: 1, info: 2 } as const;
      return { findings: findings.sort((a, b) => order[a.severity] - order[b.severity]) };
    },
  });
}
