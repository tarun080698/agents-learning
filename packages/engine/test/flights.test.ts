import { describe, expect, it } from "vitest";
import { Brief, RouteData } from "@trip/protocol";
import type { FlightData } from "@trip/protocol";
import { AIRPORTS, METRO_AIRPORTS, distanceKm, durationBand, flightFacts, nonstopHours } from "../src/airports";
import { ROUTE_CHECK_PREFIX } from "../src/airports";
import { checkFlight, flightBriefing, flightCheckContext, screenFlights, type FlightCheckContext } from "../src/flights";
import { candidateModes, localTransport } from "@trip/knowledge";
import { algos } from "../src/algos";
import { faultsOf } from "../src/faults";
import { withPartyNotes } from "../src/results";

const AT = "2026-11-20T14:02:00.000Z";

type LegPatch = Partial<FlightData["outbound"]>;
function flight(out: LegPatch & { from: string; to: string }, back: LegPatch & { from: string; to: string }, price = 320, basis: FlightData["price"]["basis"] = "total"): FlightData {
  const leg = (l: LegPatch & { from: string; to: string }): FlightData["outbound"] => ({ stops: (l.via ?? []).length, via: [], departLocal: null, arriveLocal: null, durationHours: null, airline: null, ...l });
  return { kind: "flights", summary: "test", outbound: leg(out), inbound: leg(back), price: { amount: price, currency: "USD", basis, freshness: "estimate", checkedAt: AT }, baggageNote: null };
}
const ctx = (patch: Partial<FlightCheckContext> = {}): FlightCheckContext => ({ originAirport: "JFK", originCity: "New York", entryAirport: "ORD", exitAirport: "ORD", travelers: 1, ...patch });
const reasons = (f: FlightData, c: FlightCheckContext = ctx()): string => checkFlight(f, c).reasons.join(" | ");

describe("airport table", () => {
  it("covers the major airports of every region with sane coordinates and time zones", () => {
    const codes = Object.keys(AIRPORTS);
    expect(codes.length).toBeGreaterThanOrEqual(250);
    for (const code of ["JFK", "EWR", "LGA", "ORD", "MDW", "BOS", "LAX", "SFO", "YYZ", "MEX", "GRU", "EZE", "BOG", "LHR", "LGW", "CDG", "LIS", "FCO", "IST", "DXB", "DOH", "CAI", "JNB", "NBO", "DEL", "BOM", "BLR", "MAA", "HYD", "CCU", "COK", "SIN", "BKK", "KUL", "DAD", "HAN", "SGN", "DPS", "MNL", "HKG", "TPE", "ICN", "NRT", "HND", "PEK", "PVG", "SYD", "MEL", "AKL", "NAN"]) {
      expect(AIRPORTS[code], code).toBeDefined();
    }
    for (const [code, a] of Object.entries(AIRPORTS)) {
      expect(code).toMatch(/^[A-Z]{3}$/);
      expect(Math.abs(a.lat), code).toBeLessThanOrEqual(90);
      expect(Math.abs(a.lng), code).toBeLessThanOrEqual(180);
      expect(a.country, code).toMatch(/^[A-Z]{2}$/);
      // A standard UTC offset is never far from what the longitude implies.
      expect(Math.abs(a.tz - a.lng / 15), code).toBeLessThan(3.6);
    }
    // Well-known distances, to catch a swapped sign or a misplaced row.
    expect(distanceKm(AIRPORTS.JFK!, AIRPORTS.ORD!)).toBeGreaterThan(1150);
    expect(distanceKm(AIRPORTS.JFK!, AIRPORTS.ORD!)).toBeLessThan(1220);
    expect(distanceKm(AIRPORTS.JFK!, AIRPORTS.LHR!)).toBeGreaterThan(5500);
    expect(distanceKm(AIRPORTS.JFK!, AIRPORTS.LHR!)).toBeLessThan(5600);
    expect(distanceKm(AIRPORTS.SYD!, AIRPORTS.LAX!)).toBeGreaterThan(12000);
    expect(distanceKm(AIRPORTS.DEL!, AIRPORTS.BOM!)).toBeLessThan(1200);
    expect(METRO_AIRPORTS.NYC).toEqual(["JFK", "EWR", "LGA"]);
    expect(METRO_AIRPORTS.CHI).toEqual(["ORD", "MDW"]);
    expect(METRO_AIRPORTS.LON).toContain("LGW");
    expect(METRO_AIRPORTS.TYO).toEqual(["NRT", "HND"]);
  });

  it("derives the duration band from the great-circle distance", () => {
    const km = distanceKm(AIRPORTS.JFK!, AIRPORTS.ORD!);
    expect(nonstopHours(km)).toBeCloseTo(km / 800 + 0.7, 6);
    const nonstop = durationBand(km, 0);
    expect(nonstop.min).toBeCloseTo(0.8 * nonstop.nonstop, 6);
    expect(nonstop.max).toBeCloseTo(nonstop.nonstop + 2, 6);
    expect(durationBand(km, 1).max).toBeCloseTo(Math.min(nonstop.nonstop + 6.5, 2.2 * nonstop.nonstop + 3), 6);
    // The hard ceiling (2.2 x nonstop + 3 h) caps what stops would otherwise allow.
    expect(durationBand(400, 2).max).toBeCloseTo(2.2 * nonstopHours(400) + 3, 6);
    expect(flightFacts(AIRPORTS.JFK!, AIRPORTS.ORD!)).toMatchObject({ km: Math.round(km), nonstopHours: 2.2, maxStops: 1, maxHoursByStops: [4.2, 7.8], detourLimit: 1.6 });
    expect(flightFacts(AIRPORTS.JFK!, AIRPORTS.DAD!)).toMatchObject({ maxStops: 2, detourLimit: 1.35 });
  });
});

describe("checkFlight", () => {
  const good = flight(
    { from: "JFK", to: "ORD", departLocal: "2027-03-12T08:00", arriveLocal: "2027-03-12T09:35", durationHours: 2.6 },
    { from: "ORD", to: "JFK", departLocal: "2027-03-14T17:30", arriveLocal: "2027-03-14T20:50", durationHours: 2.3 },
  );

  it("accepts a normal nonstop, and sibling airports of the same metro on either end", () => {
    expect(checkFlight(good, ctx())).toEqual({ ok: true, reasons: [] });
    const siblings = flight({ from: "LGA", to: "MDW", durationHours: 2.5 }, { from: "MDW", to: "EWR", durationHours: 2.4 });
    expect(checkFlight(siblings, ctx()).ok).toBe(true);
    expect(checkFlight(flight({ from: "JFK", to: "LGW", durationHours: 7.2 }, { from: "LGW", to: "JFK", durationHours: 8 }, 700), ctx({ entryAirport: "LHR", exitAirport: "LHR" })).ok).toBe(true);
    expect(checkFlight(flight({ from: "JFK", to: "HND", durationHours: 14.2 }, { from: "HND", to: "JFK", durationHours: 13 }, 1400), ctx({ entryAirport: "NRT", exitAirport: "NRT" })).ok).toBe(true);
  });

  it("(a) rejects durations outside the believable band for the distance", () => {
    // The original defect: a 23-25 hour "flight" from New York to Chicago.
    expect(reasons(flight({ from: "JFK", to: "ORD", durationHours: 23.5 }, { from: "ORD", to: "JFK", durationHours: 25 }))).toMatch(/Outbound takes 23\.5 h; JFK to ORD is 11\d\d km, about 2\.2 h nonstop, so at most 4\.2 h with 0 stops.*Return takes 25 h/);
    expect(reasons(flight({ from: "JFK", to: "ORD", durationHours: 4.3 }, { from: "ORD", to: "JFK", durationHours: 2.4 }))).toContain("at most 4.2 h with 0 stops");
    expect(checkFlight(flight({ from: "JFK", to: "ORD", durationHours: 4.1 }, { from: "ORD", to: "JFK", durationHours: 1.8 }), ctx()).ok).toBe(true);
    expect(reasons(flight({ from: "JFK", to: "ORD", durationHours: 1.5 }, { from: "ORD", to: "JFK", durationHours: 2.4 }))).toContain("faster than any flight over");
    // One stop buys 4.5 h more (capped by the ceiling); a long-haul leg gets the same treatment at its own scale.
    expect(checkFlight(flight({ from: "JFK", to: "ORD", via: ["DTW"], durationHours: 6.5 }, { from: "ORD", to: "JFK", durationHours: 2.4 }), ctx()).ok).toBe(true);
    const vn = ctx({ entryAirport: "DAD", exitAirport: "DAD" });
    expect(checkFlight(flight({ from: "JFK", to: "DAD", via: ["ICN"], durationHours: 21.8 }, { from: "DAD", to: "JFK", via: ["ICN"], durationHours: 20.7 }, 1120), vn).ok).toBe(true);
    expect(reasons(flight({ from: "JFK", to: "DAD", via: ["TPE"], durationHours: 32.8 }, { from: "DAD", to: "JFK", via: ["TPE"], durationHours: 21 }, 940), vn)).toContain("at most 24.3 h with 1 stop");
    expect(reasons(flight({ from: "JFK", to: "DAD", via: ["ICN"], durationHours: 45.8 }, { from: "DAD", to: "JFK", via: ["ICN"], durationHours: 21 }, 1180), vn)).toContain("Outbound takes 45.8 h");
    // Unknown duration is not a reason by itself.
    expect(checkFlight(flight({ from: "JFK", to: "ORD" }, { from: "ORD", to: "JFK" }), ctx()).ok).toBe(true);
  });

  it("(b) rejects a connection that is a detour: over 1.6x on short haul, over 1.35x on long haul", () => {
    expect(reasons(flight({ from: "JFK", to: "ORD", via: ["ATL"], durationHours: 6 }, { from: "ORD", to: "JFK", durationHours: 2.4 }))).toMatch(/connects in ATL, which makes the journey 1\.\dx the direct distance .* limit 1\.6x/);
    expect(checkFlight(flight({ from: "JFK", to: "ORD", via: ["CLE"], durationHours: 5.5 }, { from: "ORD", to: "JFK", durationHours: 2.4 }), ctx()).ok).toBe(true);
    const lis = ctx({ entryAirport: "LIS", exitAirport: "LIS" });
    expect(checkFlight(flight({ from: "JFK", to: "LIS", via: ["BOS"], durationHours: 10 }, { from: "LIS", to: "JFK", durationHours: 8 }, 650), lis).ok).toBe(true);
    // New York to Lisbon through Istanbul: another continent and back.
    expect(reasons(flight({ from: "JFK", to: "LIS", via: ["IST"], durationHours: 11 }, { from: "LIS", to: "JFK", durationHours: 8 }, 650), lis)).toMatch(/connects in IST.*limit 1\.35x/);
    // An airport the table does not know cannot be checked for detour, so the stop count is capped at one instead.
    const vn = ctx({ entryAirport: "DAD", exitAirport: "DAD" });
    expect(checkFlight(flight({ from: "JFK", to: "DAD", via: ["QQQ"], durationHours: 22 }, { from: "DAD", to: "JFK", via: ["ICN"], durationHours: 21 }, 1100), vn).ok).toBe(true);
    expect(reasons(flight({ from: "JFK", to: "DAD", via: ["QQQ", "ICN"], durationHours: 24 }, { from: "DAD", to: "JFK", via: ["ICN"], durationHours: 21 }, 1100), vn)).toContain("unknown airport QQQ");
  });

  it("(c) allows at most one stop under 3,000 km and two anywhere", () => {
    expect(reasons(flight({ from: "JFK", to: "ORD", via: ["DTW", "CLE"], durationHours: 6 }, { from: "ORD", to: "JFK", durationHours: 2.4 }))).toContain("short routes allow at most 1");
    const vn = ctx({ entryAirport: "DAD", exitAirport: "DAD" });
    expect(checkFlight(flight({ from: "JFK", to: "DAD", via: ["ICN", "HAN"], durationHours: 24.5 }, { from: "DAD", to: "JFK", via: ["TPE", "LAX"], durationHours: 24 }, 900), vn).ok).toBe(true);
    expect(reasons(flight({ from: "JFK", to: "DAD", via: ["LAX", "NRT", "HAN"], durationHours: 24 }, { from: "DAD", to: "JFK", via: ["ICN"], durationHours: 21 }, 900), vn)).toContain("no route may have more than 2");
    // `stops` counts even when the connection airports are not listed.
    expect(reasons(flight({ from: "JFK", to: "ORD", stops: 2, durationHours: 6 }, { from: "ORD", to: "JFK", durationHours: 2.4 }))).toContain("Outbound has 2 stops");
  });

  it("(d) requires the legs to match the brief's origin and the route's airports", () => {
    expect(reasons(flight({ from: "BOS", to: "ORD", durationHours: 2.8 }, { from: "ORD", to: "BOS", durationHours: 2.5 }))).toMatch(/Outbound leaves from BOS, but the trip starts at JFK.*Return lands at BOS, but home is JFK/);
    expect(reasons(flight({ from: "JFK", to: "DTW", durationHours: 2 }, { from: "ORD", to: "JFK", durationHours: 2.4 }))).toContain("Outbound lands at DTW, but the route arrives at ORD");
    expect(reasons(flight({ from: "JFK", to: "ORD", durationHours: 2.5 }, { from: "MKE", to: "JFK", durationHours: 2.4 }))).toContain("Return leaves from MKE, but the route departs from ORD");
    // Only a city is known: any airport of that city passes, another city's does not.
    const cityOnly = ctx({ originAirport: null, originCity: "Chicago", entryAirport: "JFK", exitAirport: "JFK" });
    expect(checkFlight(flight({ from: "MDW", to: "JFK", durationHours: 2.2 }, { from: "JFK", to: "ORD", durationHours: 2.6 }), cityOnly).ok).toBe(true);
    expect(reasons(flight({ from: "BOS", to: "JFK", durationHours: 1.3 }, { from: "JFK", to: "BOS", durationHours: 1.3 }), cityOnly)).toContain("the trip starts at Chicago");
    // A city the table cannot place is not held against the flight.
    expect(checkFlight(flight({ from: "BTV", to: "JFK", durationHours: 1.4 }, { from: "JFK", to: "BTV", durationHours: 1.4 }), ctx({ originAirport: null, originCity: "Burlington", entryAirport: "JFK", exitAirport: "JFK" })).ok).toBe(true);
  });

  it("(e) rejects arrival before departure once the time difference is counted, and absurd fares", () => {
    // Chicago is an hour behind New York: landing at 08:20 local after an 08:00 departure is 1 h 20 in the air, which is too fast.
    expect(reasons(flight({ from: "JFK", to: "ORD", departLocal: "2027-03-12T08:00", arriveLocal: "2027-03-12T07:10" }, { from: "ORD", to: "JFK" }))).toContain("Outbound arrives only 0.2 h after it departs");
    expect(reasons(flight({ from: "JFK", to: "ORD", departLocal: "2027-03-12T08:00", arriveLocal: "2027-03-11T09:30" }, { from: "ORD", to: "JFK" }))).toContain("Outbound arrives before it departs");
    // Crossing the date line "backwards" is fine: Tokyo 17:00 to Los Angeles 10:30 the same day is a 10.5-hour flight.
    const tyoLax = flight({ from: "NRT", to: "LAX", departLocal: "2027-03-12T17:00", arriveLocal: "2027-03-12T10:30", durationHours: 10.5 }, { from: "LAX", to: "NRT", departLocal: "2027-03-20T11:00", arriveLocal: "2027-03-21T15:30", durationHours: 11.5 }, 1100);
    expect(checkFlight(tyoLax, ctx({ originAirport: "NRT", originCity: "Tokyo", entryAirport: "LAX", exitAirport: "LAX" }))).toEqual({ ok: true, reasons: [] });
    // Clock times that disagree with the distance are caught even when durationHours looks fine.
    expect(reasons(flight({ from: "JFK", to: "ORD", departLocal: "2027-03-11T08:00", arriveLocal: "2027-03-12T09:30", durationHours: 2.5 }, { from: "ORD", to: "JFK" }))).toContain("departure and arrival times are 26.5 h apart");

    expect(reasons(flight({ from: "JFK", to: "ORD" }, { from: "ORD", to: "JFK" }, 0))).toContain("missing or not positive");
    expect(reasons(flight({ from: "JFK", to: "ORD" }, { from: "ORD", to: "JFK" }, 35))).toContain("$35 per traveler");
    expect(reasons(flight({ from: "JFK", to: "ORD" }, { from: "ORD", to: "JFK" }, 140), ctx({ travelers: 4 }))).toContain("$35 per traveler");
    expect(checkFlight(flight({ from: "JFK", to: "ORD" }, { from: "ORD", to: "JFK" }, 160), ctx({ travelers: 4 })).ok).toBe(true);
    expect(checkFlight(flight({ from: "JFK", to: "ORD" }, { from: "ORD", to: "JFK" }, 45, "per_person"), ctx({ travelers: 4 })).ok).toBe(true);
    expect(reasons(flight({ from: "JFK", to: "ORD" }, { from: "ORD", to: "JFK" }, 15_500))).toContain("not believable");
    expect(checkFlight(flight({ from: "JFK", to: "ORD" }, { from: "ORD", to: "JFK" }, 60_000), ctx({ travelers: 4 })).ok).toBe(true);
  });

  it("uses the route's first and last base when an arrival airport is not in the table", () => {
    const base = { lat: 44.4759, lng: -73.2121 }; // Burlington, Vermont
    const c = ctx({ entryAirport: "BTV", exitAirport: "BTV", entryPoint: base, exitPoint: base });
    expect(checkFlight(flight({ from: "JFK", to: "BTV", durationHours: 1.4 }, { from: "BTV", to: "JFK", durationHours: 1.5 }, 240), c).ok).toBe(true);
    expect(reasons(flight({ from: "JFK", to: "BTV", durationHours: 9 }, { from: "BTV", to: "JFK", durationHours: 1.5 }, 240), c)).toContain("Outbound takes 9 h");
  });
});

describe("screenFlights and the Flight Scout briefing", () => {
  const brief = Brief.parse({ destination: { query: "Chicago" }, origin: { city: "New York", airport: "JFK" }, dates: { start: "2027-03-12", end: "2027-03-14" }, nights: 2, travelers: { adults: 2, children: 0 } });
  const route = RouteData.parse({
    kind: "route", name: "Chicago", bases: [{ id: "chicago", name: "Chicago", nights: 2, lat: 41.8781, lng: -87.6298, why: "" }], entryAirport: "ORD", exitAirport: "ORD",
    seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {},
  });

  it("keeps the flyable candidates and reports why the others were dropped", () => {
    const cands = [
      { id: "ok", title: "Nonstop", data: flight({ from: "JFK", to: "ORD", durationHours: 2.6 }, { from: "ORD", to: "JFK", durationHours: 2.3 }, 480) },
      { id: "long", title: "24 h via nowhere", data: flight({ from: "JFK", to: "ORD", via: ["ICN"], durationHours: 24 }, { from: "ORD", to: "JFK", durationHours: 2.3 }, 480) },
      { id: "cheap", title: "Too cheap", data: flight({ from: "JFK", to: "MDW", durationHours: 2.6 }, { from: "MDW", to: "JFK", durationHours: 2.3 }, 50) },
    ];
    const { kept, rejected } = screenFlights(cands, flightCheckContext(brief, route));
    expect(kept.map((c) => c.id)).toEqual(["ok"]);
    expect(rejected.map((r) => r.id)).toEqual(["long", "cheap"]);
    expect(rejected[0]?.reasons.join(" ")).toMatch(/connects in ICN/);
    expect(rejected[1]?.reasons).toEqual(["The fare works out at $25 per traveler, below any real round-trip fare."]);
  });

  it("tells the scout the distance, the expected nonstop time and the limits up front", () => {
    const lines = flightBriefing(brief, route);
    expect(lines.every((l) => l.startsWith(ROUTE_CHECK_PREFIX))).toBe(true);
    expect(lines[0]).toMatch(/JFK to ORD is 1,1\d\d km great-circle, about 2\.2 h nonstop\. Believable total durations: at least 1\.7 h; nonstop at most 4\.2 h, 1 stop at most 7\.8 h\. At most 1 stop; a connection may add no more than 60% to the distance\./);
    expect(lines[lines.length - 1]).toContain("outbound must run JFK to ORD and the return ORD to JFK");
    // An open-jaw route describes both directions.
    const openJaw = flightBriefing(brief, { ...route, entryAirport: "HAN", exitAirport: "SGN" });
    expect(openJaw).toHaveLength(4);
    expect(openJaw[1]).toContain("SGN to JFK");
    // The dates are spelled out: land on the first day, leave on the last, with times.
    expect(openJaw[2]).toContain(`must LAND on ${brief.dates.start}`);
    expect(openJaw[2]).toContain(`must DEPART on ${brief.dates.end}`);
  });
});

describe("getting there is not always a flight", () => {
  const brief = (origin: { city: string; airport: string }, dest: string, o: Record<string, unknown> = {}) => Brief.parse({ destination: { query: dest }, origin, dates: { start: "2027-03-12", end: "2027-03-14" }, nights: 2, ...o });
  const route = (name: string, iata: string, lat: number, lng: number): RouteData => ({ kind: "route", name, bases: [{ id: name.toLowerCase(), name, nights: 2, lat, lng, why: "" }], entryAirport: iata, exitAirport: iata, seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
  const boston = route("Boston", "BOS", 42.36, -71.06);
  const nyc = brief({ city: "New York", airport: "JFK" }, "Boston");
  const leg = (from: string, to: string, dep: string, arr: string, hours: number, o: Record<string, unknown> = {}) => ({ from, to, stops: 0, via: [], departLocal: dep, arriveLocal: arr, durationHours: hours, airline: null, ...o });
  const train = (o: Record<string, unknown> = {}, price = 180): FlightData => ({
    kind: "flights", summary: "Train · Amtrak Acela",
    outbound: leg("JFK", "BOS", "2027-03-12T08:00", "2027-03-12T11:45", 3.75, { mode: "train", operator: "Amtrak Acela", fromStation: "New York Penn Station", toStation: "Boston South Station", ...o }),
    inbound: leg("BOS", "JFK", "2027-03-14T17:00", "2027-03-14T20:45", 3.75, { mode: "train", operator: "Amtrak Acela", fromStation: "Boston South Station", toStation: "New York Penn Station", ...o }),
    price: { amount: price, currency: "USD", basis: "total", freshness: "estimate", checkedAt: "2026-11-21T00:00:00Z" }, baggageNote: null,
  });

  it("chooses the ways worth researching from distance, country and known corridors", () => {
    const modes = (a: string, b: string): string[] => { const x = AIRPORTS[a]!, y = AIRPORTS[b]!; return candidateModes({ km: distanceKm(x, y), originCountry: x.country, destCountry: y.country, originAirport: a, destAirport: b }); };
    expect(modes("JFK", "BOS")).toEqual(["train", "coach", "drive", "flight"]);
    expect(modes("LHR", "CDG")[0]).toBe("train"); // Eurostar
    expect(modes("BOM", "GOI")).toEqual(expect.arrayContaining(["train", "coach", "flight"]));
    expect(modes("JFK", "DAD")).toEqual(["flight"]);
    expect(modes("JFK", "ORD")).toEqual(["flight"]);
    expect(modes("ATH", "JTR")).toContain("ferry");
  });

  it("accepts a real train and holds it to a train's times, names and fares", () => {
    const ctx = { ...flightCheckContext(nyc, boston), requireTimes: true };
    expect(checkFlight(train(), ctx)).toEqual({ ok: true, reasons: [] });
    expect(checkFlight(train({ durationHours: 0.5 }), ctx).reasons.join(" ")).toMatch(/faster than any train/);
    expect(checkFlight(train({ durationHours: 19 }), ctx).reasons.join(" ")).toMatch(/at most/);
    expect(checkFlight(train({ operator: "Various" }), ctx).reasons.join(" ")).toMatch(/names no operator/);
    expect(checkFlight(train({ toStation: null }), ctx).reasons.join(" ")).toMatch(/station or terminal/);
    expect(checkFlight(train({}, 2), ctx).reasons.join(" ")).toMatch(/below anything real/);
    expect(checkFlight(train({}, 9000), ctx).reasons.join(" ")).toMatch(/not believable/);
    // A train across an ocean is not a way anyone travels.
    const far = { ...flightCheckContext(brief({ city: "New York", airport: "JFK" }, "Vietnam"), route("Da Nang", "DAD", 16.05, 108.2)), requireTimes: true };
    const silly = train();
    silly.outbound = { ...silly.outbound, to: "DAD" }; silly.inbound = { ...silly.inbound, from: "DAD" };
    expect(checkFlight(silly, far).reasons.join(" ")).toMatch(/not a way anyone travels/);
    // A drive needs no times, no operator and no station; it is priced for the car.
    const drive: FlightData = { ...train(), summary: "Drive", outbound: leg("JFK", "BOS", null as never, null as never, 4.2, { mode: "drive" }), inbound: leg("BOS", "JFK", null as never, null as never, 4.2, { mode: "drive" }) };
    drive.price = { ...drive.price, amount: 120 };
    expect(checkFlight(drive, ctx)).toEqual({ ok: true, reasons: [] });
  });

  it("tells the scout which ways to research, with the numbers each is held to", () => {
    const lines = flightBriefing(nyc, boston).join("\n");
    expect(lines).toMatch(/getting there is not only by air/);
    expect(lines).toMatch(/Research these ways, most sensible first: train, coach, drive, flight/);
    expect(lines).toMatch(/Lead with train/);
    expect(flightBriefing(brief({ city: "New York", airport: "JFK" }, "Vietnam"), route("Da Nang", "DAD", 16.05, 108.2)).join("\n")).not.toMatch(/not only by air/);
  });

  it("plans the first and last day around a station, with a station's buffers, and around the door for a car", () => {
    const stay = { kind: "stay" as const, baseId: "boston", placeId: null, name: "Back Bay Inn", area: "Back Bay", lat: 42.35, lng: -71.08, rating: 4.5, reviewCount: 100, price: train().price, walkMinToCenter: 5, facts: [], photos: [], traitTags: {}, bookingUrl: null };
    const args = { startDate: "2027-03-12", route: boston, stays: [stay], activities: [], anchors: [], pace: "moderate" as const };
    const byTrain = algos.solveDays({ ...args, flights: train() }).days;
    const first = byTrain[0]!.items, last = byTrain[byTrain.length - 1]!.items;
    expect(first[0]).toMatchObject({ type: "arrival", title: "Arrive at Boston South Station", start: "11:45", end: "11:55" });
    expect(first[1]?.title).toBe("Transfer to Back Bay Inn");
    const go = last.find((i) => i.id.endsWith("-to-airport"))!;
    const dep = last.find((i) => i.type === "departure")!;
    expect(go.title).toBe("Go to Boston South Station");
    expect(dep.title).toBe("Depart from Boston South Station");
    // At the station 25 minutes ahead, not two hours.
    const min = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    expect(17 * 60 - min(go.end)).toBeGreaterThanOrEqual(25);
    expect(17 * 60 - min(go.end)).toBeLessThanOrEqual(35);
    expect(faultsOf(byTrain, train(), { start: "2027-03-12", end: "2027-03-14" }, false)).toEqual([]);
    expect(faultsOf(byTrain, train({ toStation: "Back Bay Station", fromStation: "Back Bay Station" }), { start: "2027-03-12", end: "2027-03-14" }, false).map((f) => f.title)).toEqual(["The day plan uses a different station from your journey"]);

    const car: FlightData = { ...train(), outbound: leg("JFK", "BOS", "2027-03-12T09:00", "2027-03-12T13:15", 4.25, { mode: "drive" }), inbound: leg("BOS", "JFK", "2027-03-14T16:00", "2027-03-14T20:15", 4.25, { mode: "drive" }) };
    const byCar = algos.solveDays({ ...args, flights: car }).days;
    expect(byCar[0]!.items[0]).toMatchObject({ title: "Arrive in Boston by car", start: "13:15", end: "13:15" });
    expect(byCar[0]!.items[1]?.title).toBe("Park and check in at Back Bay Inn");
    const lastCar = byCar[byCar.length - 1]!.items;
    expect(lastCar.some((i) => i.id.endsWith("-to-airport"))).toBe(false);
    expect(lastCar.find((i) => i.type === "departure")).toMatchObject({ title: "Leave Boston by car", start: "16:00" });
  });

  it("compares modes door to door and says what the size of the party changes", () => {
    const flight: FlightData = { ...train({}, 0), summary: "Nonstop · Delta", outbound: leg("JFK", "BOS", "2027-03-12T08:00", "2027-03-12T09:20", 1.3, { airline: "Delta" }), inbound: leg("BOS", "JFK", "2027-03-14T17:00", "2027-03-14T18:20", 1.3, { airline: "Delta" }) };
    flight.price = { ...flight.price, amount: 4 * 190 };
    const car: FlightData = { ...train(), summary: "Drive", outbound: leg("JFK", "BOS", null as never, null as never, 4.25, { mode: "drive" }), inbound: leg("BOS", "JFK", null as never, null as never, 4.25, { mode: "drive" }) };
    car.price = { ...car.price, amount: 130 };
    const family = brief({ city: "New York", airport: "JFK" }, "Boston", { travelers: { adults: 2, children: 2 } });
    const noted = withPartyNotes([{ id: "t", title: "Train", data: train({}, 4 * 90), sources: [] }, { id: "f", title: "Flight", data: flight, sources: [] }, { id: "c", title: "Drive", data: car, sources: [] }], family);
    const of = (id: string) => noted.find((c) => c.id === id)!.data as FlightData;
    expect(of("c").partyNote).toMatch(/One car for all 4: \$130 against \$360 for 4 seats/);
    expect(of("t").partyNote).toMatch(/4 seats come to \$360; driving is \$130 for everyone/);
    expect(of("f").partyNote).toMatch(/With children: about 5.5 h door to door each way/);
    expect(of("t").doorToDoorHours).toBe(5);
    // Door to door the train is no slower than the plane on this hop, so the cheaper train does not lose on time.
    const ranked = algos.rankFlights([{ id: "t", title: "Train", data: train({}, 360) }, { id: "f", title: "Flight", data: flight }], { taste: algos.initialTaste([]), brief: family });
    expect(ranked[0]?.id).toBe("t");
  });

  it("recommends how to get around a base by the size of the party", () => {
    expect(localTransport({ name: "Boston" }, "US", { adults: 2, children: 0 })).toMatchObject({ title: "Getting around Boston", rideMode: "transit" });
    expect(localTransport({ name: "Boston" }, "US", { adults: 2, children: 2 }).detail).toMatch(/pre-book a car or van/);
    expect(localTransport({ name: "Hoi An" }, "VN", { adults: 2, children: 0 })).toMatchObject({ rideMode: "bike" });
    expect(localTransport({ name: "Hoi An" }, "VN", { adults: 2, children: 0 }).detail).toMatch(/Grab/);
    expect(localTransport({ name: "Goa" }, "IN", { adults: 4, children: 0 })).toMatchObject({ rideMode: "ride" });
  });
});
