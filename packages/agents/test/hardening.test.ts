import { AIRPORTS, ROUTE_CHECK_PREFIX, distanceKm, durationBand } from "@trip/knowledge";
import type { AgentInput, DayPlan } from "@trip/protocol";
import { beforeAll, describe, expect, it } from "vitest";
import { parsePlaces, tidyPlaces } from "../src/intake/places";
import { AgentRefusalError, attachUsage, usageOfError } from "../src/index";
import { TODAY, briefFrom, emptyTaste, naiveSchedule, run } from "./fixtures";

beforeAll(() => {
  process.env.MOCK_DELAY_MS = "0";
});

/* ------------------------------------------------------------------ */
/* Intake: origin and destination                                       */
/* ------------------------------------------------------------------ */

type Expected = { destination: string | null; country?: string | null; origin: [string | null, string | null] | null; nights?: number | null };

/** What a traveler types, and the trip it has to become. Origin is [city, airport]; null means "ask". */
const PROMPTS: [string, Expected][] = [
  ["JFK to Chicago for a weekend", { destination: "Chicago", country: "United States", origin: ["New York", "JFK"], nights: 2 }],
  ["from Boston Logan to Lisbon, 5 nights in May", { destination: "Lisbon", country: "Portugal", origin: ["Boston", "BOS"], nights: 5 }],
  ["plan 3 days in Tokyo", { destination: "Tokyo", country: "Japan", origin: null, nights: 2 }],
  ["Vietnam, 4 nights and 5 days", { destination: "Vietnam", country: "Vietnam", origin: ["New York", "JFK"], nights: 4 }],
  ["Plan a trip for me to Vietnam, 4 nights and 5 days.", { destination: "Vietnam", origin: ["New York", "JFK"], nights: 4 }],
  ["jfk to chicago", { destination: "Chicago", origin: ["New York", "JFK"], nights: null }],
  ["I want to go to Chicago. For a long weekend, flying from JFK.", { destination: "Chicago", origin: ["New York", "JFK"], nights: 3 }],
  ["Fly me from Mumbai to Goa for 3 nights in December", { destination: "Goa", country: "India", origin: ["Mumbai", "BOM"], nights: 3 }],
  ["A week in Japan for two, from San Francisco", { destination: "Japan", country: "Japan", origin: ["San Francisco", "SFO"], nights: 7 }],
  ["Honeymoon in the Maldives, 6 nights, luxury", { destination: "Maldives", origin: null, nights: 6 }],
  ["Paris for 4 nights from London Heathrow", { destination: "Paris", country: "France", origin: ["London", "LHR"], nights: 4 }],
  ["Family of 4 to Orlando from Newark, Mar 12-16", { destination: "Orlando", origin: ["Newark", "EWR"], nights: 4 }],
  ["3 nights in Asheville from Atlanta", { destination: "Asheville", country: null, origin: ["Atlanta", "ATL"], nights: 3 }],
  ["London to New York next month for 3 nights", { destination: "New York", origin: ["London", "LHR"], nights: 3 }],
  ["Delhi to Bengaluru, 2 nights, Feb 3-5", { destination: "Bengaluru", country: "India", origin: ["Delhi", "DEL"], nights: 2 }],
  ["Bali from Sydney, 7 nights in July, budget $3k", { destination: "Bali", country: "Indonesia", origin: ["Sydney", "SYD"], nights: 7 }],
  ["weekend somewhere warm", { destination: null, origin: null, nights: 2 }],
];

describe("mock intake: origin and destination", () => {
  it.each(PROMPTS)("%s", async (prompt, want) => {
    const out = await run("intake", { prompt, today: TODAY, memories: [] });
    const patch = out.briefPatch as { destination?: { query: string; country: string | null }; origin?: { city: string | null; airport: string | null }; nights?: number };
    expect(patch.destination?.query ?? null).toBe(want.destination);
    if (want.country !== undefined) expect(patch.destination?.country ?? null).toBe(want.country);
    expect(patch.origin ? [patch.origin.city, patch.origin.airport] : null).toEqual(want.origin);
    if (want.nights !== undefined) expect(patch.nights ?? null).toBe(want.nights);
    // A destination is a name: no sentence punctuation, no stray stop-word, never the origin.
    if (patch.destination) {
      expect(patch.destination.query).toMatch(/^[\p{L}][\p{L}' -]*[\p{L}]$/u);
      expect(patch.destination.query).not.toMatch(/\b(for|from|to|in|a|the)$/i);
    }
    expect(out.blockers.includes("destination")).toBe(want.destination === null);
    expect(out.blockers.includes("origin")).toBe(want.origin === null && want.destination !== null);
    expect(() => briefFrom(out.briefPatch)).not.toThrow();
  });

  it("only assumes a New York traveler for the bundled walkthrough, and says so", async () => {
    const vietnam = await run("intake", { prompt: "Vietnam, 4 nights and 5 days", today: TODAY, memories: [] });
    expect(vietnam.assumptions.find((a) => a.field === "origin")).toMatchObject({ label: "From JFK", source: "default" });
    const tokyo = await run("intake", { prompt: "plan 3 days in Tokyo", today: TODAY, memories: [] });
    expect(tokyo.assumptions.some((a) => a.field === "origin")).toBe(false);
    expect(tokyo.blockers).toEqual(["dates", "origin"]);
    const remembered = await run("intake", { prompt: "plan 3 days in Tokyo", today: TODAY, memories: [{ key: "home_airport", value: "Boston Logan", hard: false, confidence: 0.9 }] });
    expect(remembered.briefPatch).toMatchObject({ origin: { city: "Boston", airport: "BOS" } });
  });
});

describe("intake clean-up shared by the real and the mock agent", () => {
  it("never lets a sentence fragment through as a destination", () => {
    for (const [raw, clean] of [["Chicago. For", "Chicago"], ["Chicago for a weekend", "Chicago"], ["Lisbon, 5 nights in May", "Lisbon"], ["to Paris!", "Paris"], ["Hoi An", "Hoi An"], ["St. Petersburg", "St. Petersburg"], ["Bali, Indonesia", "Bali, Indonesia"], ["Rio de Janeiro", "Rio de Janeiro"]] as const) {
      const patch: Record<string, unknown> = { destination: { query: raw, country: null, packId: null } };
      tidyPlaces(patch, "");
      expect((patch.destination as { query: string }).query).toBe(clean);
    }
    const empty: Record<string, unknown> = { destination: { query: " for a weekend. ", country: null, packId: null } };
    tidyPlaces(empty, "");
    expect(empty.destination).toBeUndefined();
  });

  it("makes the origin's city and airport agree", () => {
    const fix = (city: string | null, airport: string | null, prompt: string) => {
      const patch: Record<string, unknown> = { origin: { city, airport } };
      tidyPlaces(patch, prompt);
      return patch.origin ?? null;
    };
    // The reported defect: city "Logan airport" next to airport JFK.
    expect(fix("Logan airport", "JFK", "JFK to Chicago")).toEqual({ city: "New York", airport: "JFK" });
    // The message names Boston Logan and no code: the city wins over a guessed code.
    expect(fix("Boston Logan", "JFK", "from Boston Logan to Lisbon")).toEqual({ city: "Boston", airport: "BOS" });
    expect(fix("Boston", null, "from Boston to Lisbon")).toEqual({ city: "Boston", airport: "BOS" });
    expect(fix(null, "ord", "from ORD")).toEqual({ city: "Chicago", airport: "ORD" });
    expect(fix("New York", "EWR", "from Newark")).toEqual({ city: "New York", airport: "EWR" });
    expect(fix("Heathrow", null, "from Heathrow")).toEqual({ city: "London", airport: "LHR" });
    expect(fix("Asheville", null, "from Asheville")).toEqual({ city: "Asheville", airport: null });
    expect(fix("Burlington", "BTV", "from Burlington BTV")).toEqual({ city: "Burlington", airport: "BTV" });
    expect(fix("", "", "")).toBeNull();
  });

  it("reads a pair of places in either notation", () => {
    expect(parsePlaces("SFO -> Tokyo")).toMatchObject({ origin: { city: "San Francisco", airport: "SFO" }, destination: { query: "Tokyo" } });
    expect(parsePlaces("from Hanoi to Bangkok, 3 nights")).toMatchObject({ origin: { city: "Hanoi", airport: "HAN" }, destination: { query: "Bangkok", packId: null } });
    expect(parsePlaces("a nice long weekend")).toEqual({ origin: null, destination: null });
  });
});

/* ------------------------------------------------------------------ */
/* Mocks outside the Vietnam walkthrough                                */
/* ------------------------------------------------------------------ */

async function demoTrip(prompt: string, extra: Record<string, unknown>) {
  const intake = await run("intake", { prompt, today: TODAY, memories: [] });
  const brief = briefFrom(intake.briefPatch, extra);
  const strategist = await run("strategist", { brief, taste: emptyTaste, pack: null });
  const route = strategist.shapes.find((s) => s.id === strategist.recommendedId)!.data;
  const flights = await run("flight_scout", { brief, route, constraints: [] });
  const base = route.bases[0]!;
  const stays = await run("stay_scout", { brief, taste: emptyTaste, base, checkIn: brief.dates.start!, checkOut: brief.dates.end!, budgetPerNight: { min: 40, max: 140 }, constraints: [], excludeNames: [] });
  const curator = await run("experience_curator", { brief, taste: emptyTaste, route, pack: null });
  const discovery = await run("discovery_scout", { brief, taste: emptyTaste, route });
  const logistics = await run("logistics_officer", { brief, route });
  const schedule: DayPlan[] = naiveSchedule(route, curator.activities, brief.dates.start!);
  const food = await run("food_scout", { brief, taste: emptyTaste, route, days: schedule });
  return { brief, strategist, route, flights, stays, curator, discovery, logistics, schedule, food };
}

describe("mock trip derived from the brief: JFK to Chicago", () => {
  it("is about Chicago from start to finish, flies nonstop in about 2.5 hours and says it is demo data", async () => {
    const t = await demoTrip("JFK to Chicago for a weekend", { dates: { start: "2027-03-12", end: "2027-03-14", hint: null } });
    expect(t.brief).toMatchObject({ destination: { query: "Chicago", packId: null }, origin: { city: "New York", airport: "JFK" }, nights: 2 });

    // One base at Chicago's own coordinates, flying into O'Hare or Midway.
    expect(t.strategist.shapes).toHaveLength(2);
    for (const s of t.strategist.shapes) {
      expect(s.title).toContain("Demo data");
      expect(s.data.bases).toHaveLength(1);
      expect(s.data.bases[0]).toMatchObject({ id: "chicago", name: "Chicago", nights: 2 });
      expect(distanceKm(s.data.bases[0]!, { lat: 41.8781, lng: -87.6298 })).toBeLessThan(3);
      expect(["ORD", "MDW"]).toContain(s.data.entryAirport);
      expect(s.sources[0]?.url).toBe("https://en.wikivoyage.org/wiki/Chicago");
    }

    const km = distanceKm(AIRPORTS.JFK!, AIRPORTS.ORD!);
    const band = durationBand(km, 0);
    expect(t.flights.candidates).toHaveLength(3);
    for (const c of t.flights.candidates) {
      expect(c.title).toMatch(/^Nonstop .* Demo data$/);
      expect(c.data.summary).toContain("Demo data");
      expect(c.data.outbound).toMatchObject({ from: "JFK", stops: 0, via: [], airline: null });
      expect(["ORD", "MDW"]).toContain(c.data.outbound.to);
      expect(c.data.inbound).toMatchObject({ to: "JFK", stops: 0 });
      for (const hours of [c.data.outbound.durationHours!, c.data.inbound.durationHours!]) {
        expect(hours).toBeGreaterThanOrEqual(2.3);
        expect(hours).toBeLessThanOrEqual(2.7);
        expect(hours).toBeGreaterThan(band.min);
        expect(hours).toBeLessThan(band.max);
      }
      // Distance-based fare: a short domestic hop, not a long-haul price.
      expect(c.data.price).toMatchObject({ basis: "total", freshness: "estimate" });
      expect(c.data.price.amount).toBeGreaterThanOrEqual(180);
      expect(c.data.price.amount).toBeLessThanOrEqual(260);
      expect(c.sources[0]?.url).toBe("https://en.wikivoyage.org/wiki/Chicago");
    }

    for (const c of t.stays.candidates) {
      expect(c.title).toMatch(/^Demo .*Chicago/);
      expect(c.data.facts[0]).toBe("Demo data: a placeholder, not a real property");
      expect(c.data).toMatchObject({ baseId: "chicago", rating: null, reviewCount: null });
      expect(distanceKm(c.data, { lat: 41.8781, lng: -87.6298 })).toBeLessThan(5);
      expect(c.sources[0]?.title).toContain("demo data");
    }
    expect(t.stays.candidates.map((c) => c.title)).toContain("Demo stay near Chicago centre");
    expect(t.stays.areaNote).toContain("Demo data");

    expect(t.curator.activities.length).toBeGreaterThanOrEqual(8);
    for (const a of t.curator.activities) {
      expect(a.name).toMatch(/^Demo: .*Chicago/);
      expect(a.blurb).toContain("Demo data");
      expect(a.baseId).toBe("chicago");
    }
    for (const p of t.food.picks) {
      expect(p.name).toMatch(/^Demo /);
      expect(p.why).toContain("Demo data");
      expect(p.estCost).toBeGreaterThan(0);
    }
    expect(t.discovery.discoveries[0]?.detail).toContain("Demo data");

    // A domestic trip: no visa, no vaccines, no eSIM for another country.
    expect(t.logistics.items.map((i) => i.id)).toEqual(["id-check", "airport-transfer", "insurance", "packing"]);
    for (const i of t.logistics.items) expect(i.detail).toContain("Demo data");

    // Nothing is left over from the Vietnam walkthrough.
    const everything = JSON.stringify(t);
    for (const word of ["Vietnam", "Hoi An", "Da Nang", "Korean Air", "ICN", "TPE", "e-visa", "evisa.gov.vn", "Banh Mi", "dong"]) expect(everything, word).not.toContain(word);
  });

  it("scales the fare and the meals with the party, and still works for a place no table knows", async () => {
    const solo = await demoTrip("JFK to Chicago for a weekend", { dates: { start: "2027-03-12", end: "2027-03-14", hint: null } });
    const four = await demoTrip("JFK to Chicago for a weekend", { dates: { start: "2027-03-12", end: "2027-03-14", hint: null }, travelers: { adults: 4, children: 0 } });
    // Fares are rounded to $5 after the party is counted.
    expect(Math.abs(four.flights.candidates[0]!.data.price.amount - solo.flights.candidates[0]!.data.price.amount * 4)).toBeLessThanOrEqual(10);
    expect(four.food.picks[0]!.estCost).toBe(solo.food.picks[0]!.estCost! * 4);

    const unknown = await demoTrip("3 nights in Zzyzx from JFK", { dates: { start: "2027-03-12", end: "2027-03-15", hint: null } });
    expect(unknown.brief.destination?.query).toBe("Zzyzx");
    expect(unknown.strategist.shapes[0]?.title).toContain("Demo data");
    expect(unknown.route.bases[0]).toMatchObject({ name: "Zzyzx", lat: 0, lng: 0 });
    // No coordinates, so no duration or clock time is claimed for the flight.
    for (const c of unknown.flights.candidates) {
      expect(c.title).toContain("Demo data");
      expect(c.data.outbound).toMatchObject({ from: "JFK", durationHours: null, departLocal: null });
    }
    expect(unknown.stays.candidates[0]?.title).toBe("Demo stay near Zzyzx centre");
  });

  it("an international trip gets a one-stop option only through a hub that is on the way", async () => {
    const t = await demoTrip("from Boston Logan to Lisbon, 5 nights in May", { dates: { start: "2027-05-10", end: "2027-05-15", hint: null } });
    expect(t.route.entryAirport).toBe("LIS");
    expect(t.flights.candidates.some((c) => c.data.outbound.stops === 0)).toBe(true);
    for (const c of t.flights.candidates) {
      expect(c.data.outbound).toMatchObject({ from: "BOS", to: "LIS" });
      expect(c.data.outbound.durationHours).toBeGreaterThan(6);
      expect(c.data.outbound.durationHours).toBeLessThan(12);
      for (const via of c.data.outbound.via) expect(["KEF", "LHR", "CDG", "AMS", "MAD", "JFK", "YYZ", "FRA"]).toContain(via);
      expect(c.title).toContain("Demo data");
    }
    expect(t.logistics.items.map((i) => i.id)).toContain("entry-rules");
  });

  it("the walkthrough's own flights keep the blueprint numbers, with clock times that agree with their durations", async () => {
    const brief = briefFrom({ destination: { query: "Vietnam", country: "Vietnam", packId: "vietnam" }, origin: { city: "New York", airport: "JFK" }, nights: 4, dates: { start: "2027-02-22", end: "2027-02-26", hint: null } });
    const strategist = await run("strategist", { brief, taste: emptyTaste, pack: null });
    const route = strategist.shapes.find((s) => s.id === "route-central")!.data;
    const input: AgentInput<"flight_scout"> = { brief, route, constraints: [`${ROUTE_CHECK_PREFIX} at most 2 stops; fares under $15,000 per traveler are fine.`] };
    const out = await run("flight_scout", input);
    // The engine's route facts are not traveler wishes: "under $15,000" must not act as a price filter or a sort key.
    expect(out.candidates.map((c) => c.id)).toEqual(["flight-jfk-dad-icn", "flight-jfk-dad-tpe", "flight-jfk-dad-hkg"]);
    const [icn, tpe] = out.candidates;
    expect(icn?.data).toMatchObject({ price: { amount: 1120 }, outbound: { departLocal: "2027-02-21T00:50", arriveLocal: "2027-02-22T10:40", durationHours: 21.8 } });
    expect(tpe?.data).toMatchObject({ price: { amount: 940 }, outbound: { departLocal: "2027-02-21T12:20", arriveLocal: "2027-02-22T22:15", durationHours: 21.9 } });
    const max = durationBand(distanceKm(AIRPORTS.JFK!, AIRPORTS.DAD!), 1).max;
    for (const c of out.candidates) {
      for (const leg of [c.data.outbound, c.data.inbound]) {
        expect(leg.durationHours).toBeLessThanOrEqual(max);
        // New York is 12 hours behind Da Nang: local clock difference minus (or plus) 12 h is the time in the air and on the ground.
        const wall = (Date.parse(`${leg.arriveLocal}:00Z`) - Date.parse(`${leg.departLocal}:00Z`)) / 3_600_000;
        const elapsed = wall - (leg.from === "JFK" ? 12 : -12);
        expect(Math.abs(elapsed - leg.durationHours!)).toBeLessThan(0.2);
      }
    }
    // From another city the same route is computed, not copied.
    const fromBoston = await run("flight_scout", { brief: { ...brief, origin: { city: "Boston", airport: "BOS" } }, route, constraints: [] });
    for (const c of fromBoston.candidates) {
      expect(c.data.outbound.from).toBe("BOS");
      expect(c.title).toContain("Demo data");
    }
  });
});

/* ------------------------------------------------------------------ */
/* Failed runs keep their usage                                         */
/* ------------------------------------------------------------------ */

describe("usage on failed runs", () => {
  it("travels on the error so the worker can put it on the ledger", () => {
    const usage = { model: "claude-sonnet-5-5", inputTokens: 1200, outputTokens: 80, cacheReadTokens: 0, searches: 2, apiCalls: 1, usd: 0.0234 };
    const refusal = new AgentRefusalError("flight_scout", "policy");
    expect(usageOfError(refusal)).toBeNull();
    attachUsage(refusal, usage);
    expect(usageOfError(refusal)).toEqual(usage);
    // The first figures recorded are kept.
    attachUsage(refusal, { ...usage, usd: 9 });
    expect(usageOfError(refusal)?.usd).toBe(0.0234);
    expect(usageOfError(new Error("plain"))).toBeNull();
    expect(usageOfError(null)).toBeNull();
    expect(usageOfError({ usage: { usd: "a lot" } })).toMatchObject({ usd: 0, model: "unknown" });
  });
});
