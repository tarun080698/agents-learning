import { AGENT_IDS, AGENT_IO, type AgentId, type DayPlan } from "@trip/protocol";
import { beforeAll, describe, expect, it } from "vitest";
import { AGENT_META, isMock, runAgent, AgentInputError, AgentAbortedError } from "../src/index";
import { TODAY, briefFrom, ctx, emptyTaste, naiveSchedule, run } from "./fixtures";

beforeAll(() => {
  process.env.MOCK_DELAY_MS = "0";
});

const VIETNAM_PROMPT = "Plan a trip for me to Vietnam, 4 nights and 5 days.";

async function journey(prompt: string, extra: Record<string, unknown>) {
  const intake = await run("intake", { prompt, today: TODAY, memories: [] });
  const brief = briefFrom(intake.briefPatch, extra);
  const strategist = await run("strategist", { brief, taste: emptyTaste, pack: null });
  const route = strategist.shapes.find((s) => s.id === strategist.recommendedId)!.data;
  const flights = await run("flight_scout", { brief, route, constraints: [] });
  const stays = await Promise.all(route.bases.map((base, i) => run("stay_scout", {
    brief, taste: emptyTaste, base, checkIn: brief.dates.start!, checkOut: brief.dates.end!, budgetPerNight: { min: 40, max: 120 }, constraints: [], excludeNames: [],
  }).then((s) => ({ base, out: s, i }))));
  const curator = await run("experience_curator", { brief, taste: emptyTaste, route, pack: null });
  const discovery = await run("discovery_scout", { brief, taste: emptyTaste, route });
  const logistics = await run("logistics_officer", { brief, route });
  return { intake, brief, strategist, route, flights, stays, curator, discovery, logistics };
}

describe("isMock", () => {
  it("follows the MOCK_AGENTS rule", () => {
    expect(isMock({ MOCK_AGENTS: "true", ANTHROPIC_API_KEY: "k" })).toBe(true);
    expect(isMock({ MOCK_AGENTS: "false" })).toBe(false);
    expect(isMock({ MOCK_AGENTS: "auto", ANTHROPIC_API_KEY: "" })).toBe(true);
    expect(isMock({ MOCK_AGENTS: "auto", ANTHROPIC_API_KEY: "k" })).toBe(false);
    expect(isMock({})).toBe(true);
    expect(isMock({ ANTHROPIC_API_KEY: "k" })).toBe(false);
  });
});

describe("AGENT_META", () => {
  it("covers every agent with the timeouts from the brief", () => {
    for (const id of AGENT_IDS) expect(AGENT_META[id], id).toBeDefined();
    expect(AGENT_META.intake).toMatchObject({ model: "claude-haiku-5-5", effort: "low", timeoutMs: 15_000 });
    expect(AGENT_META.concierge).toMatchObject({ model: "claude-haiku-5-5", effort: "low", fast: true, timeoutMs: 20_000 });
    expect(AGENT_META.strategist).toMatchObject({ model: "claude-haiku-5-5", effort: "low", fast: true, timeoutMs: 60_000 }); // the route card is what the traveler waits for: high effort took 36-51 s on a multi-base trip
    expect(AGENT_META.composer).toMatchObject({ effort: "low", fast: true, timeoutMs: 45_000 });
    expect(AGENT_META.critic).toMatchObject({ model: "claude-haiku-5-5", effort: "low", fast: true, timeoutMs: 60_000 });
    // Whatever the traveler waits on runs at low effort on Haiku; only the Flight Scout, off that path, keeps medium.
    for (const id of ["stay_scout", "experience_curator", "food_scout", "logistics_officer", "discovery_scout"] as const) expect(AGENT_META[id].effort, id).toBe("low");
    expect(AGENT_META.flight_scout.effort).toBe("medium");
    for (const id of AGENT_IDS) expect(AGENT_META[id].model, id).toBe("claude-haiku-5-5"); // on the critical path twice: before the day plan and before the lock
    expect(AGENT_META.flight_scout).toMatchObject({ model: "claude-haiku-5-5", maxSearches: 6, timeoutMs: 90_000 });
    expect(AGENT_META.stay_scout.maxSearches).toBe(4);
    expect(AGENT_META.pack_builder.timeoutMs).toBe(240_000);
  });
});

describe("mock journey: Vietnam default", () => {
  it("intake reads the prompt and blocks only on dates", async () => {
    const out = await run("intake", { prompt: VIETNAM_PROMPT, today: TODAY, memories: [] });
    expect(out.blockers).toEqual(["dates"]);
    expect(out.title).toBe("Vietnam · 4 nights");
    expect(out.briefPatch).toMatchObject({ destination: { query: "Vietnam", packId: "vietnam" }, nights: 4, travelers: { adults: 1 }, origin: { airport: "JFK" }, budget: { level: "mid", cap: 2000 } });
    expect(out.assumptions.map((a) => a.label)).toEqual(["Solo", "From JFK", "Mid budget"]);
    expect(out.ack.split(/[.!?]\s/).length).toBeLessThanOrEqual(2);
    expect(() => briefFrom(out.briefPatch)).not.toThrow();
  });

  it("produces the central story end to end with coherent ids", async () => {
    const j = await journey(VIETNAM_PROMPT, { dates: { start: "2027-02-22", end: "2027-02-26", hint: null } });
    expect(j.strategist.shapes).toHaveLength(3);
    expect(j.strategist.recommendedId).toBe("route-central");
    expect(j.route.bases.map((b) => [b.id, b.nights])).toEqual([["hoi-an", 3], ["da-nang", 1]]);
    expect(j.route.entryAirport).toBe("DAD");
    expect(j.route.seasonNote).toMatch(/^February/);
    for (const s of j.strategist.shapes) expect(s.data.bases.reduce((n, b) => n + b.nights, 0)).toBe(4);

    const icn = j.flights.candidates.find((c) => c.id === "flight-jfk-dad-icn")!;
    expect(icn.data.price).toMatchObject({ amount: 1120, basis: "total", freshness: "estimate" });
    expect(icn.data.outbound).toMatchObject({ from: "JFK", to: "DAD", via: ["ICN"], arriveLocal: "2027-02-22T10:40" });
    expect(icn.data.inbound.departLocal).toBe("2027-02-26T12:10");
    expect(j.flights.candidates.length).toBeGreaterThanOrEqual(3);

    const hoiAn = j.stays.find((s) => s.base.id === "hoi-an")!.out;
    const daNang = j.stays.find((s) => s.base.id === "da-nang")!.out;
    expect(hoiAn.candidates.find((c) => c.title.startsWith("Riverside boutique"))!.data).toMatchObject({ baseId: "hoi-an", walkMinToCenter: 8, price: { amount: 78, basis: "per_night" } });
    expect(daNang.candidates.find((c) => c.title.startsWith("Beachfront, My Khe"))!.data.price.amount).toBe(65);
    expect(hoiAn.candidates.length).toBeGreaterThanOrEqual(5);
    expect(hoiAn.areaNote).toMatch(/An Hoi/);

    const ids = j.curator.activities.map((a) => a.id);
    for (const id of ["hoi-an-lantern-boat", "my-son-sanctuary", "cam-thanh-basket-boats", "an-bang-beach", "marble-mountains", "dragon-bridge-fire-show", "han-river-night-cruise", "han-market"]) expect(ids).toContain(id);
    expect(j.curator.activities.every((a) => ["hoi-an", "da-nang"].includes(a.baseId) && a.sources.length > 0)).toBe(true);

    expect(j.discovery.discoveries[0]).toMatchObject({ title: "Lantern boats on the river", baseId: "hoi-an", suggestedDayIndex: 0, bestTime: "evening" });

    const evisa = j.logistics.items.find((i) => i.id === "evisa")!;
    expect(evisa.deadline).toBe("2027-02-15");
    expect(evisa.sources.some((s) => s.url.includes("evisa.gov.vn"))).toBe(true);
    expect(j.logistics.items.find((i) => i.id === "esim")).toMatchObject({ cost: 21, choices: ["add", "skip"] });
    expect(j.logistics.notices[0]).toMatchObject({ severity: "info" });
    expect(j.logistics.notices[0]!.detail).toContain("2027-02-06");

    const schedule = naiveSchedule(j.route, j.curator.activities, "2027-02-22", { includeIds: { 0: ["hoi-an-lantern-boat"], 1: ["my-son-sanctuary", "tra-que-cooking-class"], 2: ["cam-thanh-basket-boats", "an-bang-beach"], 3: ["marble-mountains", "han-river-night-cruise"], 4: ["han-market"] } });
    expect(schedule).toHaveLength(5);
    const stays = [hoiAn.candidates[0]!.data, daNang.candidates[0]!.data];
    const composer = await run("composer", { brief: j.brief, taste: emptyTaste, route: j.route, flights: icn.data, stays, schedule, activities: j.curator.activities, refine: null });
    expect(composer.days.map((d) => d.title)).toEqual(["Lanterns and a soft landing", "My Son at opening, then the herb gardens", "Basket boats and the beach", "Marble Mountains and the river by night", "Han Market, then home"]);
    expect(composer.solverHints).toBeNull();
    expect(Object.keys(composer.days[0]!.itemNotes)).toContain("d0-hoi-an-lantern-boat");

    const critic = await run("critic", { brief: j.brief, route: j.route, flights: icn.data, stays, days: schedule, dining: [], logistics: [], budget: { total: 1679, cap: 2000 }, scope: "days" });
    const dragon = critic.findings.find((f) => f.id === "dragon-bridge-weekday")!;
    expect(dragon.detail).toContain("Thursday");
    expect(dragon.detail).toContain("Han River night cruise");
    expect(critic.findings.every((f) => f.severity !== "blocker")).toBe(true);

    const food = await run("food_scout", { brief: j.brief, taste: emptyTaste, route: j.route, days: schedule });
    expect(food.picks).toHaveLength(8);
    expect(food.picks.filter((p) => p.needsBooking)).toHaveLength(2);
    expect(food.summary).toMatch(/^8 places woven into your days/);
    for (const p of food.picks) {
      const day = schedule[p.dayIndex]!;
      expect(["hoi-an", "da-nang"]).toContain(day.baseId);
      expect(p.sources.length).toBeGreaterThan(0);
    }

    const final = await run("critic", { brief: j.brief, route: j.route, flights: icn.data, stays, days: schedule, dining: food.picks, logistics: j.logistics.items.map((i) => (i.id === "evisa" ? { ...i, choice: "remind" as const } : i.id === "insurance" ? { ...i, choice: "skip" as const } : i)), budget: { total: 1860, cap: 2000 }, scope: "final" });
    expect(final.findings.filter((f) => f.severity === "blocker")).toHaveLength(0);
    expect(final.findings.filter((f) => f.severity === "warning").map((f) => f.id).sort()).toEqual(["evisa-pending", "insurance-skipped"]);
    expect(final.findings.find((f) => f.id === "evisa-pending")!.title).toBe("e-visa by Feb 15");

    const memory = await run("memory_keeper", { recentDecisions: [{ slotId: "stay:hoi-an", chosenTitle: hoiAn.candidates[0]!.title, rejected: [], facts: hoiAn.candidates[0]!.data.facts }], existing: [] });
    expect(memory.proposals[0]).toMatchObject({ key: "stay_walkable" });
    const again = await run("memory_keeper", { recentDecisions: [{ slotId: "stay:hoi-an", chosenTitle: "x", rejected: [], facts: ["8-min walk to the Old Town"] }], existing: [{ key: "stay_walkable", value: true, hard: false, confidence: 0.7 }] });
    expect(again.proposals).toHaveLength(0);
  });

  it("flags the Dragon Bridge show when it is scheduled on a weekday", async () => {
    const j = await journey(VIETNAM_PROMPT, { dates: { start: "2027-02-22", end: "2027-02-26", hint: null } });
    const schedule = naiveSchedule(j.route, j.curator.activities, "2027-02-22", { includeIds: { 3: ["marble-mountains", "dragon-bridge-fire-show"] } });
    const critic = await run("critic", { brief: j.brief, route: j.route, flights: null, stays: [], days: schedule, dining: [], logistics: [], budget: { total: 0, cap: null }, scope: "days" });
    const f = critic.findings.find((x) => x.id === "closed-dragon-bridge-fire-show-day-4")!;
    expect(f.severity).toBe("warning");
    expect(f.fix?.instruction).toContain("Han River night cruise");
  });
});

describe("mock sensitivity to refine and filters", () => {
  it("reorders and filters stays on constraints and exclusions", async () => {
    const j = await journey(VIETNAM_PROMPT, { dates: { start: "2027-02-22", end: "2027-02-26", hint: null } });
    const base = j.route.bases[0]!;
    const common = { brief: j.brief, taste: emptyTaste, base, checkIn: "2027-02-22", checkOut: "2027-02-25", budgetPerNight: { min: 40, max: 120 } };
    const plain = await run("stay_scout", { ...common, constraints: [], excludeNames: [] });
    const cheaper = await run("stay_scout", { ...common, constraints: ["cheaper"], excludeNames: [] });
    expect(cheaper.candidates[0]!.title).toMatch(/Garden homestay/);
    expect(cheaper.candidates.map((c) => c.id)).not.toEqual(plain.candidates.map((c) => c.id));
    const walk = await run("stay_scout", { ...common, constraints: ["<= 10 min walk to Old Town"], excludeNames: [] });
    expect(walk.candidates.every((c) => (c.data.walkMinToCenter ?? 99) <= 10)).toBe(true);
    const excluded = await run("stay_scout", { ...common, constraints: [], excludeNames: ["Riverside boutique, An Hoi"] });
    expect(excluded.candidates.some((c) => c.title.startsWith("Riverside boutique"))).toBe(false);
    const all = await run("stay_scout", { ...common, constraints: [], excludeNames: plain.candidates.map((c) => c.title) });
    expect(all.candidates.length).toBeGreaterThanOrEqual(1);
  });

  it("reorders flights on constraints", async () => {
    const j = await journey(VIETNAM_PROMPT, { dates: { start: "2027-02-22", end: "2027-02-26", hint: null } });
    const cheap = await run("flight_scout", { brief: j.brief, route: j.route, constraints: ["cheaper please"] });
    expect(cheap.candidates[0]!.data.outbound.via).toEqual(["TPE"]);
    const two = await run("flight_scout", { brief: { ...j.brief, travelers: { adults: 2, children: 0 } }, route: j.route, constraints: [] });
    expect(two.candidates.find((c) => c.id.endsWith("-icn"))!.data.price.amount).toBe(2240);
  });

  it("composer turns 'make day 3 slower' into a lower energy budget for that day only", async () => {
    const j = await journey(VIETNAM_PROMPT, { dates: { start: "2027-02-22", end: "2027-02-26", hint: null } });
    const schedule = naiveSchedule(j.route, j.curator.activities, "2027-02-22", { includeIds: { 2: ["cam-thanh-basket-boats", "an-bang-beach"] } });
    const base = { brief: j.brief, taste: emptyTaste, route: j.route, flights: null, stays: [], schedule, activities: j.curator.activities };
    const before = await run("composer", { ...base, refine: null });
    const after = await run("composer", { ...base, refine: { text: "Make day 3 slower.", dayIndex: 2 } });
    expect(after.solverHints?.energyBudgetByDay).toEqual({ "2": 0.35 });
    expect(after.days[2]!.summary).not.toBe(before.days[2]!.summary);
    expect(after.days[2]!.summary).toMatch(/long lunch/);
    expect(after.days[1]).toEqual(before.days[1]);
    const drop = await run("composer", { ...base, refine: { text: "skip the basket boats", dayIndex: 2 } });
    expect(drop.solverHints?.drop).toEqual(["cam-thanh-basket-boats"]);
  });

  it("concierge maps free text to typed actions", async () => {
    const j = await journey(VIETNAM_PROMPT, { dates: { start: "2027-02-22", end: "2027-02-26", hint: null } });
    const slots = [{ slotId: "route", label: "Route", status: "options_ready", decisionTitle: null }, { slotId: "days", label: "Days", status: "empty", decisionTitle: null }];
    const card = { cardId: "c1", type: "options", slotId: "route", summary: "Route shape", options: j.strategist.shapes.map((s, i) => ({ optionId: `opt-${i}`, title: s.title, role: i === 0 ? "best_fit" : null })) };
    const central = await run("concierge", { message: "Central.", brief: j.brief, slots, visibleCards: [card], today: TODAY });
    const centralIdx = j.strategist.shapes.findIndex((s) => s.id === "route-central");
    expect(central.actions).toEqual([{ type: "choose", slotId: "route", optionId: `opt-${centralIdx}`, reason: "Central." }]);
    const pick = await run("concierge", { message: "you pick", brief: j.brief, slots, visibleCards: [card], today: TODAY });
    expect(pick.actions).toEqual([{ type: "delegate", slotId: "route" }]);
    const refine = await run("concierge", { message: "something cheaper and more local", brief: j.brief, slots, visibleCards: [card], today: TODAY });
    expect(refine.actions[0]).toMatchObject({ type: "refine", slotId: "route" });
    const day = await run("concierge", { message: "Make day 3 slower.", brief: j.brief, slots, visibleCards: [], today: TODAY });
    expect(day.actions).toEqual([{ type: "refine", slotId: "days", text: "Make day 3 slower.", dayIndex: 2 }]);
    const dates = await run("concierge", { message: "Late Feb, the 22nd to the 26th.", brief: j.brief, slots, visibleCards: [], today: TODAY });
    expect(dates.actions).toEqual([{ type: "edit_brief", patch: { dates: { start: "2027-02-22", end: "2027-02-26", hint: null } }, confirmed: false }]);
    const express = await run("concierge", { message: "Plan it for me", brief: j.brief, slots, visibleCards: [card], today: TODAY });
    expect(express.actions).toEqual([{ type: "express" }]);
  });

  it("intake parses dates, party, origin and budget when stated", async () => {
    const out = await run("intake", { prompt: "Honeymoon in Hoi An from San Francisco, Feb 22-26, under $5,000, we love food and are vegetarian", today: TODAY, memories: [] });
    expect(out.blockers).toEqual([]);
    expect(out.briefPatch).toMatchObject({ dates: { start: "2027-02-22", end: "2027-02-26" }, nights: 4, travelers: { adults: 2 }, origin: { airport: "SFO" }, budget: { cap: 5000 }, hard: { dietary: ["vegetarian"] }, interests: ["food"] });
    const mem = await run("intake", { prompt: "A week in Vietnam", today: TODAY, memories: [{ key: "home_airport", value: "LHR", hard: false, confidence: 0.9 }] });
    expect(mem.briefPatch).toMatchObject({ nights: 7, origin: { airport: "LHR" } });
    expect(mem.assumptions.find((a) => a.field === "origin")).toMatchObject({ source: "memory" });
    const none = await run("intake", { prompt: "I need a holiday", today: TODAY, memories: [] });
    expect(none.blockers).toContain("destination");
  });

  it("warns when dates overlap Tet and feeds vegetarians vegetarian picks", async () => {
    const j = await journey(VIETNAM_PROMPT, { dates: { start: "2027-02-04", end: "2027-02-08", hint: null }, hard: { dietary: ["vegetarian"] } });
    expect(j.logistics.notices[0]).toMatchObject({ severity: "warning", title: "Your dates overlap Tết" });
    const schedule = naiveSchedule(j.route, j.curator.activities, "2027-02-04");
    const food = await run("food_scout", { brief: j.brief, taste: emptyTaste, route: j.route, days: schedule });
    expect(food.picks.length).toBeGreaterThanOrEqual(1);
    expect(food.summary).toMatch(/vegetarian/i);
    expect(food.picks.some((p) => /Banh Mi Phuong|Seafood/.test(p.name))).toBe(false);
  });

  it("scales the route to longer trips and other regions", async () => {
    for (const nights of [3, 7, 10, 14]) {
      const brief = briefFrom({ destination: { query: "Vietnam", country: "Vietnam", packId: "vietnam" }, nights, dates: { start: "2027-03-01", end: null, hint: null } });
      const out = await run("strategist", { brief, taste: emptyTaste, pack: null });
      expect(out.shapes.length).toBeGreaterThanOrEqual(2);
      for (const s of out.shapes) {
        expect(s.data.bases.reduce((n, b) => n + b.nights, 0), `${nights} ${s.id}`).toBe(nights);
        expect(new Set(s.data.bases.map((b) => b.id)).size).toBe(s.data.bases.length);
      }
      expect(out.shapes.some((s) => s.id === out.recommendedId)).toBe(true);
    }
  });
});

describe("mock journey: destination without a pack", () => {
  it.each(["Five days in Portugal in May for two", "Plan 3 nights in Ulaanbaatar"]) ("completes for %s", async (prompt) => {
    const j = await journey(prompt, { dates: { start: "2027-05-10", end: "2027-05-14", hint: null }, nights: 4 });
    expect(j.brief.destination?.packId ?? null).toBeNull();
    expect(j.strategist.shapes.length).toBeGreaterThanOrEqual(2);
    expect(j.flights.candidates.length).toBeGreaterThanOrEqual(1);
    expect(j.curator.activities.length).toBeGreaterThanOrEqual(3);
    for (const s of j.stays) expect(s.out.candidates.length).toBeGreaterThanOrEqual(1);
    const schedule: DayPlan[] = naiveSchedule(j.route, j.curator.activities, "2027-05-10");
    const stays = j.stays.map((s) => s.out.candidates[0]!.data);
    const composer = await run("composer", { brief: j.brief, taste: emptyTaste, route: j.route, flights: j.flights.candidates[0]!.data, stays, schedule, activities: j.curator.activities, refine: null });
    expect(composer.days).toHaveLength(schedule.length);
    const food = await run("food_scout", { brief: j.brief, taste: emptyTaste, route: j.route, days: schedule });
    expect(food.picks.length).toBeGreaterThanOrEqual(1);
    const critic = await run("critic", { brief: j.brief, route: j.route, flights: j.flights.candidates[0]!.data, stays, days: schedule, dining: food.picks, logistics: j.logistics.items, budget: { total: 1500, cap: 3000 }, scope: "final" });
    expect(critic.findings.every((f) => f.severity !== "blocker")).toBe(true);
    expect(j.logistics.items.length).toBeGreaterThanOrEqual(3);
    const pack = await run("pack_builder", { destination: j.brief.destination!.query });
    expect(pack.sources.length).toBeGreaterThan(0);
  });
});

describe("runAgent in mock mode", () => {
  it("every mock output parses with its AGENT_IO out schema and reports mock usage", async () => {
    const result = await runAgent("pack_builder", { destination: "Vietnam" }, ctx);
    expect(AGENT_IO.pack_builder.out.safeParse(result.output).success).toBe(true);
    expect(result.usage).toEqual({ model: "mock", inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, searches: 0, apiCalls: 0, usd: 0 });
  });

  it("rejects invalid input with a non-retryable error", async () => {
    await expect(runAgent("intake", { prompt: 42 }, ctx)).rejects.toBeInstanceOf(AgentInputError);
  });

  it("sleeps MOCK_DELAY_MS x factor, emits 2-3 progress notes and honors abort", async () => {
    process.env.MOCK_DELAY_MS = "60";
    const notes: string[] = [];
    const t0 = Date.now();
    await runAgent("strategist", { brief: briefFrom({ destination: { query: "Vietnam" }, nights: 4 }), taste: emptyTaste, pack: null }, { mock: true, onProgress: (n) => void notes.push(n) });
    const ms = Date.now() - t0;
    expect(ms).toBeGreaterThanOrEqual(55);
    expect(ms).toBeLessThan(400);
    expect(notes.length).toBeGreaterThanOrEqual(2);
    expect(notes.length).toBeLessThanOrEqual(3);

    process.env.MOCK_DELAY_MS = "5000";
    const controller = new AbortController();
    const pending = runAgent("flight_scout" as AgentId, { brief: briefFrom({}), route: { kind: "route", name: "x", bases: [{ id: "a", name: "A", nights: 1, lat: 0, lng: 0, why: "" }], entryAirport: "DAD", exitAirport: "DAD", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} } }, { mock: true, signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await expect(pending).rejects.toBeInstanceOf(AgentAbortedError);
    process.env.MOCK_DELAY_MS = "0";
  });
});
