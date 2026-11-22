import type { AgentInput, DayPlan, Finding } from "@trip/protocol";
import { isIsoDate, weekday, weekdayName, shortDate } from "../shared/dates";
import { resolvePack } from "../shared/pack";
import { money } from "../shared/text";
import { modeOf, travelWish, wayMismatches } from "@trip/knowledge";
import { fixFromOps } from "./fixes";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/**
 * Checks that need no judgment: weekdays, opening hours, deadlines, budget arithmetic. They run in code in both
 * modes, so the model never has to work out which weekday a date falls on.
 */
export function deterministicFindings(input: AgentInput<"critic">): Finding[] {
  const { brief, route, days, logistics, budget, scope } = input;
  const pack = resolvePack(null, brief, route);
  const findings: Finding[] = [];
  const byId = new Map((pack?.experiences ?? []).map((e) => [e.id, e]));

  // Weekday and opening-hours checks on every scheduled activity.
  for (const day of days) {
    if (!isIsoDate(day.date)) continue;
    const dow = weekday(day.date);
    for (const item of day.items) {
      const act = item.activityId ? byId.get(item.activityId) : undefined;
      if (!act) continue;
      if (act.openDays && !act.openDays.includes(dow)) {
        const runs = act.openDays.map((d) => DAY_NAMES[d]).join(" and ");
        const swap = act.id === "dragon-bridge-fire-show" ? "the Han River night cruise" : "something open that day";
        findings.push({
          id: `closed-${act.id}-day-${day.index + 1}`, severity: "warning", slotId: "days",
          title: `${act.name} does not run on ${weekdayName(day.date)}s`,
          detail: `${act.name} runs on ${runs} only; day ${day.index + 1} is a ${weekdayName(day.date)}.`,
          fix: closedFix(act.name, act.id, day, swap, days), sources: act.sources.slice(0, 1),
        });
      } else if (act.openHours && (toMin(item.start) < toMin(act.openHours.open) - 5 || toMin(item.start) >= toMin(act.openHours.close))) {
        findings.push({
          id: `hours-${act.id}-day-${day.index + 1}`, severity: "warning", slotId: "days",
          title: `${act.name} is closed at ${item.start}`,
          detail: `It is open ${act.openHours.open} to ${act.openHours.close}; the plan has it at ${item.start}.`,
          fix: { label: "Move it into opening hours", instruction: `Move ${act.name} on day ${day.index + 1} to between ${act.openHours.open} and ${act.openHours.close}.` }, sources: act.sources.slice(0, 1),
        });
      }
    }
  }

  // The Dragon Bridge story: a Da Nang night that is not a weekend gets the river cruise instead, and the Critic says so.
  const show = byId.get("dragon-bridge-fire-show");
  const daNangDays = days.filter((d) => d.baseId === "da-nang" && isIsoDate(d.date));
  if (show && daNangDays.length > 0 && !findings.some((f) => f.id.startsWith("closed-dragon-bridge"))) {
    const nights = daNangDays.slice(0, Math.max(1, route.bases.find((b) => b.id === "da-nang")?.nights ?? 1));
    const scheduled = days.some((d) => d.items.some((i) => i.activityId === show.id));
    const anyWeekend = nights.some((d) => show.openDays?.includes(weekday(d.date)));
    if (!scheduled && !anyWeekend) {
      const first = nights[0]!;
      const cruise = days.some((d) => d.items.some((i) => i.activityId === "han-river-night-cruise"));
      findings.push({
        id: "dragon-bridge-weekday", severity: "info", slotId: "days",
        title: "No Dragon Bridge show on your Da Nang night",
        detail: `The Dragon Bridge fire show runs on weekend nights; your Da Nang night is a ${weekdayName(first.date)}. ${cruise ? "Swapped for a Han River night cruise, which passes under the lit bridge." : "A Han River night cruise is the best substitute."}`,
        fix: cruise ? null : { label: "Add the river cruise", instruction: `Add the Han River night cruise on the evening of day ${first.index + 1}.`, ops: [{ op: "add", target: null, with: "han-river-night-cruise", dayIndex: first.index, date: first.date.slice(0, 10) }] }, sources: show.sources.slice(0, 1),
      });
    }
  }

  // Pace check on the arrival day after a long-haul flight.
  const firstDay = days[0];
  if (firstDay && input.flights && (input.flights.outbound.durationHours ?? 0) >= 12) {
    const active = firstDay.items.filter((i) => i.type === "activity" || i.type === "anchor").length;
    if (active > 3) {
      findings.push({ id: "arrival-day-heavy", severity: "warning", slotId: "days", title: `Day 1 is heavy after a long ${modeOf(input.flights.outbound) === "flight" ? "flight" : "journey"}`, detail: `You ${modeOf(input.flights.outbound) === "flight" ? "land" : "arrive"} after about ${Math.round(input.flights.outbound.durationHours ?? 0)} hours of travel and day 1 has ${active} stops.`, fix: fixFromOps([{ op: "lighten", target: "", with: "", day: firstDay.index, toDay: null }], days), sources: [] });
    }
  }

  if (scope === "final") {
    // Only an entry item that says something must be applied for becomes a finding, and it repeats the checklist's own
    // wording so the review, the checklist and any notice can never disagree.
    const entry = logistics.find((i) => i.category === "entry" && /\b(e-?visa|visa|eta|esta|k-eta|authori[sz]ation|permit)\b/i.test(`${i.id} ${i.title}`) && !/visa[- ]free|no visa|not (needed|required)|without a visa|could not be confirmed|check before/i.test(`${i.title} ${i.detail}`));
    if (entry && entry.choice !== "done") {
      findings.push({
        id: "evisa-pending", severity: "warning", slotId: "logistics",
        title: `${/e-?visa/i.test(`${entry.id} ${entry.title}`) ? "e-visa" : "Entry paperwork"} ${entry.deadline ? `by ${shortDate(entry.deadline)}` : "still to do"}`,
        detail: `${entry.title}. ${entry.deadline ? `Apply by ${shortDate(entry.deadline)} to leave room for processing.` : "Do this before you fly."}${entry.choice === "remind" ? " A reminder is set." : ""}`,
        fix: null, sources: entry.sources.slice(0, 1),
      });
    }
    const unconfirmed = logistics.find((i) => i.category === "entry" && /could not be confirmed|unconfirmed|check before booking/i.test(`${i.title} ${i.detail}`));
    if (unconfirmed && !entry) {
      findings.push({ id: "entry-unconfirmed", severity: "warning", slotId: "logistics", title: "Entry rules not confirmed", detail: "The entry requirements for your passport could not be confirmed from an official page. Check them before you book flights.", fix: null, sources: unconfirmed.sources.slice(0, 1) });
    }
    const insurance = logistics.find((i) => i.category === "insurance");
    if (insurance && (insurance.choice === "skip" || insurance.choice === null)) {
      findings.push({ id: "insurance-skipped", severity: "warning", slotId: "logistics", title: insurance.choice === "skip" ? "Insurance skipped" : "Insurance not decided yet", detail: insurance.choice === "skip" ? "You are travelling without medical or cancellation cover. It can still be added before departure." : "The plan has no medical or cancellation cover yet. Decide on the checklist; it can be added any time before departure.", fix: null, sources: insurance.sources.slice(0, 1) });
    }
    if (budget.cap !== null && budget.total > budget.cap) {
      findings.push({ id: "over-budget", severity: "warning", slotId: "review", title: `${money(budget.total - budget.cap)} over budget`, detail: `The plan totals ${money(budget.total)} against a cap of ${money(budget.cap)}. Stays are the easiest place to save.`, fix: { label: "Find cheaper stays", instruction: "cheaper" }, sources: [] });
    }
    const noFly = !!input.way?.noFly || travelWish(brief).noFly;
    if (!input.flights) {
      findings.push({ id: "flights-open", severity: "info", slotId: "flights", title: noFly ? "How you get there is not chosen yet" : "Flights not chosen yet", detail: noFly ? "Arrival and departure times are assumed until the train, coach or drive is picked." : "Arrival and departure times are assumed until flights are picked.", fix: null, sources: [] });
    }
  }

  findings.push(...wayFindings(input));
  return findings;
}

/** The facts of the chosen way that words can be checked against. */
export function wayFacts(input: Pick<AgentInput<"critic">, "way" | "route">): { modes: ("flight" | "train" | "coach" | "drive" | "ferry")[]; terminals: string[]; airports: string[] } | null {
  const way = input.way;
  if (!way || way.source === "none") return null;
  const modes = [...new Set([way.in.mode, way.out.mode])];
  return { modes, terminals: [way.in.name, way.out.name], airports: modes.includes("flight") ? [] : [input.route.entryAirport, input.route.exitAirport].filter((a) => /^[A-Z]{3}$/.test(a)) };
}

/** The plan against the way that was chosen: a day plan or a checklist that still speaks of flying on a ground journey. */
function wayFindings(input: AgentInput<"critic">): Finding[] {
  const facts = wayFacts(input);
  const way = input.way;
  if (!facts || !way || facts.modes.includes("flight")) return [];
  const out: Finding[] = [];
  const word = way.in.mode === "drive" ? "by car" : `by ${way.in.mode}`;
  const ends = input.days.flatMap((d) => d.items.filter((i) => i.type === "arrival" || i.type === "departure").map((i) => ({ d, i })));
  const wrong = ends.find(({ i }) => wayMismatches({ title: i.title, detail: i.note ?? "" }, facts).length > 0);
  if (wrong) {
    out.push({
      id: "way-days-mismatch", severity: "warning", slotId: "days", title: `Day ${wrong.d.index + 1} does not match how you travel`,
      detail: `The plan reads "${wrong.i.title}" on day ${wrong.d.index + 1}, but you travel ${word}, ${wrong.i.type === "arrival" ? `arriving at ${way.in.name}` : `leaving from ${way.out.name}`}.`, fix: null, sources: [],
    });
  }
  if (input.scope === "final") {
    const item = input.logistics.find((l) => wayMismatches(l, facts).length > 0);
    if (item) {
      out.push({
        id: "way-checklist-mismatch", severity: "warning", slotId: "logistics", title: "Checklist does not match how you travel",
        detail: `"${item.title}" is written for a flight, but you travel ${word} (${way.in.name}${way.out.name !== way.in.name ? `, back from ${way.out.name}` : ""}).`, fix: null, sources: [],
      });
    }
  }
  return out;
}

function closedFix(name: string, id: string, day: DayPlan, swap: string, days: DayPlan[]): NonNullable<Finding["fix"]> {
  // The cruise is a known activity, so the swap is exact; otherwise the closed stop comes off that day.
  const fix = fixFromOps([act(id, day.index, swap)], days);
  return fix ?? { label: `Swap for ${swap}`, instruction: `Replace ${name} on day ${day.index + 1} with ${swap}.` };
}
const act = (id: string, day: number, swap: string) => (id === "dragon-bridge-fire-show" ? { op: "swap" as const, target: id, with: "Han River night cruise", day, toDay: null } : { op: "remove" as const, target: id, with: "", day, toDay: null });
