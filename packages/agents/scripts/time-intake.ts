/**
 * Intake on a spread of first messages: how long each takes, how many tokens it writes, and what brief comes out.
 *   pnpm --filter @trip/agents time:intake
 */
import { prewarm, runAgent } from "../src/index";

const prompts = [
  "JFK to Chicago for a weekend in March",
  "Plan a trip for me to Vietnam, 4 nights and 5 days",
  "5 nights in Lisbon in May from Boston, we're a couple who love food and slow mornings",
  "A week at the beach in Bali for a family of four from Sydney in July, kids are 6 and 9, keep it easy",
  "12 days in Japan in April from San Francisco: Tokyo, Kyoto and somewhere quieter, we like trains and onsens",
  "Long weekend in Goa from Mumbai in December, two friends, on a budget",
  "Rome and Barcelona in 3 days from London next month, vegetarian, I hate early flights and I only want carry-on",
  "Long weekend in Hoi An from Singapore, Feb 26 to Mar 1, vegetarian, under $1500",
];
await prewarm();
const times: number[] = [];
for (const prompt of prompts) {
  const t0 = Date.now();
  const r = await runAgent("intake", { prompt, today: new Date().toISOString().slice(0, 10), memories: [] }, { mock: false });
  const ms = Date.now() - t0;
  times.push(ms);
  const o = r.output as { blockers: string[]; briefPatch: Record<string, unknown>; title: string; ack: string; assumptions: { label: string; source: string }[] };
  const b = o.briefPatch;
  console.log(ms, "ms, out", r.usage.outputTokens, "|", o.title, "|", JSON.stringify({ d: b.destination, o: b.origin, dates: b.dates, n: b.nights, t: b.travelers, bud: b.budget, pace: b.pace, i: b.interests, hard: b.hard }), "| blockers", o.blockers.join(","), "| chips", o.assumptions.map((a) => a.label + (a.source === "stated" ? "*" : "")).join(", "), "|", o.ack);
}
times.sort((a, b) => a - b);
console.log("median", times[Math.floor(times.length / 2)], "ms; max", times[times.length - 1], "ms");
