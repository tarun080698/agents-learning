import { AIRPORTS, distanceKm, durationBand, locatePlace } from "@trip/knowledge";
import { AGENT_IO, Brief, TRAITS, type AgentId, type AgentOutput, type TasteProfile } from "@trip/protocol";
import { checkSources, closeToolCache } from "@trip/tools";
import { afterAll, describe, expect, it } from "vitest";
import { AGENT_META, runAgent } from "../src/index";

/**
 * Live checks for trips outside the bundled walkthrough (real money, well under $2 for everything).
 *   RUN_LIVE=1 pnpm --filter @trip/agents exec vitest run test/live-hardening.test.ts
 *   LIVE_CASES=intake,chicago,lisbon,flights picks a subset.
 */
const live = process.env.RUN_LIVE === "1";
if (live) process.loadEnvFile(new URL("../../../.env.local", import.meta.url));
const only = (process.env.LIVE_CASES ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const wants = (name: string) => only.length === 0 || only.includes(name);

const TODAY = new Date().toISOString().slice(0, 10);
const taste: TasteProfile = { traits: Object.fromEntries(TRAITS.map((t) => [t, { mean: 0.5, uncertainty: 0.8 }])) as TasteProfile["traits"], evidence: [] };
const report: { run: string; agent: string; ms: number; usd: number; searches: number; apiCalls: number }[] = [];

async function runLive<A extends AgentId>(label: string, agent: A, input: unknown): Promise<AgentOutput<A>> {
  const t0 = Date.now();
  const result = await runAgent(agent, input, { mock: false });
  const ms = Date.now() - t0;
  report.push({ run: label, agent, ms, usd: result.usage.usd, searches: result.usage.searches, apiCalls: result.usage.apiCalls });
  expect(ms).toBeLessThan(AGENT_META[agent].timeoutMs);
  return AGENT_IO[agent].out.parse(result.output) as AgentOutput<A>;
}

type Want = { destination: string; origin: [string | null, string | null] | null; nights: number | null };
/** Six of the prompts the mock parser is tested on, against the real intake. */
const PROMPTS: [string, Want][] = [
  ["JFK to Chicago for a weekend", { destination: "Chicago", origin: ["New York", "JFK"], nights: 2 }],
  ["from Boston Logan to Lisbon, 5 nights in May", { destination: "Lisbon", origin: ["Boston", "BOS"], nights: 5 }],
  ["plan 3 days in Tokyo", { destination: "Tokyo", origin: null, nights: 2 }],
  ["Vietnam, 4 nights and 5 days", { destination: "Vietnam", origin: null, nights: 4 }],
  ["I want to go to Chicago. For a long weekend, flying from JFK.", { destination: "Chicago", origin: ["New York", "JFK"], nights: null }],
  ["Fly me from Mumbai to Goa for 3 nights in December", { destination: "Goa", origin: ["Mumbai", "BOM"], nights: 3 }],
];

describe.skipIf(!live)("hardening (live)", () => {
  afterAll(async () => {
    console.table(report.map((r) => ({ ...r, usd: Number(r.usd.toFixed(4)) })));
    console.log("[live] total:", (report.reduce((s, r) => s + r.ms, 0) / 1000).toFixed(1), "s", "$" + report.reduce((s, r) => s + r.usd, 0).toFixed(4));
    await closeToolCache();
  });

  it.skipIf(!wants("intake"))("real intake parses origin and destination for six prompts", async () => {
    for (const [prompt, want] of PROMPTS) {
      const out = await runLive(prompt, "intake", { prompt, today: TODAY, memories: [] });
      const patch = out.briefPatch as { destination?: { query: string; country: string | null }; origin?: { city: string | null; airport: string | null }; nights?: number };
      console.log("[live] intake", JSON.stringify(prompt), "->", JSON.stringify({ destination: patch.destination, origin: patch.origin ?? null, nights: patch.nights ?? null, blockers: out.blockers, title: out.title }));
      expect(patch.destination?.query, prompt).toBe(want.destination);
      expect(patch.destination?.query).toMatch(/^[\p{L}][\p{L}' -]*[\p{L}]$/u);
      expect(patch.origin ? [patch.origin.city, patch.origin.airport] : null, prompt).toEqual(want.origin);
      if (want.nights !== null) expect(patch.nights ?? null, prompt).toBe(want.nights);
      expect(out.blockers.includes("origin"), prompt).toBe(want.origin === null);
      expect(() => Brief.parse(out.briefPatch)).not.toThrow();
    }
  }, 120_000);

  const noPack = (name: string, prompt: string, nights: number, dates: { start: string; end: string }, origin: { city: string; airport: string }, entryAirports: string[], near: { lat: number; lng: number }) =>
    it.skipIf(!wants(name))(`strategist without a pack: ${prompt}`, async () => {
      const brief = Brief.parse({ rawPrompt: prompt, destination: { query: name === "chicago" ? "Chicago" : "Lisbon", country: name === "chicago" ? "United States" : "Portugal", packId: null }, origin, dates: { ...dates, hint: null }, nights, passportCountry: "United States" });
      const out = await runLive(name, "strategist", { brief, taste, pack: null });
      for (const s of out.shapes) console.log("[live]", name, "|", s.id, "|", s.title, "|", s.data.bases.map((b) => `${b.name} ${b.nights}N @${b.lat.toFixed(3)},${b.lng.toFixed(3)}`).join(" + "), "|", `${s.data.entryAirport}-${s.data.exitAirport}`, "|", s.sources.length, "sources |", s.data.seasonNote);
      console.log("[live]", name, "recommended:", out.recommendedId, "|", out.because);
      expect(out.shapes.length).toBeGreaterThanOrEqual(2);
      expect(out.shapes.some((s) => s.id === out.recommendedId)).toBe(true);
      for (const s of out.shapes) {
        expect(s.data.bases.reduce((n, b) => n + b.nights, 0)).toBe(nights);
        expect(checkSources(s.sources).ok).toBe(true);
        expect(s.data.entryAirport).toMatch(/^[A-Z]{3}$/);
        // Real places, in the right part of the world, and an airport that serves them.
        for (const b of s.data.bases) expect(distanceKm(b, near), `${s.id} ${b.name}`).toBeLessThan(450);
        const entry = AIRPORTS[s.data.entryAirport];
        if (entry) expect(distanceKm(entry, s.data.bases[0]!), `${s.id} entry airport`).toBeLessThan(450);
      }
      const rec = out.shapes.find((s) => s.id === out.recommendedId)!;
      expect(entryAirports).toContain(rec.data.entryAirport);
      expect(JSON.stringify(out)).not.toMatch(/Vietnam|Hoi An|Da Nang/);
    }, 90_000);

  noPack("chicago", "Chicago, 2 nights from JFK", 2, { start: "2027-03-12", end: "2027-03-14" }, { city: "New York", airport: "JFK" }, ["ORD", "MDW"], locatePlace("Chicago")!);
  noPack("lisbon", "Lisbon 5 nights", 5, { start: "2027-05-10", end: "2027-05-15" }, { city: "New York", airport: "JFK" }, ["LIS", "OPO", "FAO"], locatePlace("Lisbon")!);

  it.skipIf(!only.includes("flights"))("flight scout (opt-in): JFK to Chicago comes back as flights a person would take", async () => {
    const brief = Brief.parse({ rawPrompt: "JFK to Chicago for a weekend", destination: { query: "Chicago", country: "United States", packId: null }, origin: { city: "New York", airport: "JFK" }, dates: { start: "2027-03-12", end: "2027-03-14", hint: null }, nights: 2 });
    const route = { kind: "route" as const, name: "Chicago", bases: [{ id: "chicago", name: "Chicago", nights: 2, lat: 41.8781, lng: -87.6298, why: "" }], entryAirport: "ORD", exitAirport: "ORD", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} };
    const out = await runLive("flights", "flight_scout", { brief, route, constraints: [] });
    const band = durationBand(distanceKm(AIRPORTS.JFK!, AIRPORTS.ORD!), 1);
    for (const c of out.candidates) {
      console.log("[live] flight |", c.title, "|", c.data.summary, "| $" + c.data.price.amount, "|", c.data.outbound.from, "->", c.data.outbound.to, "via", c.data.outbound.via.join(",") || "-", "|", c.data.outbound.durationHours, "h |", c.data.outbound.departLocal, "->", c.data.outbound.arriveLocal, "|", c.sources.map((s) => s.url).join(" "));
      expect(c.data.outbound.stops).toBeLessThanOrEqual(1);
      if (c.data.outbound.durationHours !== null) expect(c.data.outbound.durationHours).toBeLessThanOrEqual(band.max);
      expect(c.data.price.amount).toBeGreaterThan(40);
      expect(c.data.price.amount).toBeLessThan(2000);
      expect(checkSources(c.sources).ok).toBe(true);
    }
    expect(out.candidates.length).toBeGreaterThanOrEqual(2);
    expect(out.candidates.some((c) => c.data.outbound.stops === 0)).toBe(true);
  }, 120_000);
});
