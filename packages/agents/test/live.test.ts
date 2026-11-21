import { AGENT_IO, Brief, TRAITS, type AgentId, type AgentOutput, type TasteProfile } from "@trip/protocol";
import { checkSources, closeToolCache, isOfficialSource } from "@trip/tools";
import { afterAll, describe, expect, it } from "vitest";
import { AGENT_META, runAgent } from "../src/index";
import { naiveSchedule } from "./fixtures";

/**
 * Live smoke tests against the Claude API and Google Places (real money: a full run costs well under $2).
 * Run with: pnpm --filter @trip/agents test:live     (optionally LIVE_AGENTS=intake,strategist to run a subset)
 */
const live = process.env.RUN_LIVE === "1";
if (live) process.loadEnvFile(new URL("../../../.env.local", import.meta.url));
const only = (process.env.LIVE_AGENTS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const wants = (agent: AgentId) => only.length === 0 || only.includes(agent);

const PROMPT = "Plan a trip for me to Vietnam, 4 nights and 5 days.";
const TODAY = new Date().toISOString().slice(0, 10);
const KNOWN = ["beach", "food_adventure", "early_bird"];
const taste: TasteProfile = {
  traits: Object.fromEntries(TRAITS.map((t) => [t, { mean: t === "beach" ? 0.3 : t === "food_adventure" ? 0.8 : t === "early_bird" ? 0.3 : 0.5, uncertainty: KNOWN.includes(t) ? 0.3 : 0.8 }])) as TasteProfile["traits"],
  evidence: [],
};
const report: { agent: string; ms: number; usd: number; model: string; in: number; out: number; searches: number; apiCalls: number; notes: number }[] = [];
const usd = (n: number) => "$" + n.toFixed(4);

async function runLive<A extends AgentId>(agent: A, input: unknown): Promise<AgentOutput<A>> {
  const notes: string[] = [];
  const t0 = Date.now();
  const result = await runAgent(agent, input, { mock: false, onProgress: (n) => void notes.push(n) });
  const ms = Date.now() - t0;
  const u = result.usage;
  report.push({ agent, ms, usd: u.usd, model: u.model, in: u.inputTokens, out: u.outputTokens, searches: u.searches, apiCalls: u.apiCalls, notes: notes.length });
  console.log("[live]", agent, ms, "ms", usd(u.usd), u.model, "in", u.inputTokens, "cached", u.cacheReadTokens, "out", u.outputTokens, "searches", u.searches, "tool calls", u.apiCalls);
  console.log("[live]", agent, "notes:", notes.join(" | "));
  expect(ms).toBeLessThan(AGENT_META[agent].timeoutMs);
  return AGENT_IO[agent].out.parse(result.output) as AgentOutput<A>;
}

const briefWithDates = (patch: Record<string, unknown>) =>
  Brief.parse({
    ...patch,
    rawPrompt: PROMPT,
    origin: { city: "New York", airport: "JFK" },
    passportCountry: "United States",
    dates: { start: "2027-02-22", end: "2027-02-26", hint: null },
    nights: 4,
  });

const CENTRAL = {
  kind: "route" as const,
  name: "Central",
  bases: [
    { id: "hoi-an", name: "Hoi An", nights: 3, lat: 15.8772, lng: 108.3283, why: "Lantern-lit old town." },
    { id: "da-nang", name: "Da Nang", nights: 1, lat: 16.0655, lng: 108.224, why: "Beach and the airport." },
  ],
  entryAirport: "DAD",
  exitAirport: "DAD",
  seasonNote: "",
  highlights: [],
  tradeoffs: { pros: [], cons: [] },
  traitTags: {},
};

describe.skipIf(!live)("agents (live)", () => {
  let patch: Record<string, unknown> = { destination: { query: "Vietnam", country: "Vietnam", packId: "vietnam" } };
  let route: typeof CENTRAL | AgentOutput<"strategist">["shapes"][number]["data"] = CENTRAL;

  afterAll(async () => {
    console.log("[live] summary");
    console.table(report);
    console.log("[live] total:", (report.reduce((s, r) => s + r.ms, 0) / 1000).toFixed(1), "s", usd(report.reduce((s, r) => s + r.usd, 0)));
    await closeToolCache();
  });

  it.skipIf(!wants("intake"))("intake parses the Vietnam prompt quickly", async () => {
    const out = await runLive("intake", { prompt: PROMPT, today: TODAY, memories: [{ key: "home_airport", value: "JFK", hard: false, confidence: 0.9 }] });
    console.log("[live] intake output:", JSON.stringify(out));
    patch = out.briefPatch;
    expect(out.blockers).toEqual(["dates"]);
    expect(out.briefPatch).toMatchObject({ destination: { query: "Vietnam", packId: "vietnam" }, nights: 4, travelers: { adults: 1 } });
    expect(() => Brief.parse(out.briefPatch)).not.toThrow();
    expect(out.ack.length).toBeGreaterThan(10);
    expect(out.assumptions.length).toBeGreaterThan(0);
  }, 30_000);

  it.skipIf(!wants("strategist"))("strategist proposes sourced shapes from the pack", async () => {
    const out = await runLive("strategist", { brief: briefWithDates(patch), taste, pack: null });
    for (const s of out.shapes) console.log("  ", s.id, "|", s.title, "|", s.data.entryAirport + "-" + s.data.exitAirport, "|", s.sources.length, "sources |", s.data.seasonNote);
    console.log("   recommended:", out.recommendedId, "|", out.because);
    expect(out.shapes.length).toBeGreaterThanOrEqual(2);
    for (const s of out.shapes) {
      expect(s.data.bases.reduce((n, b) => n + b.nights, 0)).toBe(4);
      expect(checkSources(s.sources).ok).toBe(true);
      expect(Object.keys(s.data.traitTags).length).toBeGreaterThan(2);
    }
    expect(out.shapes.some((s) => s.id === out.recommendedId)).toBe(true);
    route = out.shapes.find((s) => s.id === out.recommendedId)!.data;
  }, 60_000);

  it.skipIf(!wants("stay_scout"))("stay scout returns real, sourced places with prices and photos", async () => {
    const base = route.bases[0]!;
    const checkOut = new Date(Date.UTC(2027, 1, 22 + base.nights)).toISOString().slice(0, 10);
    const out = await runLive("stay_scout", {
      brief: briefWithDates(patch), taste, base, checkIn: "2027-02-22", checkOut, budgetPerNight: { min: 40, max: 140 }, constraints: [], excludeNames: [],
    });
    console.log("[live] stay areaNote:", out.areaNote);
    for (const c of out.candidates) {
      console.log("  ", c.title, "|", c.data.area, "|", usd(c.data.price.amount), "|", c.data.rating, "(" + c.data.reviewCount + ")", "| walk", c.data.walkMinToCenter, "min | photos", c.data.photos.length, "|", c.data.facts.join("; "));
    }
    expect(out.candidates.length).toBeGreaterThanOrEqual(3);
    for (const c of out.candidates) {
      expect(c.data.placeId).toBeTruthy();
      expect(checkSources(c.sources).ok).toBe(true);
      expect(c.data.price).toMatchObject({ basis: "per_night", freshness: "estimate" });
      expect(c.data.bookingUrl).toMatch(/^https:\/\//);
      expect(c.data.walkMinToCenter).not.toBeNull();
      for (const p of c.data.photos) expect(p).toMatch(/^\/api\/photo\?ref=places%2F/);
    }
    expect(out.candidates.some((c) => c.data.photos.length > 0)).toBe(true);
    expect(out.areaNote.length).toBeGreaterThan(20);
  }, 120_000);

  it.skipIf(!wants("logistics_officer"))("logistics officer cites official sources for entry rules", async () => {
    const out = await runLive("logistics_officer", { brief: briefWithDates(patch), route });
    for (const i of out.items) {
      console.log("   [" + i.category + "]", i.title, "| deadline", i.deadline, "| cost", i.cost, "|", i.choices.join("/"), "|", i.sources.map((s) => s.url).join(" "));
      console.log("      ", i.detail);
    }
    for (const n of out.notices) console.log("   notice(" + n.severity + "):", n.title, "-", n.detail);
    expect(out.items.length).toBeGreaterThanOrEqual(4);
    for (const i of out.items) expect(checkSources(i.sources).ok).toBe(true);
    const entry = out.items.filter((i) => i.category === "entry");
    expect(entry.length).toBeGreaterThanOrEqual(1);
    for (const i of entry) expect(i.sources.every((s) => isOfficialSource(s.url))).toBe(true);
  }, 120_000);

  /* ---- Opt-in: the rest of the crew, fed with mock upstream output. LIVE_AGENTS=experience_curator,composer,... ---- */

  const optIn = (agent: AgentId) => !only.includes(agent);
  const mockOut = async <A extends AgentId>(agent: A, input: unknown) => AGENT_IO[agent].out.parse((await runAgent(agent, input, { mock: true })).output) as AgentOutput<A>;
  async function centralPlan() {
    process.env.MOCK_DELAY_MS = "0";
    const brief = briefWithDates(patch);
    const curator = await mockOut("experience_curator", { brief, taste, route: CENTRAL, pack: null });
    const schedule = naiveSchedule(CENTRAL, curator.activities, "2027-02-22", {
      includeIds: { 0: ["hoi-an-lantern-boat"], 1: ["my-son-sanctuary", "tra-que-cooking-class"], 2: ["cam-thanh-basket-boats", "an-bang-beach"], 3: ["marble-mountains", "han-river-night-cruise"], 4: ["han-market"] },
    });
    const flights = (await mockOut("flight_scout", { brief, route: CENTRAL, constraints: [] })).candidates[0]!.data;
    const stays = await Promise.all(CENTRAL.bases.map(async (base) => (await mockOut("stay_scout", { brief, taste, base, checkIn: "2027-02-22", checkOut: "2027-02-25", budgetPerNight: { min: 40, max: 140 }, constraints: [], excludeNames: [] })).candidates[0]!.data));
    const logistics = (await mockOut("logistics_officer", { brief, route: CENTRAL })).items;
    return { brief, curator, schedule, flights, stays, logistics };
  }

  it.skipIf(optIn("experience_curator"))("experience curator (opt-in) ranks the pack and may add grounded extras", async () => {
    const out = await runLive("experience_curator", { brief: briefWithDates(patch), taste, route: CENTRAL, pack: null });
    for (const a of out.activities) console.log("  ", a.priority, a.id, "|", a.baseId, "|", a.bestTime, "|", a.placeId ? "places" : "pack", "|", a.sources.length, "sources");
    expect(out.activities.length).toBeGreaterThanOrEqual(8);
    for (const a of out.activities) {
      expect(["hoi-an", "da-nang"]).toContain(a.baseId);
      expect(checkSources(a.sources).ok).toBe(true);
    }
    expect(out.activities.find((a) => a.id === "dragon-bridge-fire-show")?.openDays ?? [6, 0]).toEqual([6, 0]);
  }, 120_000);

  it.skipIf(optIn("discovery_scout"))("discovery scout (opt-in) returns sourced, specific finds", async () => {
    const out = await runLive("discovery_scout", { brief: briefWithDates(patch), taste, route: CENTRAL });
    for (const d of out.discoveries) console.log("  ", d.id, "|", d.title, "| day", d.suggestedDayIndex, d.bestTime, "|", d.sources.map((s) => s.url).join(" "), "\n      ", d.detail);
    for (const d of out.discoveries) expect(checkSources(d.sources).ok).toBe(true);
  }, 120_000);

  it.skipIf(optIn("food_scout"))("food scout (opt-in) picks real restaurants along each day", async () => {
    const plan = await centralPlan();
    const out = await runLive("food_scout", { brief: plan.brief, taste, route: CENTRAL, days: plan.schedule });
    console.log("  ", out.summary);
    for (const p of out.picks) console.log("   day", p.dayIndex, p.meal, "|", p.name, "|", p.dish, "|", p.priceLevel, p.estCost, "| rating", p.rating, "|", p.why);
    expect(out.picks.length).toBeGreaterThanOrEqual(4);
    for (const p of out.picks) {
      expect(p.placeId).toBeTruthy();
      expect(checkSources(p.sources).ok).toBe(true);
    }
  }, 120_000);

  it.skipIf(optIn("composer"))("composer (opt-in) narrates the schedule and turns a refine into solver hints", async () => {
    const plan = await centralPlan();
    const base = { brief: plan.brief, taste, route: CENTRAL, flights: plan.flights, stays: plan.stays, schedule: plan.schedule, activities: plan.curator.activities };
    const out = await runLive("composer", { ...base, refine: null });
    for (const d of out.days) console.log("   day", d.index + 1, "|", d.title, "|", d.summary, "| notes", Object.keys(d.itemNotes).length);
    console.log("   hints:", JSON.stringify(out.solverHints));
    expect(out.days).toHaveLength(5);
    const refined = await runLive("composer", { ...base, refine: { text: "Make day 3 slower.", dayIndex: 2 } });
    console.log("   refine day 3:", refined.days[2]!.title, "|", refined.days[2]!.summary, "| hints:", JSON.stringify(refined.solverHints));
    expect(refined.solverHints?.energyBudgetByDay["2"]).toBeLessThan(0.6);
  }, 120_000);

  it.skipIf(optIn("critic"))("critic (opt-in) keeps the verified checks and adds judgment", async () => {
    const plan = await centralPlan();
    const out = await runLive("critic", {
      brief: plan.brief, route: CENTRAL, flights: plan.flights, stays: plan.stays, days: plan.schedule, dining: [],
      logistics: plan.logistics.map((i) => (i.id === "insurance" ? { ...i, choice: "skip" as const } : i)), budget: { total: 1860, cap: 2000 }, scope: "final",
    });
    for (const f of out.findings) console.log("   [" + f.severity + "]", f.id, "|", f.slotId, "|", f.title, "|", f.detail, "| fix:", f.fix?.label ?? "-");
    const ids = out.findings.map((f) => f.id);
    for (const id of ["dragon-bridge-weekday", "evisa-pending", "insurance-skipped"]) expect(ids).toContain(id);
  }, 120_000);

  it.skipIf(optIn("concierge"))("concierge (opt-in) maps free text to actions fast", async () => {
    const brief = briefWithDates(patch);
    const slots = [{ slotId: "route", label: "Route", status: "options_ready", decisionTitle: null }, { slotId: "days", label: "Days", status: "empty", decisionTitle: null }];
    const card = { cardId: "card-1", type: "options", slotId: "route", summary: "Route shape: recommended Central", options: [{ optionId: "opt-n", title: "North · Hanoi 3N + Ha Long Bay 1N", role: "best_value" }, { optionId: "opt-c", title: "Central · Hoi An 3N + Da Nang 1N", role: "best_fit" }, { optionId: "opt-s", title: "South · Ho Chi Minh City 3N + Mekong Delta 1N", role: "wildcard" }] };
    const pick = await runLive("concierge", { message: "Central.", brief, slots, visibleCards: [card], today: TODAY });
    console.log("   ", JSON.stringify(pick));
    expect(pick.actions[0]).toMatchObject({ type: "choose", slotId: "route", optionId: "opt-c" });
    const edit = await runLive("concierge", { message: "Actually make it 6 nights and add my wife", brief, slots, visibleCards: [card], today: TODAY });
    console.log("   ", JSON.stringify(edit));
    expect(edit.actions[0]).toMatchObject({ type: "edit_brief", patch: { nights: 6, travelers: { adults: 2 } } });
  }, 60_000);

  it.skipIf(optIn("memory_keeper"))("memory keeper (opt-in) proposes at most one memory", async () => {
    const out = await runLive("memory_keeper", {
      recentDecisions: [
        { slotId: "stay:hoi-an", chosenTitle: "Riverside boutique, An Hoi", rejected: [{ title: "Beach villa, An Bang", reason: "too far from the old town on foot" }], facts: ["8-min walk to the Old Town over the footbridge"] },
        { slotId: "stay:da-nang", chosenTitle: "City hotel, Hai Chau", rejected: [], facts: ["5-min walk to Han Market and the riverfront"] },
      ],
      existing: [],
    });
    console.log("   ", JSON.stringify(out));
    expect(out.proposals.length).toBeLessThanOrEqual(1);
  }, 30_000);

  it.skipIf(!only.includes("flight_scout"))("flight scout (opt-in) returns estimate fares with consulted sources", async () => {
    const out = await runLive("flight_scout", { brief: briefWithDates(patch), route, constraints: [] });
    for (const c of out.candidates) {
      console.log("  ", c.title, "|", c.data.summary, "|", usd(c.data.price.amount), "| via", c.data.outbound.via.join(","), "|", c.data.outbound.durationHours, "h |", c.sources.map((s) => s.url).join(" "));
    }
    expect(out.candidates.length).toBeGreaterThanOrEqual(2);
    for (const c of out.candidates) {
      expect(checkSources(c.sources).ok).toBe(true);
      expect(c.data.price.freshness).toBe("estimate");
    }
  }, 120_000);
});
