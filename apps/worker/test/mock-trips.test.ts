import { runAgent } from "@trip/agents";
import { algos, checkFlight, flightCheckContext, screenFlights } from "@trip/engine";
import { AGENT_IO, Brief, type AgentId, type AgentOutput, type TasteProfile } from "@trip/protocol";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * The mock agents and the engine's own rules, checked against each other: what the mocks produce must pass the
 * flight sanity checks, and the Vietnam walkthrough must come out of the real ranker the way the blueprint shows it.
 */
beforeAll(() => {
  process.env.MOCK_DELAY_MS = "0";
});

const TODAY = "2026-11-20";
async function run<A extends AgentId>(agent: A, input: unknown): Promise<AgentOutput<A>> {
  const result = await runAgent(agent, input, { mock: true });
  return AGENT_IO[agent].out.parse(result.output) as AgentOutput<A>;
}

async function planTo(prompt: string, dates: { start: string; end: string }, answers: Record<string, unknown> = {}) {
  const intake = await run("intake", { prompt, today: TODAY, memories: [] });
  const brief = Brief.parse({ ...intake.briefPatch, ...answers, dates: { ...dates, hint: null } });
  const taste = algos.initialTaste([]);
  const strategist = await run("strategist", { brief, taste, pack: null });
  const route = strategist.shapes.find((s) => s.id === strategist.recommendedId)!.data;
  const flights = await run("flight_scout", { brief, route, constraints: [] });
  return { intake, brief, taste, strategist, route, flights };
}

describe("mock trip: JFK to Chicago", () => {
  it("parses the trip, flies nonstop into ORD or MDW in about 2.5 hours, and every flight passes the validator", async () => {
    const t = await planTo("JFK to Chicago for a weekend", { start: "2027-03-12", end: "2027-03-14" });
    expect(t.brief.destination).toMatchObject({ query: "Chicago", country: "United States", packId: null });
    expect(t.brief.origin).toEqual({ city: "New York", airport: "JFK" });
    expect(t.brief.nights).toBe(2);
    expect(t.route.bases).toHaveLength(1);
    expect(t.route.bases[0]).toMatchObject({ name: "Chicago", nights: 2 });
    expect(Math.abs((t.route.bases[0]?.lat ?? 0) - 41.88)).toBeLessThan(0.05);
    expect(["ORD", "MDW"]).toContain(t.route.entryAirport);

    const ctx = flightCheckContext(t.brief, t.route);
    expect(t.flights.candidates.length).toBeGreaterThanOrEqual(3);
    for (const c of t.flights.candidates) {
      expect(checkFlight(c.data, ctx), c.title).toEqual({ ok: true, reasons: [] });
      expect(c.data.outbound).toMatchObject({ from: "JFK", stops: 0, via: [] });
      expect(["ORD", "MDW"]).toContain(c.data.outbound.to);
      expect(c.data.outbound.durationHours).toBeGreaterThanOrEqual(2.2);
      expect(c.data.outbound.durationHours).toBeLessThanOrEqual(2.8);
      expect(c.data.inbound.durationHours).toBeLessThanOrEqual(2.8);
      expect(c.data.price.amount).toBeGreaterThan(120);
      expect(c.data.price.amount).toBeLessThan(450);
      expect(c.title).toContain("Demo data");
    }
    expect(screenFlights(t.flights.candidates, ctx).rejected).toEqual([]);
    // Chicago is an hour behind New York: an 08:00 departure lands around 09:30 local.
    const morning = t.flights.candidates.find((c) => c.data.outbound.departLocal === "2027-03-12T08:00");
    expect(morning?.data.outbound.arriveLocal).toBe("2027-03-12T09:30");
  });

  it("stays flyable for other pairs: short haul, transatlantic, long haul, non-US origin, families", async () => {
    const cases: [string, Record<string, unknown>][] = [
      ["from Boston Logan to Lisbon, 5 nights in May", {}],
      ["Delhi to Bengaluru, 2 nights", {}],
      ["Bali from Sydney, 7 nights in July", {}],
      ["London to New York next month for 3 nights", {}],
      ["Family of 4 to Orlando from Newark for 4 nights", {}],
      ["plan 3 days in Tokyo", { origin: { city: "San Francisco", airport: "SFO" } }],
      ["A week in Cape Town from Mumbai", {}],
    ];
    for (const [prompt, answers] of cases) {
      const t = await planTo(prompt, { start: "2027-05-10", end: "2027-05-15" }, answers);
      const ctx = flightCheckContext(t.brief, t.route);
      expect(t.flights.candidates.length, prompt).toBeGreaterThanOrEqual(2);
      for (const c of t.flights.candidates) expect(checkFlight(c.data, ctx), prompt + ": " + c.title).toEqual({ ok: true, reasons: [] });
    }
  });
});

describe("mock trip: the Vietnam walkthrough against the real ranker", () => {
  const story = (taste: TasteProfile): TasteProfile => {
    // Old town over beach, street food over tasting menu, slow mornings over sunrise hikes.
    let t = taste;
    for (const [trait, delta] of [["beach", -0.3], ["food_adventure", 0.3], ["early_bird", -0.3]] as const) t = algos.applyTasteEvidence(t, { trait, delta, why: "duel", seq: 1 });
    return t;
  };

  it("best fit is the ICN itinerary at $1,120; the $940 TPE fare lands at 22:15 and is the value pick", async () => {
    const t = await planTo("Plan a trip for me to Vietnam, 4 nights and 5 days.", { start: "2027-02-22", end: "2027-02-26" });
    expect(t.strategist.recommendedId).toBe("route-central");
    const ctx = flightCheckContext(t.brief, t.route);
    expect(screenFlights(t.flights.candidates, ctx).rejected).toEqual([]);
    for (const taste of [t.taste, story(t.taste)]) {
      const ranked = algos.rankFlights(t.flights.candidates, { taste, brief: t.brief });
      const by = (role: string) => t.flights.candidates.find((c) => c.id === ranked.find((r) => r.role === role)?.id);
      expect(by("best_fit")).toMatchObject({ id: "flight-jfk-dad-icn", data: { price: { amount: 1120 }, outbound: { arriveLocal: "2027-02-22T10:40", via: ["ICN"] } } });
      expect(by("best_value")).toMatchObject({ id: "flight-jfk-dad-tpe", data: { price: { amount: 940 }, outbound: { arriveLocal: "2027-02-22T22:15" } } });
    }
  });

  it("best fit in Da Nang is the My Khe beachfront at $65 and in Hoi An the riverside boutique at $78", async () => {
    const t = await planTo("Plan a trip for me to Vietnam, 4 nights and 5 days.", { start: "2027-02-22", end: "2027-02-26" });
    for (const taste of [t.taste, story(t.taste)]) {
      const picks: Record<string, string> = {};
      for (const base of t.route.bases) {
        const stays = await run("stay_scout", { brief: t.brief, taste, base, checkIn: "2027-02-22", checkOut: "2027-02-25", budgetPerNight: { min: 40, max: 140 }, constraints: [], excludeNames: [] });
        const ranked = algos.rankStays(stays.candidates.map((c) => ({ id: c.id, title: c.title, data: c.data })), { taste, brief: t.brief, center: { lat: base.lat, lng: base.lng } });
        const best = stays.candidates.find((c) => c.id === ranked.find((r) => r.role === "best_fit")?.id);
        picks[base.id] = (best?.data.name ?? "?") + " at " + (best?.data.price.amount ?? 0);
      }
      expect(picks).toEqual({ "hoi-an": "Riverside boutique, An Hoi at 78", "da-nang": "Beachfront, My Khe at 65" });
    }
  });
});

describe("mock trips that are not by air", () => {
  const ctxOf = (t: Awaited<ReturnType<typeof planTo>>) => flightCheckContext(t.brief, t.route);
  const modeOf = (c: { data: { outbound: { mode?: string } } }): string => c.data.outbound.mode ?? "flight";

  it("New York to Boston leads with the train, offers the coach and the car, and every way passes the engine's checks", async () => {
    const t = await planTo("New York to Boston for a weekend", { start: "2027-03-12", end: "2027-03-14" });
    expect(t.route.entryAirport).toBe("BOS");
    expect(t.flights.candidates.map(modeOf).slice(0, 3)).toEqual(["train", "coach", "drive"]);
    const train = t.flights.candidates[0]!;
    expect(train.title).toMatch(/^Train .*Demo data/);
    expect(train.data.outbound).toMatchObject({ from: "JFK", to: "BOS", stops: 0, via: [] });
    expect(train.data.outbound.toStation).toBe("Boston South Station"); // the real terminal, with its position, not a made-up "Boston station"
    expect(train.data.outbound.durationHours).toBeGreaterThan(3);
    expect(train.data.outbound.durationHours).toBeLessThan(6);
    for (const c of t.flights.candidates) expect(checkFlight(c.data, ctxOf(t)), `${c.title}`).toEqual({ ok: true, reasons: [] });
    // The first and last day are built around a station, not an airport.
    const days = algos.solveDays({ startDate: "2027-03-12", route: t.route, flights: train.data, stays: [], activities: [], anchors: [], pace: "moderate" }).days;
    expect(days[0]?.items[0]?.title).toBe("Arrive at Boston South Station");
    expect(days[days.length - 1]?.items.some((i) => /airport/i.test(i.title))).toBe(false);
  });

  it("Mumbai to Goa offers the overnight train and coach beside the flight, the ground options cheaper for the party", async () => {
    const t = await planTo("Mumbai to Goa for 3 nights, two of us", { start: "2027-03-12", end: "2027-03-15" });
    expect(t.brief.origin?.airport).toBe("BOM");
    const modes = t.flights.candidates.map(modeOf);
    expect(modes).toEqual(expect.arrayContaining(["train", "coach", "flight"]));
    for (const c of t.flights.candidates) expect(checkFlight(c.data, ctxOf(t)), `${c.title}`).toEqual({ ok: true, reasons: [] });
    const price = (m: string): number => t.flights.candidates.find((c) => modeOf(c) === m)!.data.price.amount;
    expect(price("coach")).toBeLessThan(price("flight"));
    expect(price("train")).toBeLessThan(price("flight"));
    const train = t.flights.candidates.find((c) => modeOf(c) === "train")!;
    expect(train.data.outbound.overnight).toBe(true);
    expect(train.data.outbound.arriveLocal?.slice(0, 10)).toBe("2027-03-12");
  });
});
