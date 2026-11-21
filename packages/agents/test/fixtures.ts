import { AGENT_IO, Brief, TRAITS, type Activity, type AgentId, type AgentOutput, type AgentRunContext, type DayItem, type DayPlan, type RouteData, type TasteProfile } from "@trip/protocol";
import { runAgent } from "../src/index";

export const TODAY = "2026-11-20";
export const ctx: AgentRunContext = { mock: true };
export const emptyTaste: TasteProfile = { traits: Object.fromEntries(TRAITS.map((t) => [t, { mean: 0.5, uncertainty: 0.8 }])) as TasteProfile["traits"], evidence: [] };

export async function run<A extends AgentId>(agent: A, input: unknown, c: AgentRunContext = ctx): Promise<AgentOutput<A>> {
  const result = await runAgent(agent, input, c);
  return AGENT_IO[agent].out.parse(result.output) as AgentOutput<A>;
}

function deepMerge(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const cur = out[k];
    out[k] = v && typeof v === "object" && !Array.isArray(v) && cur && typeof cur === "object" && !Array.isArray(cur) ? deepMerge(cur as Record<string, unknown>, v as Record<string, unknown>) : v;
  }
  return out;
}
export function briefFrom(patch: Record<string, unknown>, extra: Record<string, unknown> = {}): Brief {
  return Brief.parse(deepMerge(deepMerge(Brief.parse({}) as unknown as Record<string, unknown>, patch), extra));
}

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/** A naive stand-in for the engine's solver: two or three activities per day in base order, arrival and departure items on the ends. */
export function naiveSchedule(route: RouteData, activities: Activity[], start: string, opts: { includeIds?: Record<number, string[]> } = {}): DayPlan[] {
  const days: DayPlan[] = [];
  const nights = route.bases.reduce((s, b) => s + b.nights, 0);
  const baseForDay: string[] = [];
  for (const b of route.bases) for (let i = 0; i < b.nights; i++) baseForDay.push(b.id);
  baseForDay.push(route.bases[route.bases.length - 1]!.id);
  const used = new Set<string>();
  for (let i = 0; i <= nights; i++) {
    const baseId = baseForDay[i]!;
    const items: DayItem[] = [];
    let clock = 9 * 60;
    if (i === 0) {
      items.push({ id: `d${i}-arrival`, type: "arrival", title: `Arrive ${route.entryAirport}`, start: "10:40", end: "11:30", activityId: null, placeId: null, lat: null, lng: null, travelMinFromPrev: null, note: null, cost: null });
      clock = 16 * 60;
    }
    const forced = opts.includeIds?.[i] ?? [];
    const pool = [...forced.map((id) => activities.find((a) => a.id === id)).filter((a): a is Activity => !!a), ...activities.filter((a) => a.baseId === baseId && !used.has(a.id) && !forced.includes(a.id))];
    const limit = i === 0 || i === nights ? 1 : 2;
    for (const a of pool.slice(0, Math.max(limit, forced.length))) {
      used.add(a.id);
      const startMin = a.bestTime === "evening" ? 19 * 60 : a.bestTime === "sunrise" ? 6 * 60 : clock;
      items.push({ id: `d${i}-${a.id}`, type: "activity", title: a.name, start: hhmm(startMin), end: hhmm(startMin + a.durationMin), activityId: a.id, placeId: a.placeId, lat: a.lat, lng: a.lng, travelMinFromPrev: 15, note: null, cost: a.price?.amount ?? null });
      clock = Math.max(clock, startMin + a.durationMin + 60);
    }
    if (i === nights) items.push({ id: `d${i}-departure`, type: "departure", title: `Depart ${route.exitAirport}`, start: "10:30", end: "12:10", activityId: null, placeId: null, lat: null, lng: null, travelMinFromPrev: null, note: null, cost: null });
    days.push({ index: i, date: addDays(start, i), baseId, title: `Day ${i + 1}`, summary: "", items });
  }
  return days;
}
